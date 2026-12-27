/**
 * Issue #288: editing home countries on the local Supabase stack, as signed-in users through the Data API (row level
 * security applies). docs/features/05-my-taste.md AC-05-34, AC-05-35, AC-05-37, AC-05-38 (data source, [privacy]),
 * the `homes_changed` event row; 12 AC-12-01; 09 AC-09-07. Written before the code (test writer, issue #288).
 *
 * Uses saveMyHomes (src/server/my-taste/homes.ts) with the onboarding store, so the save goes through the same
 * user_homes repository as onboarding step 1. Skipped without a stack unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { supabaseEventStore } from "../../src/server/events/supabase-store";
import { saveMyHomes } from "../../src/server/my-taste/homes";
import { supabaseOnboardingStore } from "../../src/server/onboarding/supabase-store";
import { getPlaces } from "../../src/server/places/places";
import { saveHomes } from "../../src/server/repos/onboarding";
import { supabaseTasteRows } from "../../src/server/taste/taste-input";
import { connectDb, hasStack, insertAsOwner, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
// ISO 3166 user-assigned codes: never a real place.
const PLACES = [
  { iso2: "XH", display_name: "Home Test Land", flag_emoji: "\u{1F1FD}\u{1F1ED}" },
  { iso2: "XJ", display_name: "Home Test Isle", flag_emoji: null },
  { iso2: "XK", display_name: "Home Test Coast", flag_emoji: "\u{1F1FD}\u{1F1F0}" },
] as const;
const CODES = PLACES.map((p) => p.iso2);
/** Tables a home change must never write (AC-05-37). */
const UNTOUCHED = [
  "user_favourites",
  "user_signals",
  "swipe_actions",
  "feedback",
  "user_dish_lists",
  "meal_logs",
  "taste_profile_snapshots",
];

