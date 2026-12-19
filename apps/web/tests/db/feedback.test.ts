/**
 * Issues #85 and #86: the "How was it?" prompt and its answers (src/server/feedback/) against the local Supabase
 * stack, through the Data API as a signed-in user (row level security applies): meal_logs.feedback_state, feedback
 * rows with their signal ids, user_signals and the events in app_events. Eligibility is faked here (the local
 * catalog is empty; the entry point has its own tests); everything written goes to the real tables.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { answerFeedback, undoFeedback, type FeedbackAnswerDeps } from "../../src/server/feedback/answer";
import { dismissFeedbackPrompt, nextFeedbackPrompt, type FeedbackDueDeps } from "../../src/server/feedback/due";
import { supabaseFeedbackAnswerDeps, supabaseFeedbackDueDeps } from "../../src/server/feedback/supabase-deps";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const DISH = "FHTEST-FB-JP1";
const NAMES: Record<string, string> = { [DISH]: "Test noodles", "FHTEST-FB-NL1": "Test stew" };

function dueDeps(client: SupabaseClient): FeedbackDueDeps {
  return {
    ...supabaseFeedbackDueDeps(client),
    eligibleDishNames: async (_u, ids) => new Map(ids.filter((id) => id in NAMES).map((id) => [id, NAMES[id]])),
  };
}

describe("Feedback prompt and answers", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let dueA: FeedbackDueDeps;
    let dueB: FeedbackDueDeps;
    let answerA: FeedbackAnswerDeps;
    let answerB: FeedbackAnswerDeps;

    const clear = async () => {
      await db.query("delete from public.meal_logs where user_id = any ($1::uuid[])", [[A, B]]);
      await db.query("delete from public.user_signals where user_id = any ($1::uuid[])", [[A, B]]);
      await db.query("delete from public.app_events where user_id = any ($1::uuid[])", [[A, B]]);
    };
    const meal = async (userId: string, dishId: string, minutesAgo: number): Promise<string> =>
      (
        await db.query(
          `insert into public.meal_logs (user_id, dish_id, source, eaten_at)
           values ($1, $2, 'today', now() - make_interval(mins => $3)) returning id`,
          [userId, dishId, minutesAgo],
        )
      ).rows[0].id;
    const state = async (id: string) =>
      (await db.query("select feedback_state from public.meal_logs where id = $1", [id])).rows[0].feedback_state;
    const eventNames = async (userId: string) =>
      (
        await db.query("select event_name from public.app_events where user_id = $1 order by server_ts, event_id", [
          userId,
        ])
      ).rows.map((r) => r.event_name);

    beforeAll(async () => {
      db = await connectDb();
      const [a, b] = await Promise.all([signedInClient("A"), signedInClient("B")]);
      dueA = dueDeps(a);
      dueB = dueDeps(b);
      answerA = supabaseFeedbackAnswerDeps(a);
      answerB = supabaseFeedbackAnswerDeps(b);
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    it("asks the oldest due meal once, expires week-old ones, and leaves meals under an hour (AC-04-01..04)", async () => {
      const old = await meal(A, DISH, 8 * 24 * 60);
      const first = await meal(A, DISH, 180);
      const second = await meal(A, "FHTEST-FB-NL1", 90);
      const fresh = await meal(A, DISH, 30);

      expect(await nextFeedbackPrompt(dueA, A)).toEqual({ mealLogId: first, dishId: DISH, dishName: "Test noodles" });
      expect(await state(old)).toBe("expired");
      expect(await state(first)).toBe("shown");
      expect((await nextFeedbackPrompt(dueA, A))?.mealLogId).toBe(second);
      expect(await nextFeedbackPrompt(dueA, A)).toBeNull();
      expect(await state(fresh)).toBe("pending");
      expect(await eventNames(A)).toEqual(["feedback_expired", "feedback_prompt_shown", "feedback_prompt_shown"]);
    });

    it("an undone meal is never asked about", async () => {
      const id = await meal(A, DISH, 120);
      await db.query("update public.meal_logs set undone_at = now() where id = $1", [id]);
      expect(await nextFeedbackPrompt(dueA, A)).toBeNull();
    });

    it("dismissal is recorded once; another user cannot dismiss or answer it (AC-04-03, RLS)", async () => {
      const id = await meal(A, DISH, 120);
      await nextFeedbackPrompt(dueA, A);
      expect(await dismissFeedbackPrompt(dueB, B, id)).toBe(false);
      expect((await answerFeedback(answerB, B, { mealLogId: id, rating: "loved", reasons: [] })).ok).toBe(false);
      expect(await dismissFeedbackPrompt(dueA, A, id)).toBe(true);
      expect(await state(id)).toBe("dismissed");
      expect((await answerFeedback(answerA, A, { mealLogId: id, rating: "loved", reasons: [] })).ok).toBe(false);
    });

    it("Not for me with reasons writes feedback and scoped signals; Undo reverts them all; the stamp stays", async () => {
      const id = await meal(A, DISH, 120);
      await nextFeedbackPrompt(dueA, A);
      const r = await answerFeedback(answerA, A, { mealLogId: id, rating: "not_for_me", reasons: ["too_sour", "too_spicy"] });
      if (!r.ok) throw new Error("answer refused");
      expect(await state(id)).toBe("answered");

      const fb = (await db.query("select rating, reasons, signal_ids from public.feedback where id = $1", [r.result.feedbackId]))
        .rows[0];
      expect(fb).toMatchObject({ rating: "not_for_me", reasons: ["too_spicy", "too_sour"] });
      const signals = await db.query(
        "select id, kind, dimension, source from public.user_signals where user_id = $1 and undone_at is null order by kind, dimension",
        [A],
      );
      expect(signals.rows.map((s) => [s.kind, s.dimension, s.source])).toEqual([
        ["negative", null, "feedback"],
        ["too_much", "chili_heat", "feedback"],
        ["too_much", "sour_citrus", "feedback"],
        ["too_much", "sour_ferment", "feedback"],
      ]);
      expect([...fb.signal_ids].sort()).toEqual(signals.rows.map((s) => s.id).sort());
      const stamps = async () =>
        (await db.query("select eat_count from public.stamps where user_id = $1 and dish_id = $2", [A, DISH])).rows;
      expect(await stamps()).toEqual([{ eat_count: 1 }]);

      expect((await undoFeedback(answerA, A, r.result.feedbackId)).ok).toBe(true);
      expect(
        (await db.query("select count(*)::int as n from public.user_signals where user_id = $1 and undone_at is null", [A]))
          .rows[0].n,
      ).toBe(0);
      expect((await db.query("select undone_at from public.feedback where id = $1", [r.result.feedbackId])).rows[0].undone_at)
        .not.toBeNull();
      expect(await state(id)).toBe("shown");
      expect(await nextFeedbackPrompt(dueA, A)).toBeNull();
      expect(await stamps()).toEqual([{ eat_count: 1 }]);
      expect((await eventNames(A)).slice(-2)).toEqual(["feedback_submitted", "feedback_undone"]);
    });

    it("Loved it and It was fine write one positive / neutral feedback signal", async () => {
      const loved = await meal(A, DISH, 180);
      const fine = await meal(A, "FHTEST-FB-NL1", 120);
      await nextFeedbackPrompt(dueA, A);
      expect((await answerFeedback(answerA, A, { mealLogId: loved, rating: "loved", reasons: [] })).ok).toBe(true);
      await nextFeedbackPrompt(dueA, A);
      expect((await answerFeedback(answerA, A, { mealLogId: fine, rating: "fine", reasons: [] })).ok).toBe(true);
      const kinds = await db.query(
        "select dish_id, kind from public.user_signals where user_id = $1 and source = 'feedback' order by kind",
        [A],
      );
      expect(kinds.rows).toEqual([
        { dish_id: "FHTEST-FB-NL1", kind: "neutral" },
        { dish_id: DISH, kind: "positive" },
      ]);
    });
  });
});
