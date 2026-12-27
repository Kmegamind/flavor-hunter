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
import { createProfile, replay } from "../../src/engine/taste";
import { FLAVOUR_DIMENSIONS, type Dish } from "../../src/engine/types";
import type { CatalogSnapshot } from "../../src/server/catalog/snapshot";
import { getEligibleDishes } from "../../src/server/eligibility/service";
import { supabaseEligibilityDeps } from "../../src/server/eligibility/supabase-deps";
import { answerFeedback, undoFeedback } from "../../src/server/feedback/answer";
import { supabaseFeedbackAnswerDeps } from "../../src/server/feedback/supabase-deps";
import { TASTE_CONSTANTS } from "../../src/engine/config/taste-constants";
// Issue #253 pins: ledgerCraveResponse (POST /api/ledger/crave { dishId, crave }), the tag action handlers and their
// Supabase deps, and supabaseTasteProfileDeps(client).hiddenTagIds (the Taste profile's read of user_hidden_tags).
import { ledgerCraveResponse, ledgerRemoveResponse, ledgerRestoreResponse } from "../../src/server/ledger/actions";
import { supabaseTagActionDeps, supabaseTasteProfileDeps } from "../../src/server/my-taste/supabase-deps";
import { hideTagResponse, unhideTagResponse } from "../../src/server/my-taste/tag-actions";
import { loadLedgerCounts, loadLedgerList } from "../../src/server/ledger/ledger";
import { supabaseLedgerActionDeps, supabaseLedgerDeps } from "../../src/server/ledger/supabase-deps";
import { supabaseProfileStore } from "../../src/server/profile/profile-service";
import { supabaseSwipeStore } from "../../src/server/swipe/supabase-store";
import { finishBatch, getSwipeState, recordSwipe, type SwipeDeps, type SwipeState } from "../../src/server/swipe/swipe";
import { engineCatalog, supabaseTasteRows, tasteEvents } from "../../src/server/taste/taste-input";
import { withTaste } from "../taste/route-fixtures";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const PREFIX = "FHTEST-MTL-";
const USER_TABLES = [
  "feedback",
  "swipe_batches",
  "user_signals",
  "user_dish_lists",
  "user_hidden_tags",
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

    /**
     * The first (starter) batch, answered card by card as POST /api/swipe/action does (replacement cards included,
     * AC-01-24); the returned ids are the first 10 cards in order. The last card opens the recap
     * and Done (POST /api/swipe/done, no change) applies it (issue #249, AC-03-17).
     */
    async function swipeStarterBatch(answerOf: (position: number) => "nope" | "want" | "curious") {
      const batch = batchOf(await getSwipeState(swipeDeps(asA)));
      expect(batch.total).toBe(10);
      const ids = batch.cards.map((c) => c.dishId);
      let last: SwipeState = batch;
      // The starter batch is the onboarding batch: each Curious (No impression) answer draws one replacement card at
      // the end, at most ONBOARDING_REPLACEMENTS_MAX (AC-01-24), so answer until the batch reaches its recap.
      for (let p = 1; last.kind === "batch" && last.swiped < last.total; p += 1) {
        expect(p, "the onboarding batch holds at most 13 cards (AC-01-24)").toBeLessThanOrEqual(13);
        last = await recordSwipe(swipeDeps(asA), { batchId: batch.batchId, position: p, action: answerOf(p), input: "button" });
      }
      expect(last.kind === "batch" && last.swiped === last.total).toBe(true);
      const applied = await finishBatch(swipeDeps(asA), { batchId: batch.batchId, answers: [] });
      expect(applied.kind).toBe("applied");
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

    /**
     * #266 safety review of bbe0901 (.agent-handoff/266/review-safety-delta.md, finding 1). A user Noped dish X in the
     * old app (a `nope` swipe row and its `negative` swipe signal, both with no version_id) and undid it on Not for
     * me; then Nopes X again on Swipe now, and taps Undo on Not for me again. Each Undo is one tap (PRD rule 4), so X is
     * back everywhere: eligible, off Not for me, and not excluded by the taste filter Swipe and Today run (the taste
     * profile is the replay of tasteEvents over the same stored rows, src/server/swipe/swipe.ts and
     * src/server/today/picks.ts). The old rows are seeded as the old app wrote them (version_id null, written as in
     * tests/db/version-id-trigger.test.ts), dated before the new Nope; the old Undo is stored on the signal.
     */
    it("an old Nope undone, then a new Swipe Nope undone on Not for me: the dish is eligible, off Not for me and not excluded on Swipe or Today (AC-05-21, AC-07-13, AC-11-48 rule b, PRD rule 4)", async () => {
      const ids = await swipeStarterBatch((p) => (p === 1 ? "nope" : "curious"));
      const x = ids[0]!;

      // The old app's Nope on x, a month ago, undone the next day.
      const oldBatch = (
        await db.query<{ id: string }>(
          `insert into public.swipe_batches (user_id, dish_ids, started_at)
           values ($1, array[$2]::text[], now() - interval '30 days') returning id`,
          [A, x],
        )
      ).rows[0]!.id;
      await db.query(
        `insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input, created_at)
         values ($1, $2, 1, $3, 'nope', 'button', now() - interval '30 days')`,
        [A, oldBatch, x],
      );
      await db.query(`update public.swipe_actions set version_id = null where batch_id = $1`, [oldBatch]);
      await db.query(`update public.swipe_batches set completed_at = now() - interval '30 days' where id = $1`, [oldBatch]);
      const oldSignal = (
        await db.query<{ id: string }>(
          `insert into public.user_signals (user_id, kind, dish_id, source, created_at, undone_at)
           values ($1, 'negative', $2, 'swipe', now() - interval '30 days', now() - interval '29 days') returning id`,
          [A, x],
        )
      ).rows[0]!.id;
      await db.query(`update public.user_signals set version_id = null where id = $1`, [oldSignal]);

      // The new Nope is on Not for me, and hides x.
      expect(await listIds("not_for_me")).toEqual([x]);
      expect((await eligibleIds()).has(x)).toBe(false);

      // Undo on Not for me, one tap.
      const response = await ledgerRemoveResponse(
        new Request("http://localhost/api/ledger/remove", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ list: "not_for_me", dishId: x }),
        }),
        supabaseLedgerActionDeps(asA),
      );
      expect(response.status).toBe(200);

      expect(await listIds("not_for_me")).toEqual([]);
      expect((await eligibleIds()).has(x)).toBe(true);
      const rows = await supabaseTasteRows(asA)(A);
      // The seeded old rows are really read (an old Nope with no version_id, its undone signal).
      expect(rows.swipeActions.some((r) => r.dish_id === x && r.action === "nope" && r.version_id === null)).toBe(true);
      expect(rows.signals.some((s) => s.id === oldSignal && s.undone_at !== null)).toBe(true);
      const events = tasteEvents(rows, CATALOG);
      const profile = replay(
        createProfile({ home_countries: [] }),
        events.map((e) => e.event),
        engineCatalog(CATALOG).rows,
      );
      expect(profile.excluded, `${x} was undone twice; nothing on any list could undo an exclusion`).not.toContain(x);
    });

    // #266 safety review (coverage gap): a Not for me entry held in both tables, a Swipe Nope's `negative` signal and a
    // Not for me list row (How was it? Wouldn't order + Don't show again, AC-04-08). Undo on Not for me takes out both;
    // the toast's Undo (POST /api/ledger/restore with the ids it got) puts both back, so the dish is hidden again.
    it("the toast's Undo after Undo on Not for me restores both the swipe signal and the list row (AC-05-21, AC-07-13, PRD rule 4)", async () => {
      const ids = await swipeStarterBatch((p) => (p === 1 ? "nope" : "curious"));
      const x = ids[0]!;
      const meal = await db.query<{ id: string }>(
        `insert into public.meal_logs (user_id, dish_id, source, eaten_at, feedback_state)
         values ($1, $2, 'today', now() - interval '2 hours', 'pending') returning id`,
        [A, x],
      );
      const answered = await answerFeedback(supabaseFeedbackAnswerDeps(asA), A, {
        mealLogId: meal.rows[0]!.id,
        answer: "wouldnt_order",
        reasons: ["dont_show"],
      });
      expect(answered.ok).toBe(true);

      const liveSwipeSignals = async () =>
        (
          await db.query<{ id: string }>(
            `select id from public.user_signals
              where user_id = $1 and dish_id = $2 and kind = 'negative' and source = 'swipe' and undone_at is null`,
            [A, x],
          )
        ).rows.map((r) => r.id);
      const liveListRows = async () =>
        (
          await db.query<{ id: string }>(
            `select id from public.user_dish_lists
              where user_id = $1 and dish_id = $2 and list = 'not_for_me' and removed_at is null`,
            [A, x],
          )
        ).rows.map((r) => r.id);
      const signalsBefore = await liveSwipeSignals();
      const listBefore = await liveListRows();
      expect(signalsBefore).toHaveLength(1);
      expect(listBefore).toHaveLength(1);

      const post = (path: string, body: unknown) =>
        new Request(`http://localhost${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      const removed = await ledgerRemoveResponse(post("/api/ledger/remove", { list: "not_for_me", dishId: x }), supabaseLedgerActionDeps(asA));
      expect(removed.status).toBe(200);
      const { signalIds } = (await removed.json()) as { signalIds: string[] };
      expect(signalIds).toEqual(expect.arrayContaining([...signalsBefore, ...listBefore]));
      expect(await liveSwipeSignals()).toEqual([]);
      expect(await liveListRows()).toEqual([]);
      expect((await eligibleIds()).has(x)).toBe(true);

      const restored = await ledgerRestoreResponse(post("/api/ledger/restore", { signalIds }), supabaseLedgerActionDeps(asA));
      expect(restored.status).toBe(200);
      expect(await liveSwipeSignals()).toEqual(signalsBefore);
      expect(await liveListRows()).toEqual(listBefore);
      expect(await listIds("not_for_me")).toEqual([x]);
      expect((await eligibleIds()).has(x)).toBe(false);
    });

    // Re-enabled by #253 (was fixme(#253), deferred by the owner from #266): Swipe Want to try answers are on My
    // Taste's Want to eat list (the `want_to_try` key; its title is "Want to eat").
    it("#253: Swipe Want to try shows on My Taste's Want to eat list (AC-05-17, AC-11-48)", async () => {
      const ids = await swipeStarterBatch((p) => (p <= 3 ? "nope" : "want"));
      const wanted = ids.slice(3);

      expect(await counts()).toEqual({ loved: 0, want_to_try: 7, not_for_me: 3 });
      expect(await listIds("want_to_try")).toEqual([...wanted].sort());
    });

    // ---- issue #253: the lists read user_dish_lists; the star toggle; hidden tags ----

    /** One "How was it?" answer on a fresh meal of `dishId`, through the app's own answer code (issue 252). */
    async function answerHowWasIt(dishId: string, answer: "crave" | "would_order" | "wouldnt_order", reasons: string[] = []) {
      const { rows } = await db.query<{ id: string }>(
        `insert into public.meal_logs (user_id, dish_id, source, eaten_at, feedback_state)
         values ($1, $2, 'today', now() - interval '2 hours', 'pending') returning id`,
        [A, dishId],
      );
      const r = await answerFeedback(supabaseFeedbackAnswerDeps(asA), A, {
        mealLogId: rows[0]!.id,
        answer,
        reasons: reasons as never,
      });
      expect(r.ok).toBe(true);
    }

    const post = (path: string, body: unknown) =>
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    it("#253: a How was it? Would order and a Crave are on Liked (read from user_dish_lists), the Crave first with the star (AC-05-17, AC-04-16)", async () => {
      const [would, crave] = [DISHES[0]!.dishId, DISHES[1]!.dishId];
      await answerHowWasIt(would, "would_order");
      await answerHowWasIt(crave, "crave");

      expect((await counts()).loved).toBe(2);
      const rows = await loadLedgerList(supabaseLedgerDeps(asA), A, "loved");
      expect(rows.map((r) => [r.dishId, r.crave])).toEqual([
        [crave, true],
        [would, false],
      ]);
    });

    it("#253: a plain Wouldn't order from How was it? is on no list; with Don't show again it is on Not for me only (AC-05-30)", async () => {
      const [plain, dontShow] = [DISHES[2]!.dishId, DISHES[3]!.dishId];
      await answerHowWasIt(plain, "wouldnt_order", ["too_spicy"]);
      await answerHowWasIt(dontShow, "wouldnt_order", ["dont_show"]);

      expect(await counts()).toEqual({ loved: 0, want_to_try: 0, not_for_me: 1 });
      expect(await listIds("not_for_me")).toEqual([dontShow]);
    });

    it("#253: the star toggle on Liked replaces the answer (Would order <-> Crave), one live list row, and the replayed profile follows (AC-05-19, AC-05-30, AC-12-08)", async () => {
      const x = DISHES[4]!.dishId;
      await answerHowWasIt(x, "would_order");
      const deps = supabaseLedgerActionDeps(asA);
      const answerOf = async () => {
        const rows = await supabaseTasteRows(asA)(A);
        const p = replay(createProfile({ home_countries: [] }), tasteEvents(rows, CATALOG).map((e) => e.event), engineCatalog(CATALOG).rows);
        return p.answers[x];
      };
      const liveRows = async () =>
        (
          await db.query<{ list: string; crave: boolean }>(
            `select list, crave from public.user_dish_lists where user_id = $1 and dish_id = $2 and removed_at is null`,
            [A, x],
          )
        ).rows;
      expect(await answerOf()).toBe(TASTE_CONSTANTS.V_LIKE);

      const on = await ledgerCraveResponse(post("/api/ledger/crave", { dishId: x, crave: true }), deps);
      expect(on.status).toBe(200);
      expect(await liveRows()).toEqual([{ list: "liked", crave: true }]);
      expect((await loadLedgerList(supabaseLedgerDeps(asA), A, "loved")).map((r) => [r.dishId, r.crave])).toEqual([[x, true]]);
      expect(await answerOf()).toBe(TASTE_CONSTANTS.V_CRAVE);

      const off = await ledgerCraveResponse(post("/api/ledger/crave", { dishId: x, crave: false }), deps);
      expect(off.status).toBe(200);
      expect(await liveRows()).toEqual([{ list: "liked", crave: false }]);
      expect(await answerOf()).toBe(TASTE_CONSTANTS.V_LIKE);
    });

    it("#253: the star toggle answers 404 for a dish that is not on Liked and writes nothing", async () => {
      const x = DISHES[5]!.dishId;
      const res = await ledgerCraveResponse(post("/api/ledger/crave", { dishId: x, crave: true }), supabaseLedgerActionDeps(asA));
      expect(res.status).toBe(404);
      const { rows } = await db.query(`select 1 from public.user_dish_lists where user_id = $1 and dish_id = $2`, [A, x]);
      expect(rows).toHaveLength(0);
    });

    it("#253: Remove on a Liked row from How was it? takes it off Liked; the toast's Undo puts it back (AC-05-19, PRD rule 4)", async () => {
      const x = DISHES[6]!.dishId;
      await answerHowWasIt(x, "crave");
      const removed = await ledgerRemoveResponse(post("/api/ledger/remove", { list: "loved", dishId: x }), supabaseLedgerActionDeps(asA));
      expect(removed.status).toBe(200);
      expect((await counts()).loved).toBe(0);
      const { signalIds } = (await removed.json()) as { signalIds: string[] };
      const restored = await ledgerRestoreResponse(post("/api/ledger/restore", { signalIds }), supabaseLedgerActionDeps(asA));
      expect(restored.status).toBe(200);
      expect(await listIds("loved")).toEqual([x]);
    });

    it("#253: Not right writes a live user_hidden_tags row, My Taste reads it, and Undo sets undone_at and keeps the row (AC-12-20, PRD rule 4)", async () => {
      await db.query(`delete from public.user_hidden_tags where user_id = $1`, [A]);
      const tagDeps = supabaseTagActionDeps(asA);
      const profileDeps = supabaseTasteProfileDeps(asA);

      expect((await hideTagResponse(post("/api/my-taste/tags/hide", { tagId: "fhtest_tag" }), tagDeps)).status).toBe(200);
      // Hiding twice keeps one live row (AC-12-20: hiding a hidden tag changes nothing).
      expect((await hideTagResponse(post("/api/my-taste/tags/hide", { tagId: "fhtest_tag" }), tagDeps)).status).toBe(200);
      const live = await db.query(`select id from public.user_hidden_tags where user_id = $1 and tag_id = 'fhtest_tag' and undone_at is null`, [A]);
      expect(live.rows).toHaveLength(1);
      expect(await profileDeps.hiddenTagIds(A)).toEqual(["fhtest_tag"]);

      expect((await unhideTagResponse(post("/api/my-taste/tags/unhide", { tagId: "fhtest_tag" }), tagDeps)).status).toBe(200);
      expect(await profileDeps.hiddenTagIds(A)).toEqual([]);
      const all = await db.query<{ undone_at: string | null }>(
        `select undone_at from public.user_hidden_tags where user_id = $1 and tag_id = 'fhtest_tag'`,
        [A],
      );
      expect(all.rows).toHaveLength(1);
      expect(all.rows[0]!.undone_at).not.toBeNull();
      await db.query(`delete from public.user_hidden_tags where user_id = $1`, [A]);
    });

    /**
     * Issue #311, AC-11-58: the user's Remove in My dishes writes `removal_reason` `remove` (here the Not for me row's
     * "Undo" button, AC-05-21, the Remove on main); its toast Undo clears `removed_at` and `removal_reason` in one
     * update; and an explicit Remove wins: a later "How was it?" Undo, of the answer that wrote the row or of another
     * one, neither puts the row back nor turns it into `undo` (coordinator default 2026-12-26: also for the same answer).
     * Remove on Liked / Want to eat list rows and the reader that withdraws answers ship in #253 (pending notes below).
     */
    describe("removal_reason: the user's Remove (AC-11-58, #311)", () => {
      const post = (path: string, body: unknown) =>
        new Request(`http://localhost${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      const removeNotForMe = async (dishId: string) => {
        const res = await ledgerRemoveResponse(post("/api/ledger/remove", { list: "not_for_me", dishId }), supabaseLedgerActionDeps(asA));
        expect(res.status).toBe(200);
        return ((await res.json()) as { signalIds: string[] }).signalIds;
      };
      const eatAndAnswer = async (dishId: string, hoursAgo: number, answer: "crave" | "would_order" | "wouldnt_order", reasons: "dont_show"[] = []) => {
        const { rows } = await db.query<{ id: string }>(
          `insert into public.meal_logs (user_id, dish_id, source, eaten_at, feedback_state)
           values ($1, $2, 'today', now() - make_interval(hours => $3), 'pending') returning id`,
          [A, dishId, hoursAgo],
        );
        const r = await answerFeedback(supabaseFeedbackAnswerDeps(asA), A, { mealLogId: rows[0]!.id, answer, reasons });
        if (!r.ok) throw new Error(`answer ${answer} refused`);
        return r.result.feedbackId;
      };
      /** Every list row of the dish, oldest first. */
      const rowsOf = async (dishId: string) =>
        (
          await db.query<{ id: string; list: string; live: boolean; removal_reason: string | null; removed_at: Date | null }>(
            `select id, list, removed_at is null as live, removal_reason, removed_at from public.user_dish_lists
              where user_id = $1 and dish_id = $2 order by created_at, removed_at nulls last`,
            [A, dishId],
          )
        ).rows;

      it("Undo on a Not for me row writes remove; the toast's Undo clears removed_at and removal_reason (AC-05-21)", async () => {
        const ids = await swipeStarterBatch(() => "curious");
        const x = ids[0]!;
        await eatAndAnswer(x, 2, "wouldnt_order", ["dont_show"]);
        const [row] = await rowsOf(x);
        expect(row).toMatchObject({ list: "not_for_me", live: true, removal_reason: null });

        const signalIds = await removeNotForMe(x);
        expect(signalIds).toContain(row!.id);
        expect(await rowsOf(x)).toEqual([expect.objectContaining({ id: row!.id, live: false, removal_reason: "remove" })]);

        const restored = await ledgerRestoreResponse(post("/api/ledger/restore", { signalIds }), supabaseLedgerActionDeps(asA));
        expect(restored.status).toBe(200);
        expect(await rowsOf(x)).toEqual([{ id: row!.id, list: "not_for_me", live: true, removal_reason: null, removed_at: null }]);
        expect((await eligibleIds()).has(x)).toBe(false);
      });

      it("Remove wins over the Undo of the answer that wrote the row: the row stays removed as remove (coordinator default)", async () => {
        const ids = await swipeStarterBatch(() => "curious");
        const x = ids[0]!;
        const f = await eatAndAnswer(x, 2, "wouldnt_order", ["dont_show"]);
        await removeNotForMe(x);
        const [removed] = await rowsOf(x);

        expect((await undoFeedback(supabaseFeedbackAnswerDeps(asA), A, f)).ok).toBe(true);

        expect(await rowsOf(x)).toEqual([removed]);
        expect(removed).toMatchObject({ live: false, removal_reason: "remove" });
        expect(await listIds("not_for_me")).toEqual([]);
        expect((await eligibleIds()).has(x)).toBe(true);
      });

      it("a Remove followed by the Undo of a different answer does not restore: the dish stays off Not for me (AC-11-58)", async () => {
        const ids = await swipeStarterBatch(() => "curious");
        const x = ids[0]!;
        const f1 = await eatAndAnswer(x, 5, "would_order");
        await eatAndAnswer(x, 3, "wouldnt_order", ["dont_show"]);
        await removeNotForMe(x);
        const before = await rowsOf(x);
        expect(before.map((r) => [r.list, r.live, r.removal_reason])).toEqual([
          ["liked", false, "move"],
          ["not_for_me", false, "remove"],
        ]);

        // Undo of the earlier Would order, a separate answer: the Remove of the later answer's row stands.
        expect((await undoFeedback(supabaseFeedbackAnswerDeps(asA), A, f1)).ok).toBe(true);

        const after = await rowsOf(x);
        expect(after.find((r) => r.id === before[1]!.id), "the remove row is unchanged").toEqual(before[1]);
        expect(after.filter((r) => r.live), "nothing put back on any list").toEqual([]);
        expect(await listIds("not_for_me")).toEqual([]);
        expect((await eligibleIds()).has(x), "the user took the dish off Not for me; it stays shown").toBe(true);
      });

      // Pending for #253 (the reader and the Liked / Want to eat list-row Remove are not on main; AC-11-58 "Reading").
      it.todo("#253: Remove on a Liked row writes remove on the list row (AC-05-19, AC-11-58)");
      it.todo("#253: Remove on a Want to eat row writes remove on the list row (AC-05-20, AC-11-58)");
      it.todo("#253: Remove on an answered favourite writes remove (AC-05-17, AC-11-58)");
      it.todo("#253: Remove, then the toast Undo of that Remove: the withdrawn answers and saves count again in tasteEvents (AC-12-08)");
      it.todo("#253: Remove, then the Undo of a different answer: the answers the Remove withdrew stay withdrawn in tasteEvents (AC-12-08)");
      it.todo("#253: Remove, then the Undo of the answer that wrote the row: answers older than it stay withdrawn (AC-12-08)");
      it.todo("#253: only remove rows withdraw earlier answers; move and undo rows withdraw nothing beyond their own answer (AC-11-58)");
      it.todo("#253: the Crave star toggle on a Liked row takes the old row off as move (AC-05-19)");
    });
  });
});