describe("editing homes (issue #288)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;

    const clear = async () => {
      await db.query("delete from public.user_homes where user_id = any ($1::uuid[])", [[A, B]]);
      await db.query("delete from public.app_events where user_id = any ($1::uuid[]) and event_name = 'homes_changed'", [
        [A, B],
      ]);
    };
    const save = (homes: string[], action: string) =>
      saveMyHomes(supabaseOnboardingStore(asA), supabaseEventStore(asA), A, { homes, action }, () =>
        getPlaces(asA),
      );
    const stored = async (userId: string) =>
      (
        await db.query<{ place_code: string; position: number }>(
          "select place_code, position from public.user_homes where user_id = $1 order by position",
          [userId],
        )
      ).rows;

    beforeAll(async () => {
      db = await connectDb();
      [asA, asB] = await Promise.all([signedInClient("A"), signedInClient("B")]);
      await db.query("delete from public.places where iso2 = any ($1::text[])", [CODES]);
      for (const p of PLACES) {
        await insertAsOwner(db, { schema: "public", name: "places", qualified: "public.places" }, {
          ...p,
          display_name_source: "place_overrides",
          cuisine_region: "Home Test Region",
          alt_names: [],
          n_catalog_dishes: 0,
          n_catalog_mains: 0,
          n_wc_dishes: 0,
          n_wd_items: 0,
        });
      }
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) {
        await clear();
        await db.query("delete from public.places where iso2 = any ($1::text[])", [CODES]);
      }
      await db?.end();
    });

    it("add, remove, Undo and reorder keep user_homes.position 1..n with no gap or duplicate (AC-05-34, AC-05-35)", async () => {
      const steps: [string[], string][] = [
        [["XH"], "add"],
        [["XH", "XJ"], "add"],
        [["XH", "XJ", "XK"], "add"],
        [["XH", "XK"], "remove"],
        [["XH", "XJ", "XK"], "undo"],
        [["XK", "XH", "XJ"], "reorder"],
        [["XH", "XK", "XJ"], "reorder"],
        [["XK", "XJ"], "remove"],
        [[], "remove"],
      ];
      for (const [homes, action] of steps) {
        const r = await save(homes, action);
        expect(r, `${action} ${homes.join(",")}`).toEqual({ ok: true, homes });
        const rows = await stored(A);
        expect(rows.map((x) => x.place_code)).toEqual(homes);
        expect(rows.map((x) => x.position)).toEqual(homes.map((_, i) => i + 1));
      }
    });

    it("the next picks build and Swipe batch read the new homes in order (AC-05-37, AC-12-01)", async () => {
      const rowsOf = supabaseTasteRows(asA);
      await save(["XH", "XJ"], "add");
      expect((await rowsOf(A)).homes).toEqual(["XH", "XJ"]);
      await save(["XJ", "XH"], "reorder");
      expect((await rowsOf(A)).homes).toEqual(["XJ", "XH"]);
      await save(["XH"], "remove");
      await save([], "remove");
      expect((await rowsOf(A)).homes).toEqual([]);
    });

    it("a home change writes no other table (AC-05-35, AC-05-37)", async () => {
      const counts = async () => {
        const out: Record<string, number> = {};
        for (const t of UNTOUCHED) {
          out[t] = Number((await db.query(`select count(*) from public.${t} where user_id = $1`, [A])).rows[0].count);
        }
        return out;
      };
      const before = await counts();
      await save(["XH", "XJ"], "add");
      await save(["XJ", "XH"], "reorder");
      await save(["XJ"], "remove");
      await save(["XJ", "XH"], "undo");
      expect(await counts()).toEqual(before);
    });

    it("logs homes_changed with action and n_homes and no place code (05 Analytics)", async () => {
      await save(["XH", "XJ"], "add");
      const { rows } = await db.query<{ props: Record<string, unknown> }>(
        "select props from public.app_events where user_id = $1 and event_name = 'homes_changed'",
        [A],
      );
      expect(rows.map((r) => r.props)).toEqual([{ action: "add", n_homes: 2 }]);
      for (const code of CODES) expect(JSON.stringify(rows[0].props)).not.toContain(code);
    });

    it("data source: every home row has a non-null place_code, position, place mark and display name (AC-05-38)", async () => {
      await save(["XK", "XJ", "XH"], "add");
      const { rows } = await db.query<{
        place_code: string | null;
        position: number | null;
        display_name: string | null;
        flag_emoji: string | null;
      }>(
        `select h.place_code, h.position, p.display_name, p.flag_emoji
           from public.user_homes h left join public.places p on p.iso2 = h.place_code
          where h.user_id = $1 order by h.position`,
        [A],
      );
      expect(rows).toHaveLength(3);
      for (const r of rows) {
        expect(r.place_code).not.toBeNull();
        expect(r.position).not.toBeNull();
        expect(r.display_name, `no places row for ${r.place_code}`).not.toBeNull();
      }
      // The mark is the table's flag, or the neutral location icon when the table gives none (AC-06-12).
      expect(rows.map((r) => r.flag_emoji)).toEqual(["\u{1F1FD}\u{1F1F0}", null, "\u{1F1FD}\u{1F1ED}"]);
    });

    describe("row level security: one user cannot read, add, reorder or remove another user's homes (AC-05-38, AC-09-07)", () => {
      beforeEach(async () => {
        await saveHomes(asB, B, ["XH", "XJ"]);
      });

      it("cannot read", async () => {
        const { data } = await asA.from("user_homes").select("place_code").eq("user_id", B);
        expect(data ?? []).toEqual([]);
      });

      it("cannot add", async () => {
        const { error } = await asA.from("user_homes").insert({ user_id: B, place_code: "XK", position: 3 });
        expect(error).not.toBeNull();
        expect((await stored(B)).map((r) => r.place_code)).toEqual(["XH", "XJ"]);
      });

      it("cannot reorder", async () => {
        await asA.from("user_homes").update({ position: 9 }).eq("user_id", B).eq("place_code", "XH");
        expect(await stored(B)).toEqual([
          { place_code: "XH", position: 1 },
          { place_code: "XJ", position: 2 },
        ]);
      });

      it("cannot remove", async () => {
        await asA.from("user_homes").delete().eq("user_id", B);
        expect((await stored(B)).map((r) => r.place_code)).toEqual(["XH", "XJ"]);
      });

      it("saveMyHomes with A's session and B's id changes nothing of B's", async () => {
        // Since #320 the save acts on the session's user only (save_homes takes no user id, AC-05-40), so the call
        // may succeed on A's own rows; what must hold is that B's rows stay exactly as they were.
        await saveMyHomes(supabaseOnboardingStore(asA), supabaseEventStore(asA), B, {
          homes: ["XK"],
          action: "add",
        }, () => getPlaces(asA));
        expect(await stored(B)).toEqual([
          { place_code: "XH", position: 1 },
          { place_code: "XJ", position: 2 },
        ]);
      });
    });
  });
});
