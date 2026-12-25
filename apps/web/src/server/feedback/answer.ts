import "server-only";

import type { ProfileSignal } from "../../engine/profile/types";
import { json, readBody, unavailable, UUID } from "./http";

/**
 * Answers to "How was it?" on the shared scale (issues #86 and 252; docs/features/04-feedback.md AC-04-01, AC-04-03,
 * AC-04-07 to AC-04-09, AC-04-14, AC-04-16; 06-passport.md AC-06-06; 12 AC-12-02).
 *
 *   POST /api/feedback/answer  `{ mealLogId, answer, reasons }`  store one answer
 *   POST /api/feedback/undo    `{ feedbackId }`                  the toast's Undo
 *
 * The sheet opens from a Recently eaten row on My Taste (./recent.ts; the app never asks on its own). An answer is
 * accepted for a meal log of the user's that is not undone and has no live answer; its `feedback_state` moves to
 * `answered` (meal logs from the earlier automatic prompt, in `shown`, `dismissed` or `expired`, can be answered
 * too). One answer writes, each with the version actually eaten (the meal log's dish id) as `version_id`:
 *
 *   - one `feedback` row: `answer` (crave / would_order / wouldnt_order) and the shared reason chips (only with
 *     Wouldn't order, in screen order); never the retired `rating`;
 *   - its signals, source `feedback`: one of the answer's kind, plus one `wouldnt_order` signal per chip;
 *   - the list move (05 "My dishes", one live list per version, AC-12-08): Crave → Liked with the star, Would order →
 *     Liked (a dish on Want to eat moves), Wouldn't order with Don't show again → Not for me. Wouldn't order without
 *     it changes no list. A move marks the version's live list row removed and adds the new one, both at the feedback
 *     row's `answered_at`, so Undo can find them again (rows are kept, PRD rule 4).
 *
 * Undo reverts exactly that: the answer, its signals and the list move, and the meal log goes back to `pending`, so
 * its Recently eaten row shows "How was it?" again (AC-04-09). An answer that fails half way is reverted the same way
 * before the error is reported. Meal logs and stamps are never touched: the Passport records what was eaten, not what
 * was liked (AC-04-08, AC-06-06).
 *
 * Eligibility and the engine do not read the new kinds and lists yet (that wiring is issue 266).
 *
 * Events (through logEvent; a lost event never fails the answer): `feedback_submitted` (prop `rating` carries the
 * answer, 04 analytics), `feedback_undone`.
 */

/** The answers (AC-04-16). No impression is never one: the user has eaten the dish (AC-04-01). */
export const FEEDBACK_ANSWERS = ["crave", "would_order", "wouldnt_order"] as const;
export type FeedbackAnswerKind = (typeof FEEDBACK_ANSWERS)[number];

/** The shared "What didn't work?" chips, in screen order (AC-04-07); the `feedback.reasons` check uses the same values. */
export const FEEDBACK_REASONS = ["too_spicy", "too_sweet", "has_avoided", "other_version", "dont_show"] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

export type DishList = "liked" | "want_to_eat" | "not_for_me";

/** The reasons in screen order, without repeats. */
function canonicalReasons(reasons: readonly FeedbackReason[]): FeedbackReason[] {
  return FEEDBACK_REASONS.filter((r) => reasons.includes(r));
}

/** The list an answer puts the dish on, or null when it changes no list (AC-04-08, AC-04-16). */
function listMoveFor(
  answer: FeedbackAnswerKind,
  reasons: readonly FeedbackReason[],
): { list: DishList; crave: boolean } | null {
  if (answer === "crave") return { list: "liked", crave: true };
  if (answer === "would_order") return { list: "liked", crave: false };
  return reasons.includes("dont_show") ? { list: "not_for_me", crave: false } : null;
}

/**
 * Pure: the three lists (05 "Your lists") from the user's old-scale signals, as the ledger reads them. Standing
 * signals only. Not for me = a standing negative; Loved = a standing positive from feedback (and not Not for me);
 * Want to try = a standing positive from Swipe or Save (and on neither other list). Each list in the order the dishes
 * first appear.
 */
