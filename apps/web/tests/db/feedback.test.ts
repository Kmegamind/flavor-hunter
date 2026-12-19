/**
 * Issues #85 and #86: Recently eaten and the "How was it?" answers (src/server/feedback/) against the local Supabase
 * stack, through the Data API as a signed-in user (row level security applies): meal_logs.feedback_state, feedback
 * rows with their signal ids, user_signals and the events in app_events. Dish names are faked here (the local
 * catalog is empty); everything else reads and writes the real tables.
 * Runs against the local Supabase stack; skipped without one unless FH_REQUIRE_SUPABASE_TESTS=1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { answerFeedback, undoFeedback, type FeedbackAnswerDeps } from "../../src/server/feedback/answer";
import { loadRecentlyEaten, type RecentlyEatenDeps } from "../../src/server/feedback/recent";
import { supabaseFeedbackAnswerDeps, supabaseRecentlyEatenDeps } from "../../src/server/feedback/supabase-deps";
import { connectDb, hasStack, required, signedInClient, TEST_USERS } from "./helpers";

const A = TEST_USERS.A.id;
const B = TEST_USERS.B.id;
const DISH = "FHTEST-FB-JP1";
const NAMES: Record<string, string> = { [DISH]: "Test noodles", "FHTEST-FB-NL1": "Test stew" };

function recentDeps(client: SupabaseClient): RecentlyEatenDeps {
  const deps = supabaseRecentlyEatenDeps(client);
  return {
    ...deps,
    store: {
      ...deps.store,
      dishNames: async (ids) => new Map(ids.filter((id) => id in NAMES).map((id) => [id, NAMES[id]])),
    },
  };
}

describe("Recently eaten and feedback answers", () => {
  it.runIf(required)("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL / _PUBLISHABLE_KEY unset or not local").toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    let recentA: RecentlyEatenDeps;
    let recentB: RecentlyEatenDeps;
    let answerA: FeedbackAnswerDeps;
    let answerB: FeedbackAnswerDeps;

    const clear = async () => {
      await db.query("delete from public.meal_logs where user_id = any ($1::uuid[])", [[A, B]]);
      await db.query("delete from public.user_signals where user_id = any ($1::uuid[])", [[A, B]]);
      await db.query("delete from public.app_events where user_id = any ($1::uuid[])", [[A, B]]);
    };
    const meal = async (userId: string, dishId: string, hoursAgo: number, state = "pending"): Promise<string> =>
      (
        await db.query(
          `insert into public.meal_logs (user_id, dish_id, source, eaten_at, feedback_state)
           values ($1, $2, 'today', now() - make_interval(hours => $3), $4) returning id`,
          [userId, dishId, hoursAgo, state],
        )
      ).rows[0].id;
    const state = async (id: string) =>
      (await db.query("select feedback_state from public.meal_logs where id = $1", [id])).rows[0].feedback_state;

    beforeAll(async () => {
      db = await connectDb();
      const [a, b] = await Promise.all([signedInClient("A"), signedInClient("B")]);
      recentA = recentDeps(a);
      recentB = recentDeps(b);
      answerA = supabaseFeedbackAnswerDeps(a);
      answerB = supabaseFeedbackAnswerDeps(b);
    });
    beforeEach(clear);
    afterAll(async () => {
      if (db) await clear();
      await db?.end();
    });

    it("lists the last 7 days, newest first, undone meals left out, at most 10 (AC-04-01, AC-04-04)", async () => {
      await meal(A, DISH, 8 * 24);
      const undone = await meal(A, DISH, 1);
      await db.query("update public.meal_logs set undone_at = now() where id = $1", [undone]);
      const ids: string[] = [];
      for (let h = 2; h <= 13; h++) ids.push(await meal(A, h % 2 ? DISH : "FHTEST-FB-NL1", h));
      await meal(B, DISH, 2);

      const rows = await loadRecentlyEaten(recentA, A);
      expect(rows.map((r) => r.mealLogId)).toEqual(ids.slice(0, 10));
      expect(rows[0]).toMatchObject({ dishName: "Test stew", answer: null });
      expect(await loadRecentlyEaten(recentB, B)).toHaveLength(1);
    });

    it("Not for me with reasons: the row shows the answer; Undo reverts the signals and the row; the stamp stays", async () => {
      const id = await meal(A, DISH, 3);
      const r = await answerFeedback(answerA, A, { mealLogId: id, rating: "not_for_me", reasons: ["too_sour", "too_spicy"] });
      if (!r.ok) throw new Error("answer refused");
      expect(await state(id)).toBe("answered");
      expect((await loadRecentlyEaten(recentA, A))[0].answer).toEqual({ rating: "not_for_me", feedbackId: r.result.feedbackId });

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
      expect(await state(id)).toBe("pending");
      expect((await loadRecentlyEaten(recentA, A))[0].answer).toBeNull();
      expect(await stamps()).toEqual([{ eat_count: 1 }]);
      const names = (
        await db.query("select event_name from public.app_events where user_id = $1 order by server_ts, event_id", [A])
      ).rows.map((e) => e.event_name);
      expect(names).toEqual(["feedback_submitted", "feedback_undone"]);
    });

    it("answers once per meal; another user cannot answer it; an undone meal cannot be answered", async () => {
      const id = await meal(A, DISH, 3);
      expect((await answerFeedback(answerB, B, { mealLogId: id, rating: "loved", reasons: [] })).ok).toBe(false);
      expect((await answerFeedback(answerA, A, { mealLogId: id, rating: "fine", reasons: [] })).ok).toBe(true);
      expect((await answerFeedback(answerA, A, { mealLogId: id, rating: "loved", reasons: [] })).ok).toBe(false);
      const undone = await meal(A, DISH, 4);
      await db.query("update public.meal_logs set undone_at = now() where id = $1", [undone]);
      expect((await answerFeedback(answerA, A, { mealLogId: undone, rating: "fine", reasons: [] })).ok).toBe(false);
    });

    it("meals left by the earlier automatic prompt (shown, dismissed, expired) can still be answered", async () => {
      for (const s of ["shown", "dismissed", "expired"]) {
        const id = await meal(A, DISH, 5, s);
        expect((await answerFeedback(answerA, A, { mealLogId: id, rating: "loved", reasons: [] })).ok, s).toBe(true);
      }
    });
  });
});
