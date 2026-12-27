import { swipeDoneResponse } from "../../../../server/swipe/handlers";
import { requestSwipeDeps } from "../../../../server/swipe/supabase-store";

/**
 * POST /api/swipe/done with `{ batchId, answers }`: "Done" on the batch recap applies the final answers in one update
 * and answers Picks Refreshed (issue 249; AC-03-17, AC-03-33, AC-03-34). Signed-in users only. See src/server/swipe/.
 */
export async function POST(request: Request) {
  return swipeDoneResponse(request, await requestSwipeDeps());
}
