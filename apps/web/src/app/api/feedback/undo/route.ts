import { undoFeedbackResponse } from "../../../../server/feedback/answer";
import { requestFeedbackAnswerDeps } from "../../../../server/feedback/supabase-deps";

/** POST /api/feedback/undo with `{ feedbackId }`: the feedback toast's Undo (AC-04-09). */
export async function POST(request: Request) {
  return undoFeedbackResponse(request, await requestFeedbackAnswerDeps());
}
