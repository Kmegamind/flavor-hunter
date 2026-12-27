/**
 * Issue #32: the onboarding repository (src/server/repos/onboarding.ts) against its tables, through the Data API as
 * a signed-in user (row level security applies), the way the app's server code calls it.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import type { ProfileSnapshot } from "../../src/engine/profile/types";
import { FLAVOUR_DIMENSIONS, type FlavourVector } from "../../src/engine/types";
import {
  createCustomDish,
  getCustomDishes,
  getFavourites,
  getHeat,
  getHomes,
  getRules,
  getSkipTerms,
  getUserRules,
  latestProfileSnapshots,
  saveFavourites,
  saveHeat,
  saveHomes,
  saveProfileSnapshot,
  saveRules,
  saveSkipTerms,
} from "../../src/server/repos/onboarding";
import { recordSignal, undoSignal } from "../../src/server/signals/signals";
import { connectDb, ensureTestPlaces, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const TABLES = [
  "user_favourites",
  "custom_dishes",
  "user_homes",
  "user_rules",
  "user_skip_terms",
  "user_heat",
  "taste_profile_snapshots",
  "user_signals",
];

const flavour = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.5])) as FlavourVector;
const customDish = {
  name: "Grandma's lu rou fan",
  nativeName: "Lu rou fan",
  nativeLanguage: "zh-Latn",
  countryCode: "TW",
  description: "Braised pork over rice.",
  flavourGrammar: { base: [], body: [{ ingredient: "pork belly", prominence: 0.9, drives: ["richness" as const] }], accent: [] },
  flavour,
};

function snapshot(engineVersion: string): ProfileSnapshot {
  return {
    engineVersion,
    weightedDimensions: [],
    dimensions: {} as ProfileSnapshot["dimensions"],
    appliedSignalIds: [],
    skipped: [],
    priorFallbackDimensions: [],
    asOf: null,
  };
}

describe("onboarding repository", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;
    let asB: SupabaseClient;
    let removePlaces: (() => Promise<void>) | undefined;

    async function clear() {
      for (const t of TABLES) await db.query(`delete from public.${t} where user_id = any ($1::uuid[])`, [[A, B]]);
    }

    beforeAll(async () => {
      db = await connectDb();
      [asA, asB] = await Promise.all([signedInClient("A"), signedInClient("B")]);
      // save_homes refuses a code the places table lacks (AC-05-39, issue #320).
      removePlaces = await ensureTestPlaces(db, ["TW", "JP", "KR", "CN", "MX"]);
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) {
        await clear();
        await removePlaces?.();
      }
      await db?.end();
    });

    it("homes: saved in order, reordered, trimmed and cleared", async () => {
      await saveHomes(asA, A, ["TW", "JP", "KR"]);
      expect(await getHomes(asA, A)).toEqual(["TW", "JP", "KR"]);
      await saveHomes(asA, A, ["KR", "TW"]);
      expect(await getHomes(asA, A)).toEqual(["KR", "TW"]);
      await saveHomes(asA, A, ["CN"]);
      expect(await getHomes(asA, A)).toEqual(["CN"]);
      await saveHomes(asA, A, []);
      expect(await getHomes(asA, A)).toEqual([]);
    });

    it("favourites: catalog and custom dishes, swapped and shortened", async () => {
      const custom = await createCustomDish(asA, A, customDish);
      await saveFavourites(asA, A, [{ dishId: "EA-JP-044/ref" }, { customDishId: custom.id }, { dishId: "EA-CN-112/ref" }]);
      expect(await getFavourites(asA, A)).toEqual([
        { dishId: "EA-JP-044/ref" },
        { customDishId: custom.id },
        { dishId: "EA-CN-112/ref" },
      ]);
      await saveFavourites(asA, A, [{ dishId: "EA-CN-112/ref" }, { dishId: "EA-JP-044/ref" }]);
      expect(await getFavourites(asA, A)).toEqual([{ dishId: "EA-CN-112/ref" }, { dishId: "EA-JP-044/ref" }]);
      await saveFavourites(asA, A, [{ dishId: "EA-JP-044/ref" }]);
      expect(await getFavourites(asA, A)).toEqual([{ dishId: "EA-JP-044/ref" }]);
    });

    it("favourites: the same dish twice is refused", async () => {
      await expect(saveFavourites(asA, A, [{ dishId: "EA-JP-044/ref" }, { dishId: "EA-JP-044/ref" }])).rejects.toThrow();
    });

    it("favourites: another user's custom dish cannot be used", async () => {
      const bDish = await createCustomDish(asB, B, customDish);
      await expect(saveFavourites(asA, A, [{ customDishId: bDish.id }])).rejects.toThrow();
      expect(await getFavourites(asA, A)).toEqual([]);
    });

    it("custom dishes: stored for the owner only, always llm_lookup", async () => {
      const dish = await createCustomDish(asA, A, customDish);
      expect(dish).toMatchObject({ ...customDish, source: "llm_lookup" });
      expect(await getCustomDishes(asA, A, [dish.id])).toEqual([dish]);
      expect(await getCustomDishes(asB, B, [dish.id])).toEqual([]);
      const res = await asA.from("custom_dishes").update({ source: "catalog" }).eq("id", dish.id);
      expect(res.error).not.toBeNull(); // the table only allows llm_lookup
    });

    it("rules: exactly the selected rules, replaced on save (AC-01-18)", async () => {
      expect(await getRules(asA, A)).toEqual([]);
      await saveRules(asA, A, ["vegan", "peanut_free"]);
      expect(await getRules(asA, A)).toEqual(["vegan", "peanut_free"]);
      await saveRules(asA, A, ["halal"]);
      expect(await getRules(asA, A)).toEqual(["halal"]);
      await saveRules(asA, A, []);
      expect(await getRules(asA, A)).toEqual([]);
    });

    it("skip terms: normalised, de-duplicated and replaced", async () => {
      expect(await saveSkipTerms(asA, A, ["  Cilantro", "cilantro", "Bell  Pepper", "crème fraîche"])).toEqual([
        "cilantro",
        "bell pepper",
        "crème fraîche",
      ]);
      expect((await getSkipTerms(asA, A)).sort()).toEqual(["bell pepper", "cilantro", "crème fraîche"]);
      await saveSkipTerms(asA, A, ["olives", "cilantro"]);
      expect((await getSkipTerms(asA, A)).sort()).toEqual(["cilantro", "olives"]);
      await saveSkipTerms(asA, A, []);
      expect(await getSkipTerms(asA, A)).toEqual([]);
    });

    it("heat: heat_changed_at stays null until the level changes, and numbing alone does not stamp it", async () => {
      expect(await getHeat(asA, A)).toBeNull();
      await saveHeat(asA, A, { heat: "medium", numbing: "a_little" });
      expect(await getHeat(asA, A)).toEqual({ heat: "medium", numbing: "a_little", heatChangedAt: null });

      await saveHeat(asA, A, { heat: "medium", numbing: "no_numbing" });
      expect((await getHeat(asA, A))?.heatChangedAt).toBeNull();

      await saveHeat(asA, A, { heat: "hot", numbing: "no_numbing" });
      const changed = await getHeat(asA, A);
      expect(changed).toMatchObject({ heat: "hot", numbing: "no_numbing" });
      expect(changed?.heatChangedAt).not.toBeNull();

      // Saving the same level again keeps the stamp; a caller cannot set it directly.
      await saveHeat(asA, A, { heat: "hot", numbing: "a_little" });
      expect((await getHeat(asA, A))?.heatChangedAt).toBe(changed?.heatChangedAt);
      await asA.from("user_heat").update({ heat_changed_at: "2000-01-01T00:00:00Z" }).eq("user_id", A);
      expect((await getHeat(asA, A))?.heatChangedAt).toBe(changed?.heatChangedAt);
    });

    it("getUserRules: rules, heat, skip terms and standing Not for me signals for eligible()", async () => {
      await saveRules(asA, A, ["pork_free"]);
      await saveHeat(asA, A, { heat: "mild", numbing: "no_numbing" });
      await saveSkipTerms(asA, A, ["Olives"]);
      await recordSignal(asA, A, { kind: "negative", dishId: "EA-JP-044/ref", source: "card" });
      const undone = await recordSignal(asA, A, { kind: "negative", dishId: "EA-CN-112/ref", source: "card" });
      await undoSignal(asA, A, undone.id);
      await recordSignal(asA, A, { kind: "positive", dishId: "EA-KR-025/ref", source: "swipe" });

      expect(await getUserRules(asA, A)).toEqual({
        dietary: ["pork_free"],
        heat: "mild",
        numbing: "no_numbing",
        skipTerms: ["olives"],
        notForMe: ["EA-JP-044/ref"],
      });
    });

    it("getUserRules: with no heat answer, the strictest heat and numbing (fails closed)", async () => {
      expect(await getUserRules(asA, A)).toEqual({
        dietary: [],
        heat: "not_spicy",
        numbing: "no_numbing",
        skipTerms: [],
        notForMe: [],
      });
    });

    it("profile snapshots: newest first, two by default", async () => {
      const first = await saveProfileSnapshot(asA, A, snapshot("v1"), "onboarding");
      const second = await saveProfileSnapshot(asA, A, snapshot("v2"), "swipe");
      const third = await saveProfileSnapshot(asA, A, snapshot("v3"), "refresh");
      await db.query(
        `update public.taste_profile_snapshots set created_at = v.ts
           from (values ($1::uuid, '2026-12-18T10:00:00Z'::timestamptz), ($2::uuid, '2026-12-18T11:00:00Z'),
                        ($3::uuid, '2026-12-18T12:00:00Z')) as v (id, ts)
          where taste_profile_snapshots.id = v.id`,
        [first.id, second.id, third.id],
      );
      const latest = await latestProfileSnapshots(asA, A);
      expect(latest.map((s) => [s.trigger, s.snapshot.engineVersion])).toEqual([
        ["refresh", "v3"],
        ["swipe", "v2"],
      ]);
      expect(await latestProfileSnapshots(asB, B)).toEqual([]);
    });

    it("another user's answers are invisible and untouchable", async () => {
      await saveHomes(asB, B, ["MX"]);
      await saveRules(asB, B, ["vegan"]);
      expect(await getHomes(asA, B)).toEqual([]);
      expect(await getRules(asA, B)).toEqual([]);
      await expect(saveRules(asA, B, [])).rejects.toThrow();
      await saveHomes(asA, B, []); // a delete under A's session reaches none of B's rows
      expect(await getHomes(asB, B)).toEqual(["MX"]);
      expect(await getRules(asB, B)).toEqual(["vegan"]);
    });
  });
});
