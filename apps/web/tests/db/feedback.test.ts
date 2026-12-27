/**
 * Issues #85, #86 and #252: Recently eaten and the "How was it?" answers on the shared scale (src/server/feedback/)
 * against the local Supabase stack, through the Data API as a signed-in user (row level security applies):
 * meal_logs.feedback_state, feedback rows (answer, reasons, version_id, signal ids), user_signals, the My dishes lists
 * in user_dish_lists and the events in app_events. Dish names are faked here (the local catalog is empty); everything
 * else reads and writes the real tables.
 *
 * #252 (docs/features/04-feedback.md AC-04-03, AC-04-07, AC-04-08, AC-04-09, AC-04-16; 11 AC-11-48; 12 AC-12-02):
 *   - Crave / Would order / Wouldn't order are stored in `feedback.answer` with the shared chips; never `rating`;
 *   - Crave or Would order puts the dish on Liked (the star for Crave); a dish on Want to eat moves to Liked;
 *   - only Don't show again puts the dish on Not for me; the stamp stays;
 *   - Undo reverts the answer, its chips and any list move (PRD rule 4);
 *   - every new feedback and signal row carries the version_id, sent by the writer (not only filled by the #247
 *     trigger; #266 review notes);
 *   - old rows (`rating` loved / fine / not_for_me) stay as they are and read as mapped (AC-11-48).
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
import { listSignals } from "../../src/server/signals/signals";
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
    let clientA: SupabaseClient;

    const clear = async () => {
      await db.query("delete from public.meal_logs where user_id = any ($1::uuid[])", [[A, B]]);
      await db.query("delete from public.user_signals where user_id = any ($1::uuid[])", [[A, B]]);
      await db.query("delete from public.user_dish_lists where user_id = any ($1::uuid[])", [[A, B]]);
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
    /** The user's live My dishes list rows (AC-05-17): one per version at most. */
    const liveLists = async (userId: string) =>
      (
        await db.query(
          `select list, dish_id, version_id, crave from public.user_dish_lists
            where user_id = $1 and removed_at is null order by created_at, list`,
          [userId],
        )
      ).rows;
    const liveSignals = async (userId: string) =>
      (
        await db.query(
          `select id, kind, dish_id, version_id, chip, source from public.user_signals
            where user_id = $1 and undone_at is null order by created_at, chip nulls first`,
          [userId],
        )
      ).rows;
    const feedbackRow = async (id: string) =>
      (
        await db.query(
          "select answer, rating, reasons, version_id, signal_ids, undone_at is not null as undone from public.feedback where id = $1",
          [id],
        )
      ).rows[0];
    const stamps = async (userId: string) =>
      (await db.query("select eat_count from public.stamps where user_id = $1 and dish_id = $2", [userId, DISH])).rows;
    /** Put the dish on Want to eat as a Swipe answer from the shared scale would (05, AC-05-17). */
    const wantToEat = async (userId: string, dishId: string) =>
      db.query(
        `insert into public.user_dish_lists (user_id, list, dish_id, version_id, source)
         values ($1, 'want_to_eat', $2, $2, 'swipe')`,
        [userId, dishId],
      );

    beforeAll(async () => {
      db = await connectDb();
      const [a, b] = await Promise.all([signedInClient("A"), signedInClient("B")]);
      recentA = recentDeps(a);
      recentB = recentDeps(b);
      answerA = supabaseFeedbackAnswerDeps(a);
      answerB = supabaseFeedbackAnswerDeps(b);
      clientA = a;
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

    it("Crave: feedback.answer crave with the version, a crave signal, Liked with the star; the row shows Crave (AC-04-16, AC-04-03)", async () => {
      const id = await meal(A, DISH, 3);
      const r = await answerFeedback(answerA, A, { mealLogId: id, answer: "crave", reasons: [] });
      if (!r.ok) throw new Error("answer refused");
      expect(await state(id)).toBe("answered");

      const fb = await feedbackRow(r.result.feedbackId);
      expect(fb).toMatchObject({ answer: "crave", rating: null, reasons: [], version_id: DISH, undone: false });

      const signals = await liveSignals(A);
      expect(signals.length).toBeGreaterThan(0);
      for (const s of signals) expect(s).toMatchObject({ dish_id: DISH, version_id: DISH, source: "feedback", chip: null });
      expect(signals.map((s) => s.kind)).toContain("crave");
      // Nothing on the retired scale is written (AC-11-48 reads old kinds only from old rows).
      expect(signals.map((s) => s.kind).filter((k) => ["positive", "neutral", "negative", "too_much", "too_little"].includes(k))).toEqual([]);
      expect([...fb.signal_ids].sort()).toEqual(signals.map((s) => s.id).sort());

      expect(await liveLists(A)).toEqual([{ list: "liked", dish_id: DISH, version_id: DISH, crave: true }]);
      expect((await loadRecentlyEaten(recentA, A))[0].answer).toEqual({ answer: "crave", feedbackId: r.result.feedbackId });

      const events = (
        await db.query("select event_name, props from public.app_events where user_id = $1 order by server_ts, event_id", [A])
      ).rows;
      expect(events).toEqual([
        {
          event_name: "feedback_submitted",
          props: { meal_log_id: id, rating: "crave", reasons: [], n_reasons: 0 },
        },
      ]);
    });

    it("Would order on a Want to eat dish moves it to Liked without the star; Undo puts it back on Want to eat (AC-04-16, AC-04-09)", async () => {
      await wantToEat(A, DISH);
      const id = await meal(A, DISH, 3);
      const r = await answerFeedback(answerA, A, { mealLogId: id, answer: "would_order", reasons: [] });
      if (!r.ok) throw new Error("answer refused");

      expect(await liveLists(A)).toEqual([{ list: "liked", dish_id: DISH, version_id: DISH, crave: false }]);
      expect(await feedbackRow(r.result.feedbackId)).toMatchObject({ answer: "would_order", rating: null, version_id: DISH });
      expect((await liveSignals(A)).map((s) => s.kind)).toContain("would_order");
      // The old Want to eat row is kept, marked removed (PRD rule 4: rows are kept).
      expect(
        (await db.query("select count(*)::int as n from public.user_dish_lists where user_id = $1 and list = 'want_to_eat'", [A]))
          .rows[0].n,
      ).toBeGreaterThanOrEqual(1);

      expect((await undoFeedback(answerA, A, r.result.feedbackId)).ok).toBe(true);
      expect(await liveLists(A)).toEqual([{ list: "want_to_eat", dish_id: DISH, version_id: DISH, crave: false }]);
      expect(await liveSignals(A)).toEqual([]);
      expect(await state(id)).toBe("pending");
      expect((await loadRecentlyEaten(recentA, A))[0].answer).toBeNull();
      expect(await feedbackRow(r.result.feedbackId)).toMatchObject({ undone: true });
    });

    it("Crave on a dish not on any list: Undo takes it off Liked again (AC-04-09)", async () => {
      const id = await meal(A, DISH, 3);
      const r = await answerFeedback(answerA, A, { mealLogId: id, answer: "crave", reasons: [] });
      if (!r.ok) throw new Error("answer refused");
      expect((await undoFeedback(answerA, A, r.result.feedbackId)).ok).toBe(true);
      expect(await liveLists(A)).toEqual([]);
      expect(await liveSignals(A)).toEqual([]);
      const names = (
        await db.query("select event_name from public.app_events where user_id = $1 order by server_ts, event_id", [A])
      ).rows.map((e) => e.event_name);
      expect(names).toEqual(["feedback_submitted", "feedback_undone"]);
    });

    it("Wouldn't order with Too spicy and Don't show again: chips stored, Not for me list, stamp stays; Undo reverts all (AC-04-07, AC-04-08, AC-04-09)", async () => {
      await wantToEat(A, DISH);
      const id = await meal(A, DISH, 3);
      const r = await answerFeedback(answerA, A, {
        mealLogId: id,
        answer: "wouldnt_order",
        reasons: ["dont_show", "too_spicy"],
      });
      if (!r.ok) throw new Error("answer refused");

      const fb = await feedbackRow(r.result.feedbackId);
      expect(fb).toMatchObject({ answer: "wouldnt_order", rating: null, reasons: ["too_spicy", "dont_show"], version_id: DISH });
      const signals = await liveSignals(A);
      for (const s of signals) expect(s).toMatchObject({ kind: "wouldnt_order", dish_id: DISH, version_id: DISH, source: "feedback" });
      expect(signals.map((s) => s.chip).filter((c) => c !== null).sort()).toEqual(["dont_show", "too_spicy"]);
      expect([...fb.signal_ids].sort()).toEqual(signals.map((s) => s.id).sort());
      // Only Don't show again puts the dish on Not for me; a dish is on one live list at most (AC-12-08).
      expect(await liveLists(A)).toEqual([{ list: "not_for_me", dish_id: DISH, version_id: DISH, crave: false }]);
      expect(await stamps(A)).toEqual([{ eat_count: 1 }]);
      expect((await loadRecentlyEaten(recentA, A))[0].answer).toEqual({ answer: "wouldnt_order", feedbackId: r.result.feedbackId });

      expect((await undoFeedback(answerA, A, r.result.feedbackId)).ok).toBe(true);
      expect(await liveSignals(A)).toEqual([]);
      expect(await liveLists(A)).toEqual([{ list: "want_to_eat", dish_id: DISH, version_id: DISH, crave: false }]);
      expect(await state(id)).toBe("pending");
      expect((await loadRecentlyEaten(recentA, A))[0].answer).toBeNull();
      expect(await stamps(A)).toEqual([{ eat_count: 1 }]);
    });

    it("Wouldn't order with zero chips (Done with none): stored, no list row, the stamp stays (AC-04-07, AC-04-08)", async () => {
      const id = await meal(A, DISH, 3);
      const r = await answerFeedback(answerA, A, { mealLogId: id, answer: "wouldnt_order", reasons: [] });
      if (!r.ok) throw new Error("answer refused");
      expect(await feedbackRow(r.result.feedbackId)).toMatchObject({ answer: "wouldnt_order", reasons: [], version_id: DISH });
      const signals = await liveSignals(A);
      expect(signals.map((s) => [s.kind, s.chip])).toEqual([["wouldnt_order", null]]);
      expect(await liveLists(A)).toEqual([]);
      expect(await stamps(A)).toEqual([{ eat_count: 1 }]);
    });

    it("the writer sends version_id: with the #247 fill triggers off, new feedback and signal rows still carry it (AC-12-02)", async () => {
      const id = await meal(A, DISH, 3);
      await db.query("alter table public.feedback disable trigger feedback_fill_version_id");
      await db.query("alter table public.user_signals disable trigger user_signals_fill_version_id");
      try {
        const r = await answerFeedback(answerA, A, { mealLogId: id, answer: "wouldnt_order", reasons: ["too_sweet"] });
        if (!r.ok) throw new Error("answer refused");
        expect((await feedbackRow(r.result.feedbackId)).version_id).toBe(DISH);
        const signals = await liveSignals(A);
        expect(signals.length).toBeGreaterThan(0);
        for (const s of signals) expect(s.version_id).toBe(DISH);
      } finally {
        await db.query("alter table public.feedback enable trigger feedback_fill_version_id");
        await db.query("alter table public.user_signals enable trigger user_signals_fill_version_id");
      }
    });

    it("an answer that fails half way leaves nothing standing: no answer, no signal, the list as it was (PRD rule 4)", async () => {
      await wantToEat(A, DISH);
      const id = await meal(A, DISH, 3);
      await db.query(`
        create function public.fh_test_block_liked() returns trigger language plpgsql as $f$
        begin
          if new.list = 'liked' then raise exception 'fh_test: liked blocked'; end if;
          return new;
        end $f$;
        create trigger fh_test_block_liked before insert or update on public.user_dish_lists
          for each row execute function public.fh_test_block_liked();
      `);
      try {
        await expect(answerFeedback(answerA, A, { mealLogId: id, answer: "crave", reasons: [] })).rejects.toThrow();
      } finally {
        await db.query("drop trigger fh_test_block_liked on public.user_dish_lists; drop function public.fh_test_block_liked()");
      }
      expect(
        (await db.query("select count(*)::int as n from public.feedback where meal_log_id = $1 and undone_at is null", [id]))
          .rows[0].n,
      ).toBe(0);
      expect(await liveSignals(A)).toEqual([]);
      expect(await liveLists(A)).toEqual([{ list: "want_to_eat", dish_id: DISH, version_id: DISH, crave: false }]);
      expect(await state(id)).toBe("pending");
    });

    it("answers once per meal; another user cannot answer it; an undone meal cannot be answered", async () => {
      const id = await meal(A, DISH, 3);
      expect((await answerFeedback(answerB, B, { mealLogId: id, answer: "crave", reasons: [] })).ok).toBe(false);
      expect((await answerFeedback(answerA, A, { mealLogId: id, answer: "would_order", reasons: [] })).ok).toBe(true);
      expect((await answerFeedback(answerA, A, { mealLogId: id, answer: "crave", reasons: [] })).ok).toBe(false);
      expect(await liveLists(B)).toEqual([]);
      const undone = await meal(A, DISH, 4);
      await db.query("update public.meal_logs set undone_at = now() where id = $1", [undone]);
      expect((await answerFeedback(answerA, A, { mealLogId: undone, answer: "would_order", reasons: [] })).ok).toBe(false);
    });

    it("a second Undo finds nothing (a double tap is harmless)", async () => {
      const id = await meal(A, DISH, 3);
      const r = await answerFeedback(answerA, A, { mealLogId: id, answer: "crave", reasons: [] });
      if (!r.ok) throw new Error("answer refused");
      expect((await undoFeedback(answerA, A, r.result.feedbackId)).ok).toBe(true);
      expect(await undoFeedback(answerA, A, r.result.feedbackId)).toEqual({ ok: false, error: "not_found" });
      expect(await undoFeedback(answerB, B, r.result.feedbackId)).toEqual({ ok: false, error: "not_found" });
    });

    it("meals left by the earlier automatic prompt (shown, dismissed, expired) can still be answered", async () => {
      for (const s of ["shown", "dismissed", "expired"]) {
        const id = await meal(A, "FHTEST-FB-NL1", 5, s);
        expect((await answerFeedback(answerA, A, { mealLogId: id, answer: "would_order", reasons: [] })).ok, s).toBe(true);
      }
    });

    // ---------------------------------------------------------------- Round 2 (correctness review finding 1 to 3)
    // Several meals of one dish give a chain of answers on one version. Recently eaten lists every meal of the week
    // and toasts queue, so an older answer's Undo can come after a newer answer (AC-04-09, PRD rule 4, AC-12-08).

    const answered = async (mealLogId: string, answer: "crave" | "would_order" | "wouldnt_order") => {
      const r = await answerFeedback(answerA, A, { mealLogId, answer, reasons: [] });
      if (!r.ok) throw new Error(`answer ${answer} refused`);
      return r.result.feedbackId;
    };

    it("two meals of one dish: Crave then Would order, Undo both → the dish is on no list, as before (AC-04-09, AC-12-08)", async () => {
      const m1 = await meal(A, DISH, 5);
      const m2 = await meal(A, DISH, 3);
      const f1 = await answered(m1, "crave");
      const f2 = await answered(m2, "would_order");
      expect(await liveLists(A)).toEqual([{ list: "liked", dish_id: DISH, version_id: DISH, crave: false }]);

      expect((await undoFeedback(answerA, A, f1)).ok).toBe(true);
      // Meal 2's Would order still stands.
      expect(await liveLists(A)).toEqual([{ list: "liked", dish_id: DISH, version_id: DISH, crave: false }]);
      expect((await undoFeedback(answerA, A, f2)).ok).toBe(true);

      expect(await liveLists(A)).toEqual([]);
      expect(await liveSignals(A)).toEqual([]);
      expect(await state(m1)).toBe("pending");
      expect(await state(m2)).toBe("pending");
    });

    it("two meals on a Want to eat dish: Crave then Would order, Undo both → back on Want to eat (AC-04-09)", async () => {
      await wantToEat(A, DISH);
      const m1 = await meal(A, DISH, 5);
      const m2 = await meal(A, DISH, 3);
      const f1 = await answered(m1, "crave");
      const f2 = await answered(m2, "would_order");
      expect((await undoFeedback(answerA, A, f1)).ok).toBe(true);
      expect((await undoFeedback(answerA, A, f2)).ok).toBe(true);
      expect(await liveLists(A)).toEqual([{ list: "want_to_eat", dish_id: DISH, version_id: DISH, crave: false }]);
    });

    it("three meals: Would order, Crave, Would order; Undo the middle one → no error, Liked without the star, meal 1 can be answered again (AC-04-09)", async () => {
      const m0 = await meal(A, DISH, 7);
      const m1 = await meal(A, DISH, 5);
      const m2 = await meal(A, DISH, 3);
      await answered(m0, "would_order");
      const f1 = await answered(m1, "crave");
      await answered(m2, "would_order");

      expect(await undoFeedback(answerA, A, f1)).toMatchObject({ ok: true });
      // Meal 2's Would order is the latest live answer: Liked, no star.
      expect(await liveLists(A)).toEqual([{ list: "liked", dish_id: DISH, version_id: DISH, crave: false }]);
      expect(await state(m1)).toBe("pending");
      const rows = await loadRecentlyEaten(recentA, A);
      expect(rows.find((r) => r.mealLogId === m1)?.answer).toBeNull();
      // Answering meal 1 again works (no not_found / 404).
      const again = await answerFeedback(answerA, A, { mealLogId: m1, answer: "crave", reasons: [] });
      expect(again.ok).toBe(true);
    });

    it("Undo is safe to retry: a failure part way, then a second Undo finishes; the meal ends unanswered with nothing standing (PRD rule 4)", async () => {
      const failures: { name: string; install: string; remove: string }[] = [
        {
          name: "the list move cannot be reverted",
          install: `
            create function public.fh_test_block_lists() returns trigger language plpgsql as $f$
            begin raise exception 'fh_test: list write blocked'; end $f$;
            create trigger fh_test_block_lists before insert or update on public.user_dish_lists
              for each row execute function public.fh_test_block_lists();`,
          remove: "drop trigger fh_test_block_lists on public.user_dish_lists; drop function public.fh_test_block_lists()",
        },
        {
          name: "the meal cannot go back to pending",
          install: `
            create function public.fh_test_block_release() returns trigger language plpgsql as $f$
            begin
              if new.feedback_state = 'pending' and old.feedback_state = 'answered' then
                raise exception 'fh_test: release blocked';
              end if;
              return new;
            end $f$;
            create trigger fh_test_block_release before update on public.meal_logs
              for each row execute function public.fh_test_block_release();`,
          remove: "drop trigger fh_test_block_release on public.meal_logs; drop function public.fh_test_block_release()",
        },
      ];
      for (const failure of failures) {
        await clear();
        await wantToEat(A, DISH);
        const id = await meal(A, DISH, 3);
        const f = await answered(id, "would_order");

        await db.query(failure.install);
        try {
          await expect(undoFeedback(answerA, A, f), failure.name).rejects.toThrow();
        } finally {
          await db.query(failure.remove);
        }

        expect(await undoFeedback(answerA, A, f), failure.name).toMatchObject({ ok: true });
        expect(await state(id), failure.name).toBe("pending");
        expect(await liveSignals(A), failure.name).toEqual([]);
        expect(await liveLists(A), failure.name).toEqual([
          { list: "want_to_eat", dish_id: DISH, version_id: DISH, crave: false },
        ]);
        expect(
          (await db.query("select count(*)::int as n from public.feedback where meal_log_id = $1 and undone_at is null", [id]))
            .rows[0].n,
          failure.name,
        ).toBe(0);
        expect((await answerFeedback(answerA, A, { mealLogId: id, answer: "crave", reasons: [] })).ok, failure.name).toBe(true);
      }
    });

    it("listSignals never hands the shared-scale kinds to the profile replay or the ledger (review finding 3)", async () => {
      const m1 = await meal(A, DISH, 5);
      const m2 = await meal(A, "FHTEST-FB-NL1", 3);
      await answered(m1, "crave");
      const r = await answerFeedback(answerA, A, { mealLogId: m2, answer: "wouldnt_order", reasons: ["too_spicy", "dont_show"] });
      if (!r.ok) throw new Error("answer refused");
      await db.query(
        "insert into public.user_signals (user_id, kind, dish_id, source) values ($1, 'positive', 'FHTEST-FB-OLD', 'swipe')",
        [A],
      );
      // The shared-scale rows are in the table ...
      expect((await liveSignals(A)).map((s) => s.kind)).toEqual(expect.arrayContaining(["crave", "wouldnt_order"]));
      // ... and the default reader (profile replay, ledger) returns only the old kinds.
      const NEW_KINDS = ["crave", "would_order", "wouldnt_order"];
      for (const options of [{}, { includeUndone: true }]) {
        const kinds = (await listSignals(clientA, A, options)).map((s) => s.kind as string);
        expect(kinds, JSON.stringify(options)).toEqual(["positive"]);
        expect(kinds.filter((k) => NEW_KINDS.includes(k))).toEqual([]);
      }
    });

    it("old answers keep reading as mapped: loved shows Crave, not_for_me shows Wouldn't order; old rows unchanged (AC-11-48)", async () => {
      const loved = await meal(A, DISH, 3, "answered");
      const notForMe = await meal(A, "FHTEST-FB-NL1", 4, "answered");
      await db.query("alter table public.feedback disable trigger feedback_fill_version_id");
      try {
        await db.query(
          `insert into public.feedback (user_id, meal_log_id, rating, reasons) values
             ($1, $2, 'loved', '{}'), ($1, $3, 'not_for_me', '{too_heavy}')`,
          [A, loved, notForMe],
        );
      } finally {
        await db.query("alter table public.feedback enable trigger feedback_fill_version_id");
      }
      const before = (
        await db.query("select * from public.feedback where user_id = $1 order by meal_log_id", [A])
      ).rows;

      const rows = await loadRecentlyEaten(recentA, A);
      const byMeal = new Map(rows.map((r) => [r.mealLogId, r.answer]));
      expect(byMeal.get(loved)).toMatchObject({ answer: "crave" });
      expect(byMeal.get(notForMe)).toMatchObject({ answer: "wouldnt_order" });

      // Reading fills in nothing and writes no list row or signal for an old row (AC-11-48).
      expect((await db.query("select * from public.feedback where user_id = $1 order by meal_log_id", [A])).rows).toEqual(before);
      expect(before.every((f) => f.answer === null && f.version_id === null)).toBe(true);
      expect(await liveLists(A)).toEqual([]);
      expect(await liveSignals(A)).toEqual([]);
    });

    /**
     * Issue #311, AC-11-58: each "How was it?" writer that sets `removed_at` writes `removal_reason` in the same update
     * (`move` when a new answer moves the dish, `undo` when an answer's Undo takes off the row that answer wrote), and a
     * put-back clears both columns. The Remove cases (`remove`, and "an explicit Remove wins") need the ledger and live
     * in tests/db/my-taste-lists.test.ts.
     */
    describe("removal_reason writers (AC-11-58, #311)", () => {
      /** Every list row of the user's dish, oldest first: list, crave, live, reason. */
      const listRows = async (userId: string) =>
        (
          await db.query(
            `select list, crave, removed_at is null as live, removal_reason from public.user_dish_lists
              where user_id = $1 and dish_id = $2 order by created_at, removed_at nulls last`,
            [userId, DISH],
          )
        ).rows;

      it("a new answer that moves the dish (moveToList) takes the old row off as move; the new row has no reason", async () => {
        await wantToEat(A, DISH);
        await answered(await meal(A, DISH, 3), "would_order");
        expect(await listRows(A)).toEqual([
          { list: "want_to_eat", crave: false, live: false, removal_reason: "move" },
          { list: "liked", crave: false, live: true, removal_reason: null },
        ]);
      });

      it("a second answer that changes the star (Crave, then Would order) takes the Crave row off as move", async () => {
        await answered(await meal(A, DISH, 5), "crave");
        await answered(await meal(A, DISH, 3), "would_order");
        expect(await listRows(A)).toEqual([
          { list: "liked", crave: true, live: false, removal_reason: "move" },
          { list: "liked", crave: false, live: true, removal_reason: null },
        ]);
      });

      it("the Undo of the answer that wrote the row (syncList, Undo path) takes it off as undo (AC-04-09)", async () => {
        const f = await answered(await meal(A, DISH, 3), "crave");
        expect((await undoFeedback(answerA, A, f)).ok).toBe(true);
        expect(await listRows(A)).toEqual([{ list: "liked", crave: true, live: false, removal_reason: "undo" }]);
      });

      it("Undo of the latest of two answers: its row goes as undo, the earlier answer's row is written again (AC-04-09)", async () => {
        await answered(await meal(A, DISH, 5), "crave");
        const f2 = await answered(await meal(A, DISH, 3), "would_order");
        expect((await undoFeedback(answerA, A, f2)).ok).toBe(true);
        const rows = await listRows(A);
        expect(rows.filter((r) => r.live)).toEqual([{ list: "liked", crave: true, live: true, removal_reason: null }]);
        // The Crave row the second answer moved away stays `move`; the Would order row goes with its Undo as `undo`.
        expect(rows.filter((r) => !r.live).map((r) => [r.crave, r.removal_reason])).toEqual([
          [true, "move"],
          [false, "undo"],
        ]);
      });

      it("the put-back after an Undo clears removed_at and removal_reason in one update (AC-04-09)", async () => {
        await wantToEat(A, DISH);
        const f = await answered(await meal(A, DISH, 3), "would_order");
        expect((await undoFeedback(answerA, A, f)).ok).toBe(true);
        expect(await listRows(A)).toEqual([
          { list: "want_to_eat", crave: false, live: true, removal_reason: null },
          { list: "liked", crave: false, live: false, removal_reason: "undo" },
        ]);
      });

      it("syncList outside an Undo (the repair after a new answer) takes the old feedback row off as move", async () => {
        await answered(await meal(A, DISH, 5), "crave");
        // A newer live answer whose list move is not written yet (as after a failure part way), Don't show again.
        const m2 = await meal(A, DISH, 3);
        await db.query("update public.meal_logs set feedback_state = 'answered' where id = $1", [m2]);
        await db.query(
          `insert into public.feedback (user_id, meal_log_id, version_id, answer, reasons)
           values ($1, $2, $3, 'wouldnt_order', array['dont_show'])`,
          [A, m2, DISH],
        );
        await answerA.feedback.syncList(A, { dishId: DISH, versionId: DISH });
        expect(await listRows(A)).toEqual([
          { list: "liked", crave: true, live: false, removal_reason: "move" },
          { list: "not_for_me", crave: false, live: true, removal_reason: null },
        ]);
      });

      it("the put-back never picks a remove row, even one removed at an answer's time", async () => {
        await wantToEat(A, DISH);
        const f = await answered(await meal(A, DISH, 3), "would_order");
        // The Want to eat row went with the answer's move; mark it as an explicit Remove at that same instant (the
        // put-back matches rows by time, so only the reason tells them apart).
        await db.query(
          `update public.user_dish_lists set removal_reason = 'remove'
            where user_id = $1 and dish_id = $2 and list = 'want_to_eat'`,
          [A, DISH],
        );
        expect((await undoFeedback(answerA, A, f)).ok).toBe(true);
        expect(await liveLists(A)).toEqual([]);
        expect(
          (await listRows(A)).find((r) => r.list === "want_to_eat"),
          "an explicit Remove is never put back by an answer's Undo",
        ).toEqual({ list: "want_to_eat", crave: false, live: false, removal_reason: "remove" });
      });

      it("an answer that fails half way: the moved row is put back with both columns cleared (PRD rule 4)", async () => {
        await wantToEat(A, DISH);
        const id = await meal(A, DISH, 3);
        await db.query(`
          create function public.fh_test_block_liked() returns trigger language plpgsql as $f$
          begin
            if new.list = 'liked' then raise exception 'fh_test: liked blocked'; end if;
            return new;
          end $f$;
          create trigger fh_test_block_liked before insert or update on public.user_dish_lists
            for each row execute function public.fh_test_block_liked();
        `);
        try {
          await expect(answerFeedback(answerA, A, { mealLogId: id, answer: "crave", reasons: [] })).rejects.toThrow();
        } finally {
          await db.query("drop trigger fh_test_block_liked on public.user_dish_lists; drop function public.fh_test_block_liked()");
        }
        expect(await listRows(A)).toEqual([{ list: "want_to_eat", crave: false, live: true, removal_reason: null }]);
      });

      it("null rate 0: after every writer above, no removed row lacks a reason (spec rule 4)", async () => {
        await wantToEat(A, DISH);
        const f1 = await answered(await meal(A, DISH, 5), "crave");
        await answered(await meal(A, DISH, 3), "would_order");
        expect((await undoFeedback(answerA, A, f1)).ok).toBe(true);
        const { rows } = await db.query(
          `select count(*)::int as removed, count(removal_reason)::int as with_reason
             from public.user_dish_lists where user_id = $1 and removed_at is not null`,
          [A],
        );
        expect(rows[0].removed).toBeGreaterThan(0);
        expect(rows[0].with_reason).toBe(rows[0].removed);
      });
    });
  });
});
