import type { FeedbackRating, FeedbackReason } from "../../server/feedback/answer";
import type { FeedbackPrompt } from "../../server/feedback/due";

/**
 * The "How was it?" prompt from the browser (issues #85, #86): POST /api/feedback/due, /dismiss, /answer and /undo
 * (src/server/feedback/). Each call throws on a network failure or a non-2xx answer.
 */
export type { FeedbackPrompt, FeedbackRating, FeedbackReason };

export interface FeedbackApi {
  /** The prompt to show for this app open, or null. */
  due(): Promise<FeedbackPrompt | null>;
  dismiss(mealLogId: string): Promise<void>;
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
  async due() {
    return (await post<{ prompt: FeedbackPrompt | null }>("/api/feedback/due")).prompt;
  },
  async dismiss(mealLogId) {
    await post("/api/feedback/dismiss", { mealLogId });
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
