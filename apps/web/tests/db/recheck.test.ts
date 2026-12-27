/**
 * Issue #75 (AC-07-18, AC-03-24, AC-05-15): on the local Supabase stack, as signed-in user A (row level security
 * applies), a rule added in My rules hides stored Today picks and remaining Swipe cards that break it on the very
 * next read, and the stored rows are corrected. The rules live in the real user_rules table; the catalog is an
 * in-memory snapshot (the catalog tables are tested elsewhere). The pure half is src/server/eligibility/recheck.test.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { makeDish } from "../../src/engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import type { Dish, MealRole } from "../../src/engine/types";
import type { CatalogSnapshot } from "../../src/server/catalog/snapshot";
import { supabaseEligibilityDeps } from "../../src/server/eligibility/supabase-deps";
import { supabaseProfileStore } from "../../src/server/profile/profile-service";
import { saveRules } from "../../src/server/repos/onboarding";
import { supabaseSwipeStore } from "../../src/server/swipe/supabase-store";
import { finishBatch, getSwipeState, recordSwipe, type SwipeDeps } from "../../src/server/swipe/swipe";
import { supabaseTodayPicksDeps } from "../../src/server/today/supabase-deps";
import { supabaseTasteRows } from "../../src/server/taste/taste-input";
import { withTaste } from "../taste/route-fixtures";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const TABLES = ["today_sessions", "swipe_batches", "user_signals", "taste_profile_snapshots", "app_events", "user_rules"];
const PEANUT = { dietary: { peanut_free: "not_compatible" as const } };

// Issue #266: every fixture dish carries the taste-model fields (a dish without them is hidden, owner answer 3), and
// Today dishes cook in 10 minutes so the cook slots can use them at every hunger level.
// Today: 12 safe mains and 6 peanut mains.
const todayDish = (id: string, extra: Parameters<typeof makeDish>[0] = {}) =>
  withTaste(
    makeDish({ dishId: `${id}/ref`, conceptId: id, canonicalName: id, countryCode: "NL", region: "Testregion", makeTimeMin: 10, ...extra }),
  );
const SAFE = Array.from({ length: 12 }, (_, i) => todayDish(`FHTEST-RECHECK-SAFE-${i}`));
const PEANUT_MAINS = Array.from({ length: 6 }, (_, i) => todayDish(`FHTEST-RECHECK-PEANUT-${i}`, PEANUT));

// Swipe: one onboarding batch of 10 meal-eligible mains (AC-03-30, AC-12-11), every odd card with peanuts; one
// made-up code per dish.
const ROLES: MealRole[] = Array<MealRole>(10).fill("main");
const SWIPE: Dish[] = ROLES.map((mealRole, i) =>
  withTaste(
    makeDish({
      dishId: `FHTEST-RECHECK-SWIPE-${i}/ref`,
      conceptId: `FHTEST-RECHECK-SWIPE-${i}`,
      countryCode: `X${String.fromCharCode(65 + i)}`,
      mealRole,
      ...(i % 2 === 1 ? PEANUT : {}),
    }),
  ),
);
const SWIPE_PEANUT = new Set(SWIPE.filter((_, i) => i % 2 === 1).map((d) => d.dishId));

function snapshotOf(dishes: readonly Dish[]): CatalogSnapshot {
  return {
    engineVersion: "fh-recheck-test-v1",
    engineConfig: DEFAULT_ENGINE_CONFIG,
    dishes,
    dishById: new Map(dishes.map((d) => [d.dishId, d])),
    regionPriors: [],
    loadMs: 1,
  };
}
const TODAY_CATALOG = snapshotOf([...SAFE, ...PEANUT_MAINS]);
const SWIPE_CATALOG = snapshotOf(SWIPE);

function swipeDeps(client: SupabaseClient): SwipeDeps {
  const catalog = async () => SWIPE_CATALOG;
  return {
    eligibility: { ...supabaseEligibilityDeps(client, catalog), warn: () => {} },
    catalog,
    store: (userId) => supabaseSwipeStore(client, userId),
    profileStore: (userId) => supabaseProfileStore(client, userId),
    tasteRows: supabaseTasteRows(client),
    warn: () => {},
  };
}

describe("re-check of stored picks and cards on the local stack", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("as user A", () => {
    let db: pg.Client;
    let asA: SupabaseClient;

    const clear = async () => {
      for (const t of TABLES) await db.query(`delete from public.${t} where user_id = $1`, [A]);
    };

    beforeAll(async () => {
      db = await connectDb();
      asA = await signedInClient("A");
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    it("[safety] Today: a stored pick that breaks a newly added rule is replaced on the next read, keeping 3 + 3", async () => {
      // Picks stored before the rule existed: slots 2 and 5 hold peanut dishes.
      const stored = [SAFE[0], PEANUT_MAINS[0], SAFE[1], SAFE[2], PEANUT_MAINS[1], SAFE[3]].map((d, i) => ({
        slot: i + 1,
        segment: i < 3 ? "cook" : "eat",
        dish_id: d!.dishId,
        tag: null,
      }));
      const { rows } = await db.query<{ id: string }>(
        `insert into public.today_sessions (user_id, hunger, mode, is_refresh, picks) values ($1, 'hungry', 'cook', false, $2)
         returning id`,
        [A, JSON.stringify(stored)],
      );
      await saveRules(asA, A, ["peanut_free"]);

      const deps = supabaseTodayPicksDeps(asA, async () => TODAY_CATALOG);
      const read = await deps.sessions.latestSince(A, new Date(Date.now() - 60_000));
      expect(read?.id).toBe(rows[0]!.id);
      const picks = read!.picks;
      expect(picks.map((p) => [p.slot, p.segment])).toEqual([
        [1, "cook"],
        [2, "cook"],
        [3, "cook"],
        [4, "eat"],
        [5, "eat"],
        [6, "eat"],
      ]);
      const peanutIds = PEANUT_MAINS.map((d) => d.dishId);
      expect(picks.filter((p) => peanutIds.includes(p.dishId))).toEqual([]);
      expect(new Set(picks.map((p) => p.dishId)).size).toBe(6);

      // The row now holds the corrected picks.
      const after = await db.query<{ picks: { dish_id: string }[] }>(`select picks from public.today_sessions where id = $1`, [
        rows[0]!.id,
      ]);
      expect(after.rows[0]!.picks.map((p) => p.dish_id)).toEqual(picks.map((p) => p.dishId));
    });

    it("[safety] Swipe: adding Peanuts mid-batch removes the remaining peanut cards before they show", async () => {
      const first = await getSwipeState(swipeDeps(asA));
      if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
      expect(first.total).toBe(10);
      await recordSwipe(swipeDeps(asA), { batchId: first.batchId, position: 1, action: "crave", input: "button" });
      await recordSwipe(swipeDeps(asA), { batchId: first.batchId, position: 2, action: "wouldnt_order", input: "button" });

      await saveRules(asA, A, ["peanut_free"]);
      const next = await getSwipeState(swipeDeps(asA));
      if (next.kind !== "batch") throw new Error(`expected a batch, got ${next.kind}`);
      expect(next.batchId).toBe(first.batchId);
      expect(next.cards.slice(0, 2).map((c) => c.dishId)).toEqual(first.cards.slice(0, 2).map((c) => c.dishId));
      const remaining = next.cards.filter((c) => c.action === null).map((c) => c.dishId);
      expect(remaining.filter((id) => SWIPE_PEANUT.has(id))).toEqual([]);
      expect(remaining).toEqual(first.cards.slice(2).map((c) => c.dishId).filter((id) => !SWIPE_PEANUT.has(id)));

      const stored = await db.query<{ dish_ids: string[] }>(`select dish_ids from public.swipe_batches where id = $1`, [
        first.batchId,
      ]);
      expect(stored.rows[0]!.dish_ids).toEqual(next.cards.map((c) => c.dishId));

      // The shorter batch ends on the recap once the cards that are left are swiped, and Done applies it
      // (finish_swipe_batch counts the stored cards; issue #249, AC-03-17).
      let state: Awaited<ReturnType<typeof recordSwipe>> = next;
      for (let p = 3; p <= next.total; p += 1) {
        state = await recordSwipe(swipeDeps(asA), { batchId: first.batchId, position: p, action: "no_impression", input: "button" });
        expect(state.kind).toBe("batch");
      }
      expect(state.kind === "batch" && state.swiped === next.total).toBe(true);
      const applied = await finishBatch(swipeDeps(asA), { batchId: first.batchId, answers: [] });
      expect(applied.kind).toBe("applied");
    });

    it("[safety] Swipe: a batch whose every card breaks the new rule is discarded before a card is swiped", async () => {
      const first = await getSwipeState(swipeDeps(asA));
      if (first.kind !== "batch") throw new Error(`expected a batch, got ${first.kind}`);
      // Make the open batch hold only peanut cards (as the table owner), then the user adds Peanuts.
      await db.query(`update public.swipe_batches set dish_ids = $2 where id = $1`, [first.batchId, [...SWIPE_PEANUT]]);
      await saveRules(asA, A, ["peanut_free"]);
      const next = await getSwipeState(swipeDeps(asA));
      const { rows } = await db.query(`select id from public.swipe_batches where id = $1`, [first.batchId]);
      expect(rows).toEqual([]);
      if (next.kind === "batch") {
        expect(next.batchId).not.toBe(first.batchId);
        expect(next.cards.filter((c) => SWIPE_PEANUT.has(c.dishId))).toEqual([]);
      }
    });
  });
});
