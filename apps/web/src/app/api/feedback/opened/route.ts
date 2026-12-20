import { feedbackOpenedResponse } from "../../../../server/feedback/recent";
import { requestRecentlyEatenDeps } from "../../../../server/feedback/supabase-deps";

/** POST /api/feedback/opened with `{ mealLogId }`: the "How was it?" sheet was opened from Recently eaten. */
export async function POST(request: Request) {
  return feedbackOpenedResponse(request, await requestRecentlyEatenDeps());
}
