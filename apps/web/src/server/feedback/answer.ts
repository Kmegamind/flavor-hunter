import "server-only";

import type { ProfileSignal } from "../../engine/profile/types";
import type { SignalInput } from "../signals/signals";
import { json, readBody, unavailable, UUID } from "./http";

/**
 * Answers to "How was it?" (issue #86; docs/features/04-feedback.md AC-04-05 to AC-04-09, AC-04-14; 06-passport.md
 * AC-06-06).
 *
 *   POST /api/feedback/answer  `{ mealLogId, rating, reasons }`  store one answer
 *   POST /api/feedback/undo    `{ feedbackId }`                  the toast's Undo
 *
 * The sheet opens from a Recently eaten row on My Taste (./recent.ts; the app never asks on its own). An answer is
 * accepted for a meal log of the user's that is not undone and has no live answer; its `feedback_state` moves to
 * `answered` (meal logs from the earlier automatic prompt, in `shown`, `dismissed` or `expired`, can be answered
 * too). It writes one `feedback` row (rating and reasons, the ordinal outcome for model evaluation) and its
 * taste signals through the shared signals module (src/server/signals/signals.ts), source `feedback` (04 "Engine"):
 *
 *   loved       → positive            (the Loved list)
 *   fine        → neutral             (an informative observation: not missing, not negative)
 *   not_for_me  → negative            (the Not for me list), plus one scoped signal per reason chip:
 *     too_spicy → too_much(chili_heat)   too_mild → too_little(chili_heat)   too_heavy → too_much(richness)
 *     too_sour  → too_much(sour_citrus) and too_much(sour_ferment)          not_my_thing → nothing more
 *
 * The feedback row keeps the ids of the signals it wrote, so Undo reverts exactly those: the answer, its reasons and
 * any list move, and the meal log goes back to `pending`, so its Recently eaten row shows "How was it?" again
 * (AC-04-09). Meal logs and stamps are never touched: the Passport records what was eaten, not what was liked
 * (AC-04-08, AC-06-06).
 *
 * Lists are read from standing signals (there is no ledger table; src/server/swipe/swipe.ts): see `listsOf`. "Loved
 * it" takes the dish off Want to try because a standing Loved signal outranks a Want to try one when lists are read,
 * so Undo needs no second write to put it back.
 *
 * Events (through logEvent; a lost event never fails the answer): `feedback_submitted`, `feedback_undone`.
 */

export const FEEDBACK_RATINGS = ["loved", "fine", "not_for_me"] as const;
export type FeedbackRating = (typeof FEEDBACK_RATINGS)[number];

/** The "What didn't work?" chips, in screen order (AC-04-07); the `feedback.reasons` check uses the same values. */
export const FEEDBACK_REASONS = ["too_spicy", "too_mild", "too_heavy", "too_sour", "not_my_thing"] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

type ScopedSignal = Pick<SignalInput, "kind" | "dimension">;

const RATING_SIGNAL: Readonly<Record<FeedbackRating, ScopedSignal>> = {
  loved: { kind: "positive" },
  fine: { kind: "neutral" },
  not_for_me: { kind: "negative" },
};

const REASON_SIGNALS: Readonly<Record<FeedbackReason, readonly ScopedSignal[]>> = {
  too_spicy: [{ kind: "too_much", dimension: "chili_heat" }],
  too_mild: [{ kind: "too_little", dimension: "chili_heat" }],
  too_heavy: [{ kind: "too_much", dimension: "richness" }],
  too_sour: [
    { kind: "too_much", dimension: "sour_citrus" },
    { kind: "too_much", dimension: "sour_ferment" },
  ],
  not_my_thing: [],
};

/** The reasons in screen order, without repeats. */
function canonicalReasons(reasons: readonly FeedbackReason[]): FeedbackReason[] {
  return FEEDBACK_REASONS.filter((r) => reasons.includes(r));
}

/** Pure: the signals one answer writes. Reasons count only with Not for me. */
export function signalsForAnswer(
  dishId: string,
  rating: FeedbackRating,
  reasons: readonly FeedbackReason[],
): SignalInput[] {
  const scoped = rating === "not_for_me" ? canonicalReasons(reasons).flatMap((r) => REASON_SIGNALS[r]) : [];
  return [RATING_SIGNAL[rating], ...scoped].map((s) => ({
    kind: s.kind,
    dishId,
    ...(s.dimension ? { dimension: s.dimension } : {}),
    source: "feedback" as const,
  }));
}

