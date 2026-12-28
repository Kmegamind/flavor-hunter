/**
 * Issue #309: editing onboarding favourites from My Taste on the local Supabase stack, as signed-in users through the
 * Data API (row level security applies). docs/features/05-my-taste.md AC-05-42, AC-05-43 (data source, [privacy]),
 * the `favourites_changed` event row; 09 AC-09-07. Written before the code (test writer, issue #309).
 *
 * Interface these tests expect:
 *   src/server/repos/onboarding.ts
 *     getFavouriteRows(client, userId): Promise<{ position: number; favourite: Favourite }[]>  (order by position)
 *     insertFavouriteRow(client, userId, position: number, favourite: Favourite): Promise<void>  (one insert;
 *       refuses a hidden catalog dish like saveFavourites, AC-11-49)
 *     deleteFavouriteRow(client, userId, position: number, favourite): Promise<boolean>
 *       (one delete, only while that position holds that dish_id / custom_dish_id; false = already gone; round 2)
 *   src/server/my-taste/supabase-deps.ts
 *     supabaseMyFavouritesStore(client): MyFavouritesStore   (the three functions above, bound to the client)
 *   src/server/my-taste/favourites.ts  saveMyFavourite(store, events, userId, raw)  (see favourites.test.ts)
 * No new policy or migration: the existing own-row policies on user_favourites and custom_dishes (AC-09-07).
 * Skipped without a stack unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { FLAVOUR_DIMENSIONS } from "../../src/engine/types";
import { supabaseEventStore } from "../../src/server/events/supabase-store";
import { saveMyFavourite } from "../../src/server/my-taste/favourites";
import { supabaseMyFavouritesStore } from "../../src/server/my-taste/supabase-deps";
import { deleteFavouriteRow, getFavouriteRows, insertFavouriteRow, saveFavourites } from "../../src/server/repos/onboarding";
import { supabaseTasteRows } from "../../src/server/taste/taste-input";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const PREFIX = "FAV309-";
const D1 = `${PREFIX}ONE/ref`;
const D2 = `${PREFIX}TWO/ref`;
const D3 = `${PREFIX}THREE/ref`;
const D4 = `${PREFIX}FOUR/ref`;
/** Tables a favourites edit must never write (AC-05-42). */
const UNTOUCHED = [
  "user_homes",
  "user_signals",
  "swipe_actions",
  "feedback",
  "user_dish_lists",
  "meal_logs",
  "stamps",
  "taste_profile_snapshots",
  "custom_dishes",
];

/** A catalog row with a name (the same column set as tests/db/my-taste-lists.test.ts). */
async function seedDish(db: pg.ClientBase, id: string): Promise<void> {
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, source, catalog_source, batch, canonical_name, variant_label, name_norm, region,
        subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus, rating_source,
        label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar, numbing_level,
        numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version, make_time_min,
        make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us, eat_out_us_source,
        native_name_candidates)
     values ($1, $1, 'catalog', 'flavor_hunter_catalog', 'test', 'Favourites test dish ' || $1, null,
             'favourites test dish ' || $1, 'Test', null, null, 'main', 'main', false, true, 'llm_draft', 'test',
             ${FLAVOUR_DIMENSIONS.map((_, i) => `$${i + 2}`).join(", ")}, null, '{}'::jsonb, 0, false, array[]::text[],
             'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null, 'unlabelled', '[]'::jsonb)
     on conflict (dish_id) do nothing`,
    [id, ...FLAVOUR_DIMENSIONS.map(() => 0.3)],
  );
}

async function seedCustomDish(db: pg.ClientBase, userId: string, name: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.custom_dishes (user_id, name, flavour_grammar, flavour)
     values ($1, $2, '{"base": [], "body": [], "accent": []}'::jsonb, '{"sweet": 0.5}'::jsonb) returning id`,
    [userId, name],
  );
  return rows[0].id;
}

