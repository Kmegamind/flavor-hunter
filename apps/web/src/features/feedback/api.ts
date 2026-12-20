import type { FeedbackRating, FeedbackReason } from "../../server/feedback/answer";
import type { RecentMeal } from "../../server/feedback/recent";

/**
 * Feedback from the browser (issues #85, #86): POST /api/feedback/opened, /answer and /undo (src/server/feedback/).
 * Each call throws on a network failure or a non-2xx answer.
 */
export type { FeedbackRating, FeedbackReason };
/** One Recently eaten row as My Taste passes it to the browser. */
export type RecentMealView = RecentMeal;

export interface FeedbackApi {
  /** The sheet was opened from Recently eaten (`feedback_opened`); a lost event is ignored. */
  opened(mealLogId: string): Promise<void>;
  /** Stores an answer; returns the id Undo needs. */
  answer(mealLogId: string, rating: FeedbackRating, reasons: readonly FeedbackReason[]): Promise<{ feedbackId: string }>;
  undo(feedbackId: string): Promise<void>;
}

async function post<T>(url: string, body: unknown = {}): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return (await response.json()) as T;
}

export const feedbackApi: FeedbackApi = {
  async opened(mealLogId) {
    await post("/api/feedback/opened", { mealLogId });
  },
  async answer(mealLogId, rating, reasons) {
    const { result } = await post<{ result: { feedbackId: string } }>("/api/feedback/answer", {
      mealLogId,
      rating,
      reasons,
    });
    return { feedbackId: result.feedbackId };
  },
  async undo(feedbackId) {
    await post("/api/feedback/undo", { feedbackId });
  },
};