/**
 * Pure: the three lists (05 "Your lists") from the user's signals. Standing signals only. Not for me = a standing
 * negative; Loved = a standing positive from feedback (and not Not for me); Want to try = a standing positive from
 * Swipe or Save (and on neither other list). Each list in the order the dishes first appear.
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

export interface FeedbackAnswerStore {
  /** Moves an unanswered meal log (not undone) to `answered`; its dish id, or null when there is none to answer. */
  claim(userId: string, mealLogId: string): Promise<{ dishId: string } | null>;
  /** Moves the meal log from `answered` back to `pending` (Undo, or an answer that failed half way). */
  release(userId: string, mealLogId: string): Promise<void>;
  insert(
    userId: string,
    row: { mealLogId: string; rating: FeedbackRating; reasons: readonly FeedbackReason[]; signalIds: readonly string[] },
  ): Promise<{ id: string }>;
  /** Sets undone_at on a live answer; its meal log and signal ids, or null when there is none with that id. */
  undo(userId: string, feedbackId: string): Promise<{ mealLogId: string; signalIds: string[] } | null>;
}

export interface FeedbackAnswerDeps {
  /** The verified signed-in user's id, or null. */
  userId(): Promise<string | null>;
  feedback: FeedbackAnswerStore;
  /** The shared signals module (recordSignals / undoSignal). */
  signals: {
    record(userId: string, inputs: readonly SignalInput[]): Promise<ProfileSignal[]>;
    undo(userId: string, signalId: string): Promise<ProfileSignal | null>;
  };
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

export interface FeedbackAnswer {
  readonly mealLogId: string;
  readonly rating: FeedbackRating;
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

/** Store one answer and its signals. */
export async function answerFeedback(
  deps: FeedbackAnswerDeps,
  userId: string,
  input: FeedbackAnswer,
): Promise<Outcome<{ feedbackId: string; mealLogId: string; rating: FeedbackRating; reasons: FeedbackReason[] }, "not_found">> {
  const reasons = input.rating === "not_for_me" ? canonicalReasons(input.reasons) : [];
  const meal = await deps.feedback.claim(userId, input.mealLogId);
  if (!meal) return { ok: false, error: "not_found" };

  let signals: ProfileSignal[] = [];
  try {
    signals = await deps.signals.record(userId, signalsForAnswer(meal.dishId, input.rating, reasons));
    const row = await deps.feedback.insert(userId, {
      mealLogId: input.mealLogId,
      rating: input.rating,
      reasons,
      signalIds: signals.map((s) => s.id),
    });
    await emit(deps, userId, "feedback_submitted", {
      meal_log_id: input.mealLogId,
      rating: input.rating,
      reasons,
      n_reasons: reasons.length,
    });
    return { ok: true, result: { feedbackId: row.id, mealLogId: input.mealLogId, rating: input.rating, reasons } };
  } catch (err) {
    // Put things back as they were, so a retry starts clean; then report the failure.
    for (const s of signals) await deps.signals.undo(userId, s.id).catch(() => null);
    await deps.feedback.release(userId, input.mealLogId).catch(() => undefined);
    throw err;
  }
}

/** Undo one answer (AC-04-09). */
export async function undoFeedback(
  deps: FeedbackAnswerDeps,
  userId: string,
  feedbackId: string,
): Promise<Outcome<{ feedbackId: string; mealLogId: string }, "not_found">> {
  const undone = await deps.feedback.undo(userId, feedbackId);
  if (!undone) return { ok: false, error: "not_found" };
  for (const id of undone.signalIds) await deps.signals.undo(userId, id);
  await deps.feedback.release(userId, undone.mealLogId);
  await emit(deps, userId, "feedback_undone", { meal_log_id: undone.mealLogId });
  return { ok: true, result: { feedbackId, mealLogId: undone.mealLogId } };
}

// ------------------------------------------------------------------ route handlers

const RATING_SET: ReadonlySet<string> = new Set(FEEDBACK_RATINGS);
const REASON_SET: ReadonlySet<string> = new Set(FEEDBACK_REASONS);

/** The answer in a request body, or null when it is not one. */
export function parseFeedbackAnswer(body: Record<string, unknown> | null): FeedbackAnswer | null {
  if (!body) return null;
  const { mealLogId, rating, reasons = [] } = body;
  if (typeof mealLogId !== "string" || !UUID.test(mealLogId)) return null;
  if (typeof rating !== "string" || !RATING_SET.has(rating)) return null;
  if (!Array.isArray(reasons) || reasons.length > FEEDBACK_REASONS.length) return null;
  if (!reasons.every((r) => typeof r === "string" && REASON_SET.has(r))) return null;
  if (rating !== "not_for_me" && reasons.length > 0) return null;
  return { mealLogId, rating: rating as FeedbackRating, reasons: reasons as FeedbackReason[] };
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
