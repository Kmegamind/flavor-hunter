import { dismissFeedbackResponse } from "../../../../server/feedback/due";
import { requestFeedbackDueDeps } from "../../../../server/feedback/supabase-deps";

/** POST /api/feedback/dismiss with `{ mealLogId }`: the sheet was dismissed without an answer (AC-04-03). */
export async function POST(request: Request) {
  return dismissFeedbackResponse(request, await requestFeedbackDueDeps());
}
