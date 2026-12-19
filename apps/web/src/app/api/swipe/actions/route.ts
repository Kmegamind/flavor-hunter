import { swipeActionResponse } from "../../../../server/swipe/handlers";
import { requestSwipeDeps } from "../../../../server/swipe/supabase-store";

/**
 * POST /api/swipe/actions with `{ batchId, position, action, input }`: one swipe, stored as a pending action
 * (AC-03-11); the last card applies the batch (AC-03-17). Signed-in users only. See src/server/swipe/.
 */
export async function POST(request: Request) {
  return swipeActionResponse(request, await requestSwipeDeps());
}
