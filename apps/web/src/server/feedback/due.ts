import "server-only";

/**
 * The "How was it?" prompt: which meal to ask about, and when (issue #85; docs/features/04-feedback.md AC-04-01 to
 * AC-04-04).
 *
 *   POST /api/feedback/due      the app was opened: the prompt to show now, or null
 *   POST /api/feedback/dismiss  `{ mealLogId }`  the sheet was swiped down or closed without an answer
 *
 * A meal log (one Eat this, not undone) is due 1 hour after its meal time and is asked about at most once: the
 * moment the prompt is handed out its `feedback_state` goes from `pending` to `shown`, so closing the app, swiping the
 * sheet away or answering all leave it out of every later open (AC-04-03). Only the oldest due meal is asked per open
 * (AC-04-02). A pending meal 7 days old or older is dropped silently, recorded as `expired` (AC-04-04). No push
 * notifications (Q17).
 *
 * The dish name comes only from getEligibleDishes for the user (surface `eat_this`, the surface the meal was logged
 * through): a meal whose dish the user's rules now exclude, or that left the catalog, is not asked about and stays
 * pending until it expires.
 *
 * Events (through logEvent; a lost event never fails the prompt): `feedback_prompt_shown`, `feedback_dismissed`,
 * `feedback_expired`. Dependencies are passed in, so this is tested with a fake clock (due.test.ts).
 */

/** A meal is due this long after its meal time (AC-04-01). */
export const DUE_AFTER_MS = 60 * 60 * 1000;
/** A prompt this old or older is dropped (AC-04-04). */
export const EXPIRE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** `meal_logs.feedback_state` (migration 20261218160000_user_activity_tables.sql). */
export type FeedbackState = "pending" | "shown" | "answered" | "dismissed" | "expired";

/** A meal log still waiting for its prompt. */
export interface PendingMeal {
  readonly id: string;
  readonly dishId: string;
  /** The meal time (ISO 8601). */
  readonly eatenAt: string;
}

/** What the sheet shows. */
export interface FeedbackPrompt {
  readonly mealLogId: string;
  readonly dishId: string;
  readonly dishName: string;
}

export interface FeedbackPromptStore {
  /** The user's meal logs in state `pending` that are not undone, oldest meal first. */
  pending(userId: string): Promise<PendingMeal[]>;
  /** Moves these meal logs from `from` to `to`; returns the ids that were in `from` and changed. */
  setState(userId: string, mealLogIds: readonly string[], from: FeedbackState, to: FeedbackState): Promise<string[]>;
}

export interface FeedbackDueDeps {
  /** The verified signed-in user's id, or null. */
  userId(): Promise<string | null>;
  now(): Date;
  prompts: FeedbackPromptStore;
  /** Names of those dishes that are eligible for the user now (getEligibleDishes); the others are left out. */
  eligibleDishNames(userId: string, dishIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

const ageMs = (meal: PendingMeal, now: Date) => now.getTime() - new Date(meal.eatenAt).getTime();

/** Pure: which pending meals expire now and which are due, both oldest first. */
export function planPrompts(
  pending: readonly PendingMeal[],
  now: Date,
): { expired: PendingMeal[]; due: PendingMeal[] } {
  const sorted = [...pending].sort((a, b) => a.eatenAt.localeCompare(b.eatenAt) || a.id.localeCompare(b.id));
  return {
    expired: sorted.filter((m) => ageMs(m, now) >= EXPIRE_AFTER_MS),
    due: sorted.filter((m) => ageMs(m, now) >= DUE_AFTER_MS && ageMs(m, now) < EXPIRE_AFTER_MS),
  };
}

async function emit(deps: FeedbackDueDeps, userId: string, eventName: string, props: Record<string, unknown>) {
  try {
    await deps.logEvent(userId, eventName, props);
  } catch (err) {
    console.error(`${eventName} event failed`, err instanceof Error ? err.name : "unknown");
  }
}

/**
 * The prompt for this app open, or null. Expires stale prompts first, then hands out the oldest due meal whose dish
 * is eligible and marks it shown (so it is never asked again).
 */
export async function nextFeedbackPrompt(deps: FeedbackDueDeps, userId: string): Promise<FeedbackPrompt | null> {
  const now = deps.now();
  const plan = planPrompts(await deps.prompts.pending(userId), now);

  if (plan.expired.length > 0) {
    const expired = await deps.prompts.setState(
      userId,
      plan.expired.map((m) => m.id),
      "pending",
      "expired",
    );
    for (const mealLogId of expired) await emit(deps, userId, "feedback_expired", { meal_log_id: mealLogId });
  }
  if (plan.due.length === 0) return null;

  const names = await deps.eligibleDishNames(userId, [...new Set(plan.due.map((m) => m.dishId))]);
  const meal = plan.due.find((m) => names.has(m.dishId));
  if (!meal) return null;

  // Marked shown before it leaves the server: a second tab racing this one gets nothing.
  const [shown] = await deps.prompts.setState(userId, [meal.id], "pending", "shown");
  if (shown !== meal.id) return null;
  await emit(deps, userId, "feedback_prompt_shown", {
    meal_log_id: meal.id,
    dish_id: meal.dishId,
    hours_since_eat: Math.floor(ageMs(meal, now) / DUE_AFTER_MS),
  });
  return { mealLogId: meal.id, dishId: meal.dishId, dishName: names.get(meal.dishId)! };
}

/** The sheet was dismissed without an answer (AC-04-03). False when it was not on screen (already answered, etc.). */
export async function dismissFeedbackPrompt(deps: FeedbackDueDeps, userId: string, mealLogId: string): Promise<boolean> {
  const [dismissed] = await deps.prompts.setState(userId, [mealLogId], "shown", "dismissed");
  if (dismissed !== mealLogId) return false;
  await emit(deps, userId, "feedback_dismissed", { meal_log_id: mealLogId });
  return true;
}

// ------------------------------------------------------------------ route handlers

export const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function unavailable(err: unknown): Response {
  // Server log only; the client never sees internals.
  console.error("feedback request failed", err instanceof Error ? err.message : err);
  return json({ error: "feedback_unavailable" }, 503);
}

/** POST /api/feedback/due. */
export async function nextFeedbackPromptResponse(deps: FeedbackDueDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  try {
    return json({ prompt: await nextFeedbackPrompt(deps, userId) });
  } catch (err) {
    return unavailable(err);
  }
}

/** POST /api/feedback/dismiss with `{ mealLogId }`. */
export async function dismissFeedbackResponse(request: Request, deps: FeedbackDueDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const mealLogId = (await readBody(request))?.mealLogId;
  if (typeof mealLogId !== "string" || !UUID.test(mealLogId)) return json({ error: "bad_request" }, 400);
  try {
    return (await dismissFeedbackPrompt(deps, userId, mealLogId))
      ? json({ mealLogId })
      : json({ error: "not_found" }, 404);
  } catch (err) {
    return unavailable(err);
  }
}
