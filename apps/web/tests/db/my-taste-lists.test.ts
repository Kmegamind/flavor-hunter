/**
 * Issue #266 (PR #292; coordinator default 2026-12-25 in .agent-handoff/266/owner-answers-e2e.md): My Taste's "My
 * dishes" lists read every answer through the one AC-11-48 reader, the same rows Swipe and Today replay.
 *
 * Specs: docs/features/05-my-taste.md AC-05-17 (three rows with counts: Liked, Want to eat, Not for me), AC-05-21
 * (Undo on a Not for me row brings the dish back); docs/features/11-data-model.md AC-11-48 (the lists in 05 read every
 * answer through the one reader; a Swipe Nope reads as Wouldn't order + Don't show again, so it is on Not for me; a
 * Swipe Want to try is a Want to eat entry); docs/features/07-dietary-safety.md AC-07-13 (a Not for me dish is left
 * out by the shared eligibility function until the user undoes it); docs/features/04-feedback.md AC-04-08 (Wouldn't
 * order with Don't show again puts the dish on Not for me); PRD rule 4 (every signal can be undone in one tap).
 *
 * Every write goes through the app's own code: the Swipe service (src/server/swipe/swipe.ts, as POST
 * /api/swipe/action calls it), the "How was it?" answer (src/server/feedback/answer.ts) and the ledger Undo handler
 * (POST /api/ledger/remove). Every read is the one My Taste and the eligibility entry point use. Runs against the
 * local Supabase stack as signed-in user A (row level security applies); skipped without one unless
 * FH_REQUIRE_SUPABASE_TESTS=1. Dish ids are synthetic (`FHTEST-MTL-...`); no row of any real catalog or user.
 *
 * The Swipe catalog is an in-memory snapshot of the same ids (as in tests/db/swipe.test.ts), so the starter stack is
 * deterministic; the same ids are seeded into public.dishes because the list screens read names and places there.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { makeDish } from "../../src/engine/eligibility/test-fixtures";
import { DEFAULT_ENGINE_CONFIG } from "../../src/engine/profile/config";
import { FLAVOUR_DIMENSIONS, type Dish } from "../../src/engine/types";
import type { CatalogSnapshot } from "../../src/server/catalog/snapshot";
import { getEligibleDishes } from "../../src/server/eligibility/service";
import { supabaseEligibilityDeps } from "../../src/server/eligibility/supabase-deps";
import { answerFeedback } from "../../src/server/feedback/answer";
import { supabaseFeedbackAnswerDeps } from "../../src/server/feedback/supabase-deps";
import { ledgerRemoveResponse } from "../../src/server/ledger/actions";
import { loadLedgerCounts, loadLedgerList } from "../../src/server/ledger/ledger";
import { supabaseLedgerActionDeps, supabaseLedgerDeps } from "../../src/server/ledger/supabase-deps";
import { supabaseProfileStore } from "../../src/server/profile/profile-service";
import { supabaseSwipeStore } from "../../src/server/swipe/supabase-store";
import { getSwipeState, recordSwipe, type SwipeDeps, type SwipeState } from "../../src/server/swipe/swipe";
import { supabaseTasteRows } from "../../src/server/taste/taste-input";
import { withTaste } from "../taste/route-fixtures";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const PREFIX = "FHTEST-MTL-";
const USER_TABLES = [
  "swipe_batches",
  "user_signals",
  "user_dish_lists",
  "meal_logs",
  "taste_profile_snapshots",
  "app_events",
];

// 12 meal-eligible mains with the taste-model fields; a new user gets the 10 starter cards (AC-03-30, AC-12-11).
// Made-up two-letter codes, one per dish, so the spacing rule never drops a card.
const DISHES: Dish[] = Array.from({ length: 12 }, (_, i) =>
  withTaste(
    makeDish({
      dishId: `${PREFIX}${i}/ref`,
      conceptId: `${PREFIX}${i}`,
      countryCode: `Y${String.fromCharCode(65 + i)}`,
      mealRole: "main",
    }),
  ),
);
const CATALOG: CatalogSnapshot = {
  engineVersion: "fh-my-taste-lists-test-v1",
  engineConfig: DEFAULT_ENGINE_CONFIG,
  dishes: DISHES,
  dishById: new Map(DISHES.map((d) => [d.dishId, d])),
  regionPriors: [],
  loadMs: 1,
};
const catalog = async () => CATALOG;

/** A catalog row the list screens can name (name, place); the same column set as tests/db/today-picks.test.ts. */
async function seedDish(db: pg.ClientBase, id: string): Promise<void> {
  await db.query(
    `insert into public.dishes (
        dish_id, concept_id, source, catalog_source, batch, canonical_name, variant_label, name_norm, region,
        subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus, rating_source,
        label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar, numbing_level,
        numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version, make_time_min,
        make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us, eat_out_us_source,
        native_name_candidates)
     values ($1, $1, 'catalog', 'flavor_hunter_catalog', 'test', 'My Taste list test dish ' || $1, null,
             'my taste list test dish ' || $1, 'Test', null, null, 'main', 'main', false, true, 'llm_draft', 'test',
             ${FLAVOUR_DIMENSIONS.map((_, i) => `$${i + 2}`).join(", ")}, null, '{}'::jsonb, 0, false, array[]::text[],
             'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null, 'unlabelled', '[]'::jsonb)`,
    [id, ...FLAVOUR_DIMENSIONS.map(() => 0.3)],
  );
}