export function listsOf(signals: readonly ProfileSignal[]): {
  loved: string[];
  wantToTry: string[];
  notForMe: string[];
} {
  const live = signals.filter((s) => s.undoneAt === null);
  const ids = (keep: (s: ProfileSignal) => boolean) => [...new Set(live.filter(keep).map((s) => s.dishId))];
  const notForMe = ids((s) => s.kind === "negative");
  const loved = ids((s) => s.kind === "positive" && s.source === "feedback").filter((d) => !notForMe.includes(d));
  const wantToTry = ids((s) => s.kind === "positive" && s.source !== "feedback").filter(
    (d) => !notForMe.includes(d) && !loved.includes(d),
  );
  return { loved, wantToTry, notForMe };
}

/** One feedback signal to write (public.user_signals, source `feedback`). */
export interface FeedbackSignal {
  readonly kind: FeedbackAnswerKind;
  readonly dishId: string;
  readonly versionId: string;
  readonly chip: FeedbackReason | null;
}

/** Pure: the signals one answer writes: the answer itself, plus one per chip with Wouldn't order. */
export function feedbackSignals(
  dishId: string,
  versionId: string,
  answer: FeedbackAnswerKind,
  reasons: readonly FeedbackReason[],
): FeedbackSignal[] {
  const chips = answer === "wouldnt_order" ? canonicalReasons(reasons) : [];
  return [null, ...chips].map((chip) => ({ kind: answer, dishId, versionId, chip }));
}

export interface FeedbackAnswerStore {
  /** Moves an unanswered meal log (not undone) to `answered`; its dish id, or null when there is none to answer. */
  claim(userId: string, mealLogId: string): Promise<{ dishId: string } | null>;
  /** Moves the meal log from `answered` back to `pending` (Undo, or an answer that failed half way). */
  release(userId: string, mealLogId: string): Promise<void>;
  insert(
    userId: string,
    row: {
      mealLogId: string;
      versionId: string;
      answer: FeedbackAnswerKind;
      reasons: readonly FeedbackReason[];
      signalIds: readonly string[];
    },
  ): Promise<{ id: string; answeredAt: string }>;
  /**
   * Sets undone_at on a live answer; its meal log, version, answer time and signal ids, or null when there is none
   * with that id.
   */
  undo(
    userId: string,
    feedbackId: string,
  ): Promise<{ mealLogId: string; versionId: string | null; answeredAt: string; signalIds: string[] } | null>;
  /** Writes the answer's signals; their ids. */
  recordSignals(userId: string, signals: readonly FeedbackSignal[]): Promise<string[]>;
  /** Sets undone_at on one standing signal (a second call finds nothing and does nothing). */
  undoSignal(userId: string, signalId: string): Promise<void>;
  /**
   * Puts the version on `list`: the version's live list row (if any) is marked removed at `at`, and a new row (source
   * `feedback`) is created at `at`.
   */
  moveToList(
    userId: string,
    move: { dishId: string; versionId: string; list: DishList; crave: boolean; at: string },
  ): Promise<void>;
  /** Reverts a moveToList made at `at`: removes the row it created and puts back the row it removed. */
  revertListMove(userId: string, move: { versionId: string; at: string }): Promise<void>;
}

