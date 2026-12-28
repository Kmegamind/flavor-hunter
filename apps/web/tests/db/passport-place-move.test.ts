/**
 * AC-06-19 (#306, coordinator default 2026-12-28): when a published catalog gives a dish a place it did not have, the
 * user's existing stamp of that dish follows the new place the next time a stamp view loads. Stamps are derived from
 * `meal_logs` by dish id and the place is read from the current catalog, so no meal log is written, moved or deleted,
 * and no toast or event fires (no `stamp_created`, no `level_up`), because no Eat this happened. A later Eat this is
 * a repeat stamp, never a "First stamp from" a place the user already had. A `shared` dish with no place stays under
 * its catalog region and counts toward no place.
 *
 * Live, the moved dish is SEA-MCL-027/ref Lao sticky rice (region `Myanmar, Cambodia, Laos` -> LA). Here the catalog
 * is faked with made-up dish ids and neutral places (JP and a made-up region), as in passport.test.ts; the meal logs,
 * the `stamps` view and app_events are the real tables on the local stack, through the Data API as user A.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { placeIndex } from "../../src/server/places/places";
import { eatThis, getPassport, type DishPlace, type EatThisDeps } from "../../src/server/passport/eat-this";
import { supabaseEatThisDeps } from "../../src/server/passport/supabase-deps";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const MOVED = "FHTEST-MV-MOVED"; // no place before, JP after (like Lao sticky rice: no place, then LA)
const SHARED = "FHTEST-MV-SHARED"; // a shared dish with no place: stays under its region
const REGION = "Test Moved Region";
const SHARED_REGION = "Test Shared Region";

const PLACES = placeIndex([
  { iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] },
  { iso2: "NL", display_name: "Netherlands", flag_emoji: "\u{1F1F3}\u{1F1F1}", alt_names: [] },
]);

describe("a stamp follows its dish's new place (AC-06-19)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let catalog: Record<string, DishPlace>;
    let asA: EatThisDeps;

    const clear = async () => {
      await db.query("delete from public.meal_logs where user_id = $1", [A]);
      await db.query("delete from public.app_events where user_id = $1", [A]);
    };
    const mealLogs = async () =>
      (
        await db.query(
          "select id, dish_id, source, eaten_at, undone_at from public.meal_logs where user_id = $1 order by id",
          [A],
        )
      ).rows;
    const events = async () =>
      (await db.query("select event_name from public.app_events where user_id = $1", [A])).rows
        .map((r) => r.event_name as string)
        .filter((e) => e !== "eligibility_summary")
        .sort();

    beforeAll(async () => {
      db = await connectDb();
      const client = await signedInClient("A");
      const base = supabaseEatThisDeps(client);
      // read through `catalog` on every call, so a test can "publish" a new place between two loads
      asA = {
        ...base,
        eligibleDish: async (_userId, dishId) => (dishId in catalog ? { dishId, ...catalog[dishId] } : null),
        dishPlaces: async (ids) => new Map(ids.filter((id) => id in catalog).map((id) => [id, catalog[id]])),
        places: async () => PLACES,
      };
    });
    beforeEach(async () => {
      catalog = {
        [MOVED]: { countryCode: null, region: REGION },
        [SHARED]: { countryCode: null, region: SHARED_REGION },
      };
      await clear();
    });
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    async function eatBoth() {
      for (const dishId of [MOVED, MOVED, SHARED]) {
        const r = await eatThis(asA, A, { dishId, source: "today" });
        if (!r.ok) throw new Error("eat failed");
      }
    }

    it("before the move: the dish sits under its region and counts toward no place", async () => {
      await eatBoth();
      const p = await getPassport(asA, A);
      expect(p.nPlaces).toBe(0);
      expect(p.level.level).toBe(1);
      expect(p.groups.find((g) => g.kind === "region" && g.region === REGION)).toMatchObject({ dishIds: [MOVED] });
    });

    it("after the move: the stamp is in the place's section, same count and meal times; the place counts once", async () => {
      await eatBoth();
      const before = await getPassport(asA, A);
      const stampBefore = before.stamps.find((s) => s.dishId === MOVED)!;
      catalog[MOVED] = { countryCode: "JP", region: REGION };

      const after = await getPassport(asA, A);
      const stampAfter = after.stamps.find((s) => s.dishId === MOVED)!;
      expect(stampAfter).toMatchObject({
        count: 2,
        firstEatenAt: stampBefore.firstEatenAt,
        lastEatenAt: stampBefore.lastEatenAt,
        placeCode: "JP",
      });
      expect(after.groups.some((g) => g.kind === "region" && g.region === REGION)).toBe(false);
      const jp = after.groups.find((g) => g.kind === "place" && g.place.iso2 === "JP");
      expect(jp).toMatchObject({ dishIds: [MOVED] });
      expect(after.nPlaces).toBe(1);
      expect(after.nDishes).toBe(before.nDishes);
    });

    it("the move writes nothing: meal logs unchanged, no stamp_created or level_up event", async () => {
      await eatBoth();
      // reach level 2 only through the move: one placed dish eaten before, the moved dish adds the second place
      catalog.FHTEST_MV_NL = { countryCode: "NL", region: "Test NL Region" };
      const nl = await eatThis(asA, A, { dishId: "FHTEST_MV_NL", source: "today" });
      if (!nl.ok) throw new Error("eat failed");
      const logsBefore = await mealLogs();
      const eventsBefore = await events();
      expect((await getPassport(asA, A)).level.level).toBe(1);

      catalog[MOVED] = { countryCode: "JP", region: REGION };
      const after = await getPassport(asA, A);
      expect(after.nPlaces).toBe(2);
      expect(after.level.level).toBe(2); // the level may simply read higher
      expect(await mealLogs()).toEqual(logsBefore);
      expect(await events()).toEqual(eventsBefore);
    });

    it("a later Eat this of the moved dish is a repeat stamp, never a first stamp from the new place", async () => {
      await eatBoth();
      catalog[MOVED] = { countryCode: "JP", region: REGION };
      const r = await eatThis(asA, A, { dishId: MOVED, source: "today" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.result).toMatchObject({ count: 3, newStamp: false, firstStamp: false, firstForPlace: false });
      expect(r.result.levelUp).toBeNull();
      const { rows } = await db.query(
        "select props from public.app_events where user_id = $1 and event_name = 'level_up'",
        [A],
      );
      expect(rows).toEqual([]);
    });

    it("a shared dish with no place stays under its catalog region and counts toward no place", async () => {
      await eatBoth();
      catalog[MOVED] = { countryCode: "JP", region: REGION };
      const p = await getPassport(asA, A);
      expect(p.groups.find((g) => g.kind === "region" && g.region === SHARED_REGION)).toMatchObject({
        dishIds: [SHARED],
        count: 1,
      });
      expect(p.groups.filter((g) => g.kind === "place").flatMap((g) => g.dishIds)).not.toContain(SHARED);
      expect(p.nPlaces).toBe(1);
    });
  });
});
