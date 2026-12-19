/**
 * Issue #69: Eat this, Undo and the Passport (src/server/passport/) against the local Supabase stack, through the
 * Data API as a signed-in user (row level security applies): meal logs, the `stamps` view and the stamp/level events
 * in app_events. Eligibility, dish places and the places table are faked here (the pure halves and the eligibility
 * entry point have their own tests); everything written goes to the real tables.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { placeIndex } from "../../src/server/places/places";
import {
  eatThis,
  getPassport,
  todaysMeals,
  undoEatThis,
  type DishPlace,
  type EatThisDeps,
} from "../../src/server/passport/eat-this";
import { supabaseEatThisDeps } from "../../src/server/passport/supabase-deps";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;

// Neutral places only; XT is a made-up code with no flag.
const PLACES = placeIndex([
  { iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] },
  { iso2: "NL", display_name: "Netherlands", flag_emoji: "\u{1F1F3}\u{1F1F1}", alt_names: [] },
  { iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] },
]);
const CATALOG: Record<string, DishPlace> = {
  "FHTEST-PP-JP1": { countryCode: "JP", region: "East Asia" },
  "FHTEST-PP-NL1": { countryCode: "NL", region: "Western Europe" },
  "FHTEST-PP-XT1": { countryCode: "XT", region: "Test Region" },
  "FHTEST-PP-WA1": { countryCode: null, region: "West Africa" },
};

function depsFor(client: SupabaseClient): EatThisDeps {
  return {
    ...supabaseEatThisDeps(client),
    eligibleDish: async (_userId, dishId) => (dishId in CATALOG ? { dishId, ...CATALOG[dishId] } : null),
    dishPlaces: async (ids) => new Map(ids.filter((id) => id in CATALOG).map((id) => [id, CATALOG[id]])),
    places: async () => PLACES,
  };
}

describe("Eat this and the Passport", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: EatThisDeps;
    let asB: EatThisDeps;

    const clear = async () => {
      await db.query("delete from public.meal_logs where user_id = any ($1::uuid[])", [[A, B]]);
      await db.query("delete from public.app_events where user_id = any ($1::uuid[])", [[A, B]]);
    };
    const events = async (userId: string) =>
      (
        await db.query("select event_name, props from public.app_events where user_id = $1 order by server_ts, event_id", [
          userId,
        ])
      ).rows.filter((r) => r.event_name !== "eligibility_summary");

    beforeAll(async () => {
      db = await connectDb();
      const [a, b] = await Promise.all([signedInClient("A"), signedInClient("B")]);
      asA = depsFor(a);
      asB = depsFor(b);
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    it("Eat this writes one meal log with the meal time and source, and a stamp (AC-06-01)", async () => {
      const r = await eatThis(asA, A, { dishId: "FHTEST-PP-JP1", source: "swipe" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const { rows } = await db.query("select id, dish_id, source, eaten_at, undone_at from public.meal_logs where user_id = $1", [A]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: r.result.mealLogId, dish_id: "FHTEST-PP-JP1", source: "swipe", undone_at: null });
      expect(new Date(rows[0].eaten_at).toISOString()).toBe(r.result.eatenAt);
      expect(r.result).toMatchObject({ count: 1, newStamp: true, firstStamp: true, firstForPlace: true });
      expect((await events(A)).filter((e) => e.event_name === "stamp_created")).toEqual([
        {
          event_name: "stamp_created",
          props: { dish_id: "FHTEST-PP-JP1", place_code: "JP", first_for_place: true, count_after: 1, source: "swipe" },
        },
      ]);
    });

    it("a repeat meal raises the stamp's count instead of adding a stamp (AC-06-02)", async () => {
      await eatThis(asA, A, { dishId: "FHTEST-PP-JP1", source: "today" });
      const r = await eatThis(asA, A, { dishId: "FHTEST-PP-JP1", source: "recipe" });
      expect(r.ok && r.result).toMatchObject({ count: 2, newStamp: false });
      const passport = await getPassport(asA, A);
      expect(passport.stamps).toHaveLength(1);
      expect(passport.stamps[0]).toMatchObject({ dishId: "FHTEST-PP-JP1", count: 2 });
    });

    it("undo of the only meal removes the stamp, its place and the level (AC-06-03)", async () => {
      await eatThis(asA, A, { dishId: "FHTEST-PP-JP1", source: "today" });
      const nl = await eatThis(asA, A, { dishId: "FHTEST-PP-NL1", source: "today" });
      if (!nl.ok) throw new Error("eat failed");
      expect(nl.result.levelUp).toEqual({ level: 2, name: "Taster" });
      expect((await getPassport(asA, A)).level.level).toBe(2);

      const u = await undoEatThis(asA, A, nl.result.mealLogId);
      expect(u).toMatchObject({ ok: true, result: { dishId: "FHTEST-PP-NL1", count: 0 } });
      const passport = await getPassport(asA, A);
      expect(passport.stamps.map((s) => s.dishId)).toEqual(["FHTEST-PP-JP1"]);
      expect(passport.nPlaces).toBe(1);
      expect(passport.level.level).toBe(1);
      // The row is kept with undone_at set (signals are replayed from history).
      const { rows } = await db.query("select undone_at from public.meal_logs where id = $1", [nl.result.mealLogId]);
      expect(rows[0].undone_at).not.toBeNull();
      // Events written in the same millisecond have no fixed order, so compare them as a set.
      const logged = await events(A);
      expect(logged.map((e) => e.event_name).sort()).toEqual([
        "eat_this",
        "eat_this",
        "eat_this_undone",
        "level_up",
        "stamp_created",
        "stamp_created",
        "stamp_removed",
      ]);
      expect(logged.find((e) => e.event_name === "stamp_removed")?.props).toEqual({ dish_id: "FHTEST-PP-NL1", reason: "undo" });
      expect(logged.find((e) => e.event_name === "level_up")?.props).toEqual({ level: 2 });
      expect(await undoEatThis(asA, A, nl.result.mealLogId)).toEqual({ ok: false, error: "not_found" });
    });

    it("feedback It was fine or Not for me never removes a stamp (AC-06-06)", async () => {
      const fine = await eatThis(asA, A, { dishId: "FHTEST-PP-JP1", source: "today" });
      const meh = await eatThis(asA, A, { dishId: "FHTEST-PP-NL1", source: "today" });
      if (!fine.ok || !meh.ok) throw new Error("eat failed");
      await db.query("insert into public.feedback (user_id, meal_log_id, rating) values ($1, $2, 'fine')", [
        A,
        fine.result.mealLogId,
      ]);
      await db.query(
        "insert into public.feedback (user_id, meal_log_id, rating, reasons) values ($1, $2, 'not_for_me', '{too_spicy}')",
        [A, meh.result.mealLogId],
      );
      const passport = await getPassport(asA, A);
      expect(passport.stamps.map((s) => s.dishId).sort()).toEqual(["FHTEST-PP-JP1", "FHTEST-PP-NL1"]);
      expect(passport.nPlaces).toBe(2);
    });

    it("level follows stamped places only; a dish with unknown country is grouped by region (AC-06-11, AC-06-14)", async () => {
      for (const dishId of ["FHTEST-PP-JP1", "FHTEST-PP-NL1", "FHTEST-PP-XT1", "FHTEST-PP-WA1"]) {
        await eatThis(asA, A, { dishId, source: "want_to_try" });
      }
      const passport = await getPassport(asA, A);
      expect(passport.nDishes).toBe(4);
      expect(passport.nPlaces).toBe(3);
      expect(passport.level).toEqual({ level: 2, name: "Taster", next: { level: 3, name: "Explorer", placesMissing: 1 } });
      expect(passport.groups.find((g) => g.kind === "region")).toEqual({
        kind: "region",
        region: "West Africa",
        count: 1,
        dishIds: ["FHTEST-PP-WA1"],
      });
    });

    it("today's meals: since the local day started, undone ones left out, own rows only (issue #70, AC-02-23)", async () => {
      const kept = await eatThis(asA, A, { dishId: "FHTEST-PP-JP1", source: "today" });
      const undone = await eatThis(asA, A, { dishId: "FHTEST-PP-NL1", source: "today" });
      if (!kept.ok || !undone.ok) throw new Error("eat failed");
      await undoEatThis(asA, A, undone.result.mealLogId);
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
      expect(await todaysMeals(asA, A, hourAgo)).toEqual([
        { mealLogId: kept.result.mealLogId, dishId: "FHTEST-PP-JP1", eatenAt: kept.result.eatenAt },
      ]);
      expect(await todaysMeals(asA, A, new Date(Date.now() + 60 * 1000))).toEqual([]);
      expect(await todaysMeals(asB, A, hourAgo)).toEqual([]);
    });

    it("eat_this carries after_first_batch; a new stamp turns the My Taste badge on (AC-06-05)", async () => {
      await db.query(
        `insert into public.profiles (user_id, my_taste_badge) values ($1, false)
         on conflict (user_id) do update set my_taste_badge = false`,
        [A],
      );
      await eatThis(asA, A, { dishId: "FHTEST-PP-JP1", source: "today" });
      const eat = (await events(A)).find((e) => e.event_name === "eat_this");
      expect(eat?.props).toMatchObject({ dish_id: "FHTEST-PP-JP1", source: "today", after_first_batch: false });
      const { rows } = await db.query("select my_taste_badge from public.profiles where user_id = $1", [A]);
      expect(rows).toEqual([{ my_taste_badge: true }]);
    });

    it("two concurrent requests with the same key leave one meal log and one stamp (issue #193)", async () => {
      const TAP_ID = "3f1c2a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
      const tap = () => eatThis(asA, A, { dishId: "FHTEST-PP-JP1", source: "today", idempotencyKey: TAP_ID });
      const [first, second] = await Promise.all([tap(), tap()]);
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      // One request wrote the row, the other got it back: both answer with the same meal and stamp toast data.
      expect(second).toEqual(first);
      expect(first.result).toMatchObject({ count: 1, newStamp: true, firstStamp: true });
      const { rows } = await db.query("select id, idempotency_key from public.meal_logs where user_id = $1", [A]);
      expect(rows).toEqual([{ id: first.result.mealLogId, idempotency_key: TAP_ID }]);
      const passport = await getPassport(asA, A);
      expect(passport.stamps).toEqual([expect.objectContaining({ dishId: "FHTEST-PP-JP1", count: 1 })]);
      // A later retry gets the first answer again and writes no event.
      expect(await tap()).toEqual(first);
      expect((await events(A)).filter((e) => e.event_name === "stamp_created")).toHaveLength(1);
    });

    it("the same key is per user, and a new key logs a new meal (issue #193)", async () => {
      const TAP_ID = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";
      const NEW_TAP_ID = "0b0c0d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
      const a = await eatThis(asA, A, { dishId: "FHTEST-PP-JP1", source: "today", idempotencyKey: TAP_ID });
      const b = await eatThis(asB, B, { dishId: "FHTEST-PP-JP1", source: "today", idempotencyKey: TAP_ID });
      const a2 = await eatThis(asA, A, {
        dishId: "FHTEST-PP-JP1",
        source: "today",
        idempotencyKey: NEW_TAP_ID,
      });
      if (!a.ok || !b.ok || !a2.ok) throw new Error("eat failed");
      expect(new Set([a.result.mealLogId, b.result.mealLogId, a2.result.mealLogId]).size).toBe(3);
      expect(a2.result).toMatchObject({ count: 2, newStamp: false });
    });

    it("a user cannot undo, or see the stamps of, another user's meal", async () => {
      const r = await eatThis(asA, A, { dishId: "FHTEST-PP-JP1", source: "today" });
      if (!r.ok) throw new Error("eat failed");
      expect(await undoEatThis(asB, B, r.result.mealLogId)).toEqual({ ok: false, error: "not_found" });
      expect((await getPassport(asB, B)).stamps).toEqual([]);
      expect((await getPassport(asA, A)).stamps).toHaveLength(1);
    });
  });
});
