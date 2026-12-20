import { answerFeedbackResponse } from "../../../../server/feedback/answer";
import { requestFeedbackAnswerDeps } from "../../../../server/feedback/supabase-deps";

/**
 * POST /api/feedback/answer with `{ mealLogId, rating, reasons }`: Loved it, It was fine or Not for me with its
 * reasons (AC-04-05 to AC-04-08). See src/server/feedback/answer.ts.
 */
export async function POST(request: Request) {
  return answerFeedbackResponse(request, await requestFeedbackAnswerDeps());
}
