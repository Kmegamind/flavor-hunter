import { answerFeedbackResponse } from "../../../../server/feedback/answer";
import { requestFeedbackAnswerDeps } from "../../../../server/feedback/supabase-deps";

/**
 * POST /api/feedback/answer with `{ mealLogId, answer, reasons }`: Crave, Would order or Wouldn't order with its
 * reasons (AC-04-07, AC-04-08, AC-04-16). See src/server/feedback/answer.ts.
 */
export async function POST(request: Request) {
  return answerFeedbackResponse(request, await requestFeedbackAnswerDeps());
}
