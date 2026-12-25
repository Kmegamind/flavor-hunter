import "server-only";

import type { FeedbackAnswerKind } from "./answer";
import { json, readBody, UUID } from "./http";

/**
 * Recently eaten (issue #85 as rewritten on 2026-12-19, owner decision; docs/features/04-feedback.md AC-04-01 to
 * AC-04-04): the meals the user logged with Eat this in the last 7 days, not undone, newest first, at most 10. My
 * Taste shows them in the Passport section, each with a "How was it?" button or the answer already given. The app
 * never asks on its own: no sheet on app open, no badge, no reminder.
 *
 * Rows are history, like Passport stamps (src/server/passport/eat-this.ts): they are not re-filtered by the user's
 * current rules. The dish name comes from the catalog; a meal whose dish left the catalog cannot be named and is left
 * out.
 *
 *   POST /api/feedback/opened  `{ mealLogId }`  the sheet was opened from a row: logs `feedback_opened`
 */

export const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const RECENT_LIMIT = 10;

/** One meal log as the store reads it. */
export interface StoredMeal {
  readonly id: string;
  readonly dishId: string;
  /** The meal time (ISO 8601). */
  readonly eatenAt: string;
  readonly undone: boolean;
}

/** The live answer of one meal. */
export interface RecentAnswer {
  readonly answer: FeedbackAnswerKind | null;
  readonly feedbackId: string;
}

/** One row of Recently eaten. */
export interface RecentMeal {
  readonly mealLogId: string;
  readonly dishId: string;
  readonly dishName: string;
  readonly eatenAt: string;
  /**
   * The live answer on the shared scale, or null when the meal has none (the row then shows "How was it?"). Old rows
   * are read as mapped on the server (AC-11-48); an old "It was fine" has no answer on the shared scale, so its
   * `answer` is null and the row shows neither a label nor the button.
   */
  readonly answer: RecentAnswer | null;
}

export interface RecentlyEatenStore {
  /** The user's meal logs eaten at or after `sinceIso` (the store may also return older or undone ones). */
  meals(userId: string, sinceIso: string): Promise<StoredMeal[]>;
  /** The live answers of these meal logs, by meal log id. */
  answers(
    userId: string,
    mealLogIds: readonly string[],
  ): Promise<ReadonlyMap<string, RecentAnswer>>;
  /** Catalog names of these dishes; ids no longer in the catalog are left out. */
  dishNames(dishIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export interface RecentlyEatenDeps {
  /** The verified signed-in user's id, or null. */
  userId(): Promise<string | null>;
  now(): Date;
  store: RecentlyEatenStore;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

/** Pure: the meals to list, newest first: last 7 days, not undone, at most 10. */
export function selectRecent(meals: readonly StoredMeal[], now: Date): StoredMeal[] {
  const since = now.getTime() - RECENT_WINDOW_MS;
  return meals
    .filter((m) => !m.undone && new Date(m.eatenAt).getTime() >= since)
    .sort((a, b) => b.eatenAt.localeCompare(a.eatenAt) || b.id.localeCompare(a.id))
    .slice(0, RECENT_LIMIT);
}

/** Recently eaten for My Taste. Throws when a read fails (the section then shows nothing). */
export async function loadRecentlyEaten(deps: RecentlyEatenDeps, userId: string): Promise<RecentMeal[]> {
  const now = deps.now();
  const meals = selectRecent(await deps.store.meals(userId, new Date(now.getTime() - RECENT_WINDOW_MS).toISOString()), now);
  if (meals.length === 0) return [];
  const [names, answers] = await Promise.all([
    deps.store.dishNames([...new Set(meals.map((m) => m.dishId))]),
    deps.store.answers(
      userId,
      meals.map((m) => m.id),
    ),
  ]);
  return meals.flatMap((m) => {
    const dishName = names.get(m.dishId);
    if (!dishName) return [];
    return [{ mealLogId: m.id, dishId: m.dishId, dishName, eatenAt: m.eatenAt, answer: answers.get(m.id) ?? null }];
  });
}

/** The feedback sheet was opened from a Recently eaten row. */
export async function feedbackOpened(deps: RecentlyEatenDeps, userId: string, mealLogId: string): Promise<void> {
  await deps.logEvent(userId, "feedback_opened", { meal_log_id: mealLogId, source: "recently_eaten" });
}

/** POST /api/feedback/opened with `{ mealLogId }`. A lost event is logged on the server and never fails the call. */
export async function feedbackOpenedResponse(request: Request, deps: RecentlyEatenDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const mealLogId = (await readBody(request))?.mealLogId;
  if (typeof mealLogId !== "string" || !UUID.test(mealLogId)) return json({ error: "bad_request" }, 400);
  try {
    await feedbackOpened(deps, userId, mealLogId);
  } catch (err) {
    console.error("feedback_opened event failed", err instanceof Error ? err.name : "unknown");
  }
  return json({ mealLogId });
}
