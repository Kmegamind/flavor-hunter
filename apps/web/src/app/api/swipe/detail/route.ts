import { swipeDetailResponse } from "../../../../server/swipe/handlers";
import { requestSwipeDeps } from "../../../../server/swipe/supabase-store";

/**
 * POST /api/swipe/detail with `{ batchId, position }`: the detail sheet of that card opened, logged as
 * `swipe_detail_opened` with the dish read from the batch (issue #81, AC-03-15). Signed-in users only.
 */
export async function POST(request: Request) {
  return swipeDetailResponse(request, await requestSwipeDeps());
}