describe("editing favourites (issue #309)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;

    const clear = async () => {
      await db.query("delete from public.user_favourites where user_id = any ($1::uuid[])", [[A, B]]);
      await db.query("delete from public.custom_dishes where user_id = any ($1::uuid[]) and name like 'Fav309 %'", [
        [A, B],
      ]);
      await db.query(
        "delete from public.app_events where user_id = any ($1::uuid[]) and event_name = 'favourites_changed'",
        [[A, B]],
      );
    };
    const save = (raw: unknown) => saveMyFavourite(supabaseMyFavouritesStore(asA), supabaseEventStore(asA), A, raw);
    const stored = async (userId: string) =>
      (
        await db.query<{ position: number; dish_id: string | null; custom_dish_id: string | null }>(
          "select position, dish_id, custom_dish_id from public.user_favourites where user_id = $1 order by position",
          [userId],
        )
      ).rows;

    beforeAll(async () => {
      db = await connectDb();
      [asA, asB] = await Promise.all([signedInClient("A"), signedInClient("B")]);
      for (const id of [D1, D2, D3, D4]) await seedDish(db, id);
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) {
        await clear();
        await db.query("delete from public.dishes where dish_id like $1", [`${PREFIX}%`]);
      }
      await db?.end();
    });

    it("single-row repository writes: insert at a position, delete one position, read in position order with gaps", async () => {
      await insertFavouriteRow(asA, A, 3, { dishId: D3 });
      await insertFavouriteRow(asA, A, 1, { dishId: D1 });
      expect(await getFavouriteRows(asA, A)).toEqual([
        { position: 1, favourite: { dishId: D1 } },
        { position: 3, favourite: { dishId: D3 } },
      ]);
      await deleteFavouriteRow(asA, A, 1, { dishId: D1 });
      expect(await stored(A)).toEqual([{ position: 3, dish_id: D3, custom_dish_id: null }]);
    });

    // Round 2 (review-correctness Medium; AC-05-42): a remove deletes the row only while it still holds that dish.
    it("deleteFavouriteRow deletes a position only while it holds that dish; another dish there stays and the answer is false", async () => {
      await insertFavouriteRow(asA, A, 2, { dishId: D4 });
      expect(await deleteFavouriteRow(asA, A, 2, { dishId: D2 }), "0 rows deleted: already gone").toBe(false);
      expect(await stored(A)).toEqual([{ position: 2, dish_id: D4, custom_dish_id: null }]);
      expect(await deleteFavouriteRow(asA, A, 2, { dishId: D4 })).toBe(true);
      expect(await stored(A)).toEqual([]);
    });

    it("deleteFavouriteRow matches a looked-up favourite by custom_dish_id", async () => {
      const mine = await seedCustomDish(db, A, "Fav309 race one");
      const other = await seedCustomDish(db, A, "Fav309 race two");
      await insertFavouriteRow(asA, A, 1, { customDishId: other });
      expect(await deleteFavouriteRow(asA, A, 1, { customDishId: mine })).toBe(false);
      expect((await stored(A)).map((r) => r.custom_dish_id)).toEqual([other]);
    });

    it("race: A read X at 2, another device removed X and added Y at 2; A's remove of X never deletes Y and answers ok", async () => {
      await saveFavourites(asA, A, [{ dishId: D1 }, { dishId: D2 }]);
      const real = supabaseMyFavouritesStore(asA);
      const racing = {
        ...real,
        async getFavouriteRows(userId: string) {
          const seen = await real.getFavouriteRows(userId);
          // Between this read and the delete, the other device removes D2 and adds D4 at the lowest free position, 2.
          await db.query("delete from public.user_favourites where user_id = $1 and dish_id = $2", [A, D2]);
          await db.query("insert into public.user_favourites (user_id, position, dish_id) values ($1, 2, $2)", [A, D4]);
          return seen;
        },
      };
      const r = await saveMyFavourite(racing, supabaseEventStore(asA), A, { action: "remove", favourite: { dishId: D2 } });
      expect(r).toMatchObject({ ok: true });
      expect((await stored(A)).map((x) => [x.position, x.dish_id]), "D4 stays").toEqual([
        [1, D1],
        [2, D4],
      ]);
    });

    it("add takes the lowest free position; remove leaves a gap; Undo restores the old position (AC-05-42)", async () => {
      await saveFavourites(asA, A, [{ dishId: D1 }, { dishId: D2 }, { dishId: D3 }]);
      expect(await save({ action: "remove", favourite: { dishId: D2 } })).toMatchObject({ ok: true });
      expect((await stored(A)).map((r) => [r.position, r.dish_id])).toEqual([
        [1, D1],
        [3, D3],
      ]);
      expect(await save({ action: "undo", favourite: { dishId: D2 }, position: 2 })).toMatchObject({ ok: true });
      expect((await stored(A)).map((r) => [r.position, r.dish_id])).toEqual([
        [1, D1],
        [2, D2],
        [3, D3],
      ]);
      await save({ action: "remove", favourite: { dishId: D1 } });
      expect(await save({ action: "add", favourite: { dishId: D4 } })).toMatchObject({ ok: true });
      expect((await stored(A)).map((r) => [r.position, r.dish_id])).toEqual([
        [1, D4],
        [2, D2],
        [3, D3],
      ]);
    });

    it("never more than 3 and never the same dish twice (AC-05-41)", async () => {
      await saveFavourites(asA, A, [{ dishId: D1 }, { dishId: D2 }]);
      expect(await save({ action: "add", favourite: { dishId: D1 } })).toEqual({ ok: false, errorCode: "invalid_input" });
      await save({ action: "add", favourite: { dishId: D3 } });
      expect(await save({ action: "add", favourite: { dishId: D4 } })).toEqual({ ok: false, errorCode: "invalid_input" });
      expect((await stored(A)).map((r) => r.dish_id)).toEqual([D1, D2, D3]);
    });

    it("removing a looked-up favourite keeps its custom_dishes row (AC-05-42)", async () => {
      const custom = await seedCustomDish(db, A, "Fav309 lookup");
      await save({ action: "add", favourite: { customDishId: custom } });
      expect((await stored(A)).map((r) => r.custom_dish_id)).toEqual([custom]);
      await save({ action: "remove", favourite: { customDishId: custom } });
      expect(await stored(A)).toEqual([]);
      const { rows } = await db.query("select id from public.custom_dishes where id = $1", [custom]);
      expect(rows).toHaveLength(1);
    });

    it("a favourites edit writes no other table: no answer, list row, signal, meal, stamp or snapshot (AC-05-42)", async () => {
      const counts = async () => {
        const out: Record<string, number> = {};
        for (const t of UNTOUCHED) {
          out[t] = Number((await db.query(`select count(*) from public.${t} where user_id = $1`, [A])).rows[0].count);
        }
        return out;
      };
      await saveFavourites(asA, A, [{ dishId: D1 }]);
      const before = await counts();
      await save({ action: "add", favourite: { dishId: D2 } });
      await save({ action: "remove", favourite: { dishId: D1 } });
      await save({ action: "undo", favourite: { dishId: D1 }, position: 1 });
      expect(await counts()).toEqual(before);
    });

    it("logs favourites_changed with action, source and n_favourites and no dish id (05 Analytics)", async () => {
      await save({ action: "add", favourite: { dishId: D1 } });
      const { rows } = await db.query<{ props: Record<string, unknown> }>(
        "select props from public.app_events where user_id = $1 and event_name = 'favourites_changed'",
        [A],
      );
      expect(rows.map((r) => r.props)).toEqual([{ action: "add", source: "catalog", n_favourites: 1 }]);
      expect(JSON.stringify(rows[0].props)).not.toContain(PREFIX);
    });

    it("the next picks build and Swipe batch read the new favourites as Crave anchors (AC-05-42, AC-12-04)", async () => {
      const rowsOf = supabaseTasteRows(asA);
      await save({ action: "add", favourite: { dishId: D1 } });
      await save({ action: "add", favourite: { dishId: D2 } });
      expect((await rowsOf(A)).favourites.map((f) => f.dish_id)).toEqual([D1, D2]);
      await save({ action: "remove", favourite: { dishId: D1 } });
      // A gap at position 1 is fine: readers order by position.
      expect((await rowsOf(A)).favourites.map((f) => f.dish_id)).toEqual([D2]);
    });

    it("data source: every favourite has a non-null position and display name after the load (AC-05-43)", async () => {
      const custom = await seedCustomDish(db, A, "Fav309 named");
      await save({ action: "add", favourite: { dishId: D3 } });
      await save({ action: "add", favourite: { customDishId: custom } });
      const { rows } = await db.query<{ position: number | null; name: string | null }>(
        `select f.position, coalesce(d.canonical_name, c.name) as name
           from public.user_favourites f
           left join public.dishes d on d.dish_id = f.dish_id
           left join public.custom_dishes c on c.id = f.custom_dish_id and c.user_id = f.user_id
          where f.user_id = $1 order by f.position`,
        [A],
      );
      expect(rows).toHaveLength(2);
      for (const r of rows) {
        expect(r.position).not.toBeNull();
        expect(r.name).not.toBeNull();
      }
    });

    describe("[privacy] row level security: one user cannot read, add or remove another user's favourites (AC-05-43, AC-09-07)", () => {
      let customOfB: string;
      beforeEach(async () => {
        customOfB = await seedCustomDish(db, B, "Fav309 B's dish");
        await saveFavourites(asB, B, [{ dishId: D1 }, { customDishId: customOfB }]);
      });
      const bRows = () => stored(B);
      const B_ROWS = () => [
        { position: 1, dish_id: D1, custom_dish_id: null },
        { position: 2, dish_id: null, custom_dish_id: customOfB },
      ];

      it("cannot read", async () => {
        const { data } = await asA.from("user_favourites").select("position").eq("user_id", B);
        expect(data ?? []).toEqual([]);
        expect(await getFavouriteRows(asA, B)).toEqual([]);
      });

      it("cannot add", async () => {
        const { error } = await asA.from("user_favourites").insert({ user_id: B, position: 3, dish_id: D3 });
        expect(error).not.toBeNull();
        await expect(insertFavouriteRow(asA, B, 3, { dishId: D3 })).rejects.toThrow();
        expect(await bRows()).toEqual(B_ROWS());
      });

      it("cannot remove", async () => {
        await asA.from("user_favourites").delete().eq("user_id", B);
        await deleteFavouriteRow(asA, B, 1, { dishId: D1 }).catch(() => {});
        expect(await bRows()).toEqual(B_ROWS());
      });

      it("cannot change", async () => {
        await asA.from("user_favourites").update({ dish_id: D4 }).eq("user_id", B).eq("position", 1);
        expect(await bRows()).toEqual(B_ROWS());
      });

      it("cannot point a favourite at another user's custom dish", async () => {
        const direct = await asA.from("user_favourites").insert({ user_id: A, position: 1, custom_dish_id: customOfB });
        expect(direct.error).not.toBeNull();
        expect(await save({ action: "add", favourite: { customDishId: customOfB } })).toMatchObject({ ok: false });
        expect(await stored(A)).toEqual([]);
      });

      it("saveMyFavourite with A's session and B's id changes nothing of B's", async () => {
        await saveMyFavourite(supabaseMyFavouritesStore(asA), supabaseEventStore(asA), B, {
          action: "remove",
          favourite: { dishId: D1 },
        });
        await saveMyFavourite(supabaseMyFavouritesStore(asA), supabaseEventStore(asA), B, {
          action: "add",
          favourite: { dishId: D3 },
        });
        expect(await bRows()).toEqual(B_ROWS());
      });
    });
  });
});