export interface FeedbackAnswerDeps {
  /** The verified signed-in user's id, or null. */
  userId(): Promise<string | null>;
  feedback: FeedbackAnswerStore;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

export interface FeedbackAnswer {
  readonly mealLogId: string;
  readonly answer: FeedbackAnswerKind;
  readonly reasons: readonly FeedbackReason[];
}

export type Outcome<T, E extends string> = { ok: true; result: T } | { ok: false; error: E };

async function emit(deps: FeedbackAnswerDeps, userId: string, eventName: string, props: Record<string, unknown>) {
  try {
    await deps.logEvent(userId, eventName, props);
  } catch (err) {
    console.error(`${eventName} event failed`, err instanceof Error ? err.name : "unknown");
  }
}

/** Store one answer, its signals and its list move. */
export async function answerFeedback(
  deps: FeedbackAnswerDeps,
  userId: string,
  input: FeedbackAnswer,
): Promise<
  Outcome<
    { feedbackId: string; mealLogId: string; answer: FeedbackAnswerKind; reasons: FeedbackReason[] },
    "not_found"
  >
> {
  const reasons = input.answer === "wouldnt_order" ? canonicalReasons(input.reasons) : [];
  const meal = await deps.feedback.claim(userId, input.mealLogId);
  if (!meal) return { ok: false, error: "not_found" };
  // AC-12-02: the version actually eaten. meal_logs has no version column, so it is the meal's dish id.
  const versionId = meal.dishId;
  const move = listMoveFor(input.answer, reasons);

  let signalIds: string[] = [];
  let feedbackId: string | null = null;
  let movedAt: string | null = null;
  try {
    signalIds = await deps.feedback.recordSignals(userId, feedbackSignals(meal.dishId, versionId, input.answer, reasons));
    const row = await deps.feedback.insert(userId, {
      mealLogId: input.mealLogId,
      versionId,
      answer: input.answer,
      reasons,
      signalIds,
    });
    feedbackId = row.id;
    if (move) {
      movedAt = row.answeredAt;
      await deps.feedback.moveToList(userId, { dishId: meal.dishId, versionId, ...move, at: row.answeredAt });
    }
  } catch (err) {
    // Put things back as they were, so nothing half done stands and a retry starts clean; then report the failure.
    if (movedAt) await deps.feedback.revertListMove(userId, { versionId, at: movedAt }).catch(() => undefined);
    if (feedbackId) await deps.feedback.undo(userId, feedbackId).catch(() => null);
    for (const id of signalIds) await deps.feedback.undoSignal(userId, id).catch(() => undefined);
    await deps.feedback.release(userId, input.mealLogId).catch(() => undefined);
    throw err;
  }
  await emit(deps, userId, "feedback_submitted", {
    meal_log_id: input.mealLogId,
    rating: input.answer,
    reasons,
    n_reasons: reasons.length,
  });
  return { ok: true, result: { feedbackId, mealLogId: input.mealLogId, answer: input.answer, reasons } };
}

/** Undo one answer (AC-04-09): the answer, its signals and any list move. */
export async function undoFeedback(
  deps: FeedbackAnswerDeps,
  userId: string,
  feedbackId: string,
): Promise<Outcome<{ feedbackId: string; mealLogId: string }, "not_found">> {
  const undone = await deps.feedback.undo(userId, feedbackId);
  if (!undone) return { ok: false, error: "not_found" };
  for (const id of undone.signalIds) await deps.feedback.undoSignal(userId, id);
  if (undone.versionId) await deps.feedback.revertListMove(userId, { versionId: undone.versionId, at: undone.answeredAt });
  await deps.feedback.release(userId, undone.mealLogId);
  await emit(deps, userId, "feedback_undone", { meal_log_id: undone.mealLogId });
  return { ok: true, result: { feedbackId, mealLogId: undone.mealLogId } };
}

// ------------------------------------------------------------------ route handlers

const ANSWER_SET: ReadonlySet<string> = new Set(FEEDBACK_ANSWERS);
const REASON_SET: ReadonlySet<string> = new Set(FEEDBACK_REASONS);

/** The answer in a request body, or null when it is not one (the retired `rating` key and values are refused). */
export function parseFeedbackAnswer(body: Record<string, unknown> | null): FeedbackAnswer | null {
  if (!body) return null;
  const { mealLogId, answer, reasons = [] } = body;
  if (typeof mealLogId !== "string" || !UUID.test(mealLogId)) return null;
  if (typeof answer !== "string" || !ANSWER_SET.has(answer)) return null;
  if (!Array.isArray(reasons) || reasons.length > FEEDBACK_REASONS.length) return null;
  if (!reasons.every((r) => typeof r === "string" && REASON_SET.has(r))) return null;
  if (answer !== "wouldnt_order" && reasons.length > 0) return null;
  return { mealLogId, answer: answer as FeedbackAnswerKind, reasons: reasons as FeedbackReason[] };
}

/** POST /api/feedback/answer. */
export async function answerFeedbackResponse(request: Request, deps: FeedbackAnswerDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const answer = parseFeedbackAnswer(await readBody(request));
  if (!answer) return json({ error: "bad_request" }, 400);
  try {
    const outcome = await answerFeedback(deps, userId, answer);
    return outcome.ok ? json({ result: outcome.result }) : json({ error: outcome.error }, 404);
  } catch (err) {
    return unavailable(err);
  }
}

/** POST /api/feedback/undo with `{ feedbackId }`. */
export async function undoFeedbackResponse(request: Request, deps: FeedbackAnswerDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const feedbackId = (await readBody(request))?.feedbackId;
  if (typeof feedbackId !== "string" || !UUID.test(feedbackId)) return json({ error: "bad_request" }, 400);
  try {
    const outcome = await undoFeedback(deps, userId, feedbackId);
    return outcome.ok ? json({ result: outcome.result }) : json({ error: outcome.error }, 404);
  } catch (err) {
    return unavailable(err);
  }
}
