import type { FeedbackAnswerKind, FeedbackReason } from "../../server/feedback/answer";
import type { RecentMeal } from "../../server/feedback/recent";

/**
 * Feedback from the browser (issues #85, #86 and 252): POST /api/feedback/opened, /answer and /undo (src/server/feedback/).
 * Each call throws on a network failure or a non-2xx answer.
 */
export type { FeedbackAnswerKind, FeedbackReason };
/** One Recently eaten row as My Taste passes it to the browser. */
export type RecentMealView = RecentMeal;

export interface FeedbackApi {
  /** The sheet was opened from Recently eaten (`feedback_opened`); a lost event is ignored. */
  opened(mealLogId: string): Promise<void>;
  /**
   * Stores an answer on the shared scale (AC-04-16); returns the id Undo needs. `versionId` is the version chosen in
   * the re-ask after "Not the version I know" (AC-04-17); without it the answer is on the meal's own version.
   */
  answer(
    mealLogId: string,
    answer: FeedbackAnswerKind,
    reasons: readonly FeedbackReason[],
    versionId?: string,
  ): Promise<{ feedbackId: string }>;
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

/**
 * Undo requests from this browser run one after another (issue 252, R2-1): two Undos of meals of one dish that run at once
 * can leave the dish on Liked. A failed Undo still rejects to its caller but does not block the next one.
 */
let undoChain: Promise<unknown> = Promise.resolve();

export const feedbackApi: FeedbackApi = {
  async opened(mealLogId) {
    await post("/api/feedback/opened", { mealLogId });
  },
  async answer(mealLogId, answer, reasons, versionId) {
    const { result } = await post<{ result: { feedbackId: string } }>("/api/feedback/answer", {
      mealLogId,
      answer,
      reasons,
      ...(versionId === undefined ? {} : { versionId }),
    });
    return { feedbackId: result.feedbackId };
  },
  undo(feedbackId) {
    const run = undoChain.then(async () => {
      await post("/api/feedback/undo", { feedbackId });
    });
    undoChain = run.catch(() => undefined);
    return run;
  },
};