function swipeDeps(client: SupabaseClient): SwipeDeps {
  return {
    eligibility: supabaseEligibilityDeps(client, catalog),
    catalog,
    store: (userId) => supabaseSwipeStore(client, userId),
    profileStore: (userId) => supabaseProfileStore(client, userId),
    tasteRows: supabaseTasteRows(client),
    warn: () => {},
  };
}

function batchOf(state: SwipeState) {
  if (state.kind !== "batch") throw new Error(`expected a batch, got ${state.kind}`);
  return state;
}

describe("My Taste lists read every answer through the AC-11-48 reader (AC-05-17, AC-05-21, AC-11-48; #266)", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let asA: SupabaseClient;

    const clearUser = async () => {
      for (const t of USER_TABLES) await db.query(`delete from public.${t} where user_id = $1::uuid`, [A]);
    };
    const counts = () => loadLedgerCounts(supabaseLedgerDeps(asA), A);
    const listIds = async (list: "loved" | "want_to_try" | "not_for_me") =>
      (await loadLedgerList(supabaseLedgerDeps(asA), A, list)).map((r) => r.dishId).sort();
    const eligibleIds = async () =>
      new Set((await getEligibleDishes(A, "swipe", supabaseEligibilityDeps(asA, catalog))).dishes.map((d) => d.dish.dishId));

    /** The first (starter) batch, answered card by card as POST /api/swipe/action does; the last card applies it. */
    async function swipeStarterBatch(answerOf: (position: number) => "nope" | "want" | "curious") {
      const batch = batchOf(await getSwipeState(swipeDeps(asA)));
      expect(batch.total).toBe(10);
      const ids = batch.cards.map((c) => c.dishId);
      let last: SwipeState = batch;
      for (let p = 1; p <= batch.total; p += 1) {
        last = await recordSwipe(swipeDeps(asA), { batchId: batch.batchId, position: p, action: answerOf(p), input: "button" });
      }
      expect(last.kind).toBe("applied");
      return ids;
    }

    beforeAll(async () => {
      db = await connectDb();
      asA = await signedInClient("A");
      await clearUser();
      await db.query(`delete from public.dishes where dish_id like $1`, [`${PREFIX}%`]);
      for (const d of DISHES) await seedDish(db, d.dishId);
    }, 60_000);
    beforeEach(clearUser);
    afterAll(async () => {
      if (db) {
        await clearUser();
        await db.query(`delete from public.dishes where dish_id like $1`, [`${PREFIX}%`]);
      }
      await db?.end();
    });

    it("every swipe row written now carries a version_id (the reader resolves rows by it; AC-12-02, AC-11-48)", async () => {
      await swipeStarterBatch((p) => (p <= 3 ? "nope" : "want"));
      const { rows } = await db.query<{ n: number; with_version: number }>(
        `select count(*)::int as n, count(version_id)::int as with_version from public.swipe_actions where user_id = $1`,
        [A],
      );
      expect(rows[0]).toEqual({ n: 10, with_version: 10 });
    });

    it("3 Swipe Nope answers: Not for me shows 3 and lists exactly those dishes, which the shared eligibility function leaves out (AC-05-17, AC-11-48, AC-07-13)", async () => {
      const ids = await swipeStarterBatch((p) => (p <= 3 ? "nope" : "curious"));
      const noped = ids.slice(0, 3);

      expect((await counts()).not_for_me).toBe(3);
      expect(await listIds("not_for_me")).toEqual([...noped].sort());
      const eligible = await eligibleIds();
      for (const id of noped) expect(eligible.has(id), `${id} is Not for me, so it is not eligible`).toBe(false);
    });

    it("Undo on one Not for me row: that dish is eligible again and the count becomes 2 (AC-05-21, AC-07-13, PRD rule 4)", async () => {
      const ids = await swipeStarterBatch((p) => (p <= 3 ? "nope" : "curious"));
      const [undone, ...kept] = ids.slice(0, 3) as [string, ...string[]];

      const response = await ledgerRemoveResponse(
        new Request("http://localhost/api/ledger/remove", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ list: "not_for_me", dishId: undone }),
        }),
        supabaseLedgerActionDeps(asA),
      );
      expect(response.status).toBe(200);

      expect((await counts()).not_for_me).toBe(2);
      expect(await listIds("not_for_me")).toEqual([...kept].sort());
      const eligible = await eligibleIds();
      expect(eligible.has(undone)).toBe(true);
      for (const id of kept) expect(eligible.has(id)).toBe(false);
    });

    it("a shared-scale Wouldn't order + Don't show again (How was it?) is on Not for me, next to the Swipe Nopes (AC-04-08, AC-05-17, AC-11-48)", async () => {
      const ids = await swipeStarterBatch((p) => (p <= 3 ? "nope" : "curious"));
      const eaten = ids[9]!; // a Curious card: no other reading of this dish
      const { rows } = await db.query<{ id: string }>(
        `insert into public.meal_logs (user_id, dish_id, source, eaten_at, feedback_state)
         values ($1, $2, 'today', now() - interval '2 hours', 'pending') returning id`,
        [A, eaten],
      );
      const r = await answerFeedback(supabaseFeedbackAnswerDeps(asA), A, {
        mealLogId: rows[0]!.id,
        answer: "wouldnt_order",
        reasons: ["dont_show"],
      });
      expect(r.ok).toBe(true);

      expect((await counts()).not_for_me).toBe(4);
      expect(await listIds("not_for_me")).toEqual([...ids.slice(0, 3), eaten].sort());
      expect((await eligibleIds()).has(eaten)).toBe(false);
    });

    it("7 Swipe Want to try answers: Liked stays 0 and Not for me shows the 3 Nopes (AC-05-17, AC-11-48, AC-03-36)", async () => {
      await swipeStarterBatch((p) => (p <= 3 ? "nope" : "want"));

      const c = await counts();
      expect(c.loved).toBe(0);
      expect(c.not_for_me).toBe(3);
      expect(await listIds("loved")).toEqual([]);
    });

    // fixme(#253): the Want to try half of the test above. Deferred by the owner to #253 (coordinator default
    // 2026-12-25, .agent-handoff/266/owner-answers-e2e.md): Swipe Want to try answers need the #253 list-row design,
    // and the data is kept. #253 re-enables this test unchanged (drop `.skip`).
    it.skip("#253: Swipe Want to try shows on My Taste's Want to eat list (AC-05-17, AC-11-48)", async () => {
      const ids = await swipeStarterBatch((p) => (p <= 3 ? "nope" : "want"));
      const wanted = ids.slice(3);

      expect(await counts()).toEqual({ loved: 0, want_to_try: 7, not_for_me: 3 });
      expect(await listIds("want_to_try")).toEqual([...wanted].sort());
    });
  });
});
