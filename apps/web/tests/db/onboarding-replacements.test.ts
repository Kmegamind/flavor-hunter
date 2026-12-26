/**
 * Issue #286: storage for onboarding No impression replacements, on the local Supabase stack as signed-in user A
 * (row level security applies).
 *
 * Spec: docs/features/12-taste-model.md AC-12-11 (a No impression answer in the onboarding stack draws a replacement
 * card, at most ONBOARDING_REPLACEMENTS_MAX, so onboarding shows at most ONBOARDING_CARDS + ONBOARDING_REPLACEMENTS_MAX
 * cards); docs/features/01-onboarding.md AC-01-24; docs/features/03-swipe.md AC-03-05 (resume at the same card),
 * AC-03-17 (apply in one transaction).
 *
 * The spec does not say where a replacement is stored (.agent-handoff/286/tests.md, open question Q2). These tests
 * follow the proposed default: the replacement is a card of the onboarding batch itself, so `swipe_batches.dish_ids`
 * and `swipe_actions.position` hold up to ONBOARDING_CARDS + ONBOARDING_REPLACEMENTS_MAX cards (today: 10), and
 * apply_swipe_batch applies such a batch once every card is answered. The pure half is
 * src/server/swipe/swipe-engine.test.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { TASTE_CONSTANTS as K } from "../../src/engine/config/taste-constants";
import { makeDish } from "../../src/engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import type { Dish } from "../../src/engine/types";
import type { CatalogSnapshot } from "../../src/server/catalog/snapshot";
import { supabaseEligibilityDeps } from "../../src/server/eligibility/supabase-deps";
import { supabaseProfileStore } from "../../src/server/profile/profile-service";
import { supabaseSwipeStore } from "../../src/server/swipe/supabase-store";
import { getSwipeState, recordSwipe, type SwipeDeps, type SwipeState } from "../../src/server/swipe/swipe";
import { supabaseTasteRows } from "../../src/server/taste/taste-input";
import { withTaste } from "../taste/route-fixtures";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const TABLES = ["swipe_batches", "user_signals", "taste_profile_snapshots", "app_events"];
const MAX_SHOWN = K.ONBOARDING_CARDS + K.ONBOARDING_REPLACEMENTS_MAX;

// 16 meal-eligible mains with the taste-model fields (more than MAX_SHOWN), one made-up country code each so the
// spacing rule never drops a card. Synthetic ids only; they are not catalog rows.
const DISHES: Dish[] = Array.from({ length: 16 }, (_, i) =>
  withTaste(
    makeDish({
      dishId: `FHTEST-ONBREP-${i}/ref`,
      conceptId: `FHTEST-ONBREP-${i}`,
      countryCode: `Y${String.fromCharCode(65 + i)}`,
      mealRole: "main",
    }),
  ),
);
const CATALOG: CatalogSnapshot = {
  engineVersion: "fh-onbrep-test-v1",
  engineConfig: DEFAULT_ENGINE_CONFIG,
  dishes: DISHES,
  dishById: new Map(DISHES.map((d) => [d.dishId, d])),
  regionPriors: [],
  loadMs: 1,
};
const ids = (n: number) => DISHES.slice(0, n).map((d) => d.dishId);

function depsFor(client: SupabaseClient): SwipeDeps {
  const catalog = async () => CATALOG;
  return {
    eligibility: supabaseEligibilityDeps(client, catalog),
    catalog,
    store: (userId) => supabaseSwipeStore(client, userId),
    profileStore: (userId) => supabaseProfileStore(client, userId),
    tasteRows: supabaseTasteRows(client),
    newSeed: () => "seed-286",
    warn: () => {},
  };
}

function batchOf(state: SwipeState) {
  if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
  return state;
}

describe("onboarding replacement storage (AC-12-11; #286)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;

    const clear = async () => {
      for (const t of TABLES) await db.query(`delete from public.${t} where user_id = any ($1::uuid[])`, [[A, B]]);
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

    it("a batch holds ONBOARDING_CARDS + ONBOARDING_REPLACEMENTS_MAX cards, and no more", async () => {
      const ok = await asA.from("swipe_batches").insert({ user_id: A, dish_ids: ids(MAX_SHOWN) }).select("id").single();
      expect(ok.error).toBeNull();
      await clear();
      const over = await asA.from("swipe_batches").insert({ user_id: A, dish_ids: ids(MAX_SHOWN + 1) });
      expect(over.error?.code).toBe("23514");
    });

    it("an open batch grows one replacement at a time up to the limit, and no further", async () => {
      const created = await asA
        .from("swipe_batches")
        .insert({ user_id: A, dish_ids: ids(K.ONBOARDING_CARDS) })
        .select("id")
        .single();
      expect(created.error).toBeNull();
      const id = (created.data as { id: string }).id;
      for (let n = K.ONBOARDING_CARDS + 1; n <= MAX_SHOWN; n += 1) {
        const grown = await asA.from("swipe_batches").update({ dish_ids: ids(n) }).eq("id", id).select("dish_ids").single();
        expect(grown.error, `${n} cards`).toBeNull();
        expect((grown.data as { dish_ids: string[] }).dish_ids).toHaveLength(n);
      }
      const over = await asA.from("swipe_batches").update({ dish_ids: ids(MAX_SHOWN + 1) }).eq("id", id);
      expect(over.error?.code).toBe("23514");
    });

    it("a swipe can be recorded at position ONBOARDING_CARDS + ONBOARDING_REPLACEMENTS_MAX, not one further", async () => {
      const created = await asA.from("swipe_batches").insert({ user_id: A, dish_ids: ids(MAX_SHOWN) }).select("id").single();
      expect(created.error).toBeNull();
      const batchId = (created.data as { id: string }).id;
      const row = (position: number) => ({
        user_id: A,
        batch_id: batchId,
        position,
        dish_id: ids(MAX_SHOWN)[MAX_SHOWN - 1],
        version_id: ids(MAX_SHOWN)[MAX_SHOWN - 1],
        action: "no_impression",
        input: "button",
        reasons: [],
      });
      const ok = await asA.from("swipe_actions").insert(row(MAX_SHOWN));
      expect(ok.error).toBeNull();
      const over = await asA.from("swipe_actions").insert(row(MAX_SHOWN + 1));
      expect(over.error?.code).toBe("23514");
    });

    it("the service stores three replacements, resumes the 13-card stack, and applies it after the last answer", async () => {
      // A new user (no answer yet): the onboarding stack (AC-12-11). No impression on cards 1, 3 and 5.
      let state: SwipeState = await getSwipeState(depsFor(asA));
      const first = batchOf(state);
      expect(first.total).toBe(K.ONBOARDING_CARDS);
      for (const kind of ["no_impression", "would_order", "no_impression", "would_order", "no_impression"] as const) {
        const b = batchOf(state);
        state = await recordSwipe(depsFor(asA), { batchId: b.batchId, position: b.swiped + 1, action: kind, input: "button" });
      }
      const grown = batchOf(state);
      expect(grown.total).toBe(MAX_SHOWN);

      // Stored: a new request (the user came back) shows the same cards (AC-03-05).
      const resumed = batchOf(await getSwipeState(depsFor(await signedInClient("A"))));
      expect(resumed.batchId).toBe(first.batchId);
      expect(resumed.cards.map((c) => c.dishId)).toEqual(grown.cards.map((c) => c.dishId));
      const { rows } = await db.query<{ n: number }>(
        "select cardinality(dish_ids) as n from public.swipe_batches where id = $1 and user_id = $2",
        [first.batchId, A],
      );
      expect(rows[0]?.n).toBe(MAX_SHOWN);

      // Every card answered: apply_swipe_batch applies the batch (AC-03-17).
      while (state.kind === "batch") {
        state = await recordSwipe(depsFor(asA), {
          batchId: state.batchId,
          position: state.swiped + 1,
          action: "would_order",
          input: "button",
        });
      }
      expect(state.kind).toBe("applied");
      const done = await db.query<{ completed: boolean }>(
        "select completed_at is not null as completed from public.swipe_batches where id = $1",
        [first.batchId],
      );
      expect(done.rows[0]?.completed).toBe(true);
    });
  });
});
