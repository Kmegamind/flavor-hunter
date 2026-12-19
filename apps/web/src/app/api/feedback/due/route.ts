import { nextFeedbackPromptResponse } from "../../../../server/feedback/due";
import { requestFeedbackDueDeps } from "../../../../server/feedback/supabase-deps";

/**
 * POST /api/feedback/due: the app was opened; answers `{ prompt }`, the "How was it?" prompt to show now or null
 * (AC-04-01 to AC-04-04). A POST because handing out a prompt marks it shown. See src/server/feedback/due.ts.
 */
export async function POST() {
  return nextFeedbackPromptResponse(await requestFeedbackDueDeps());
}
