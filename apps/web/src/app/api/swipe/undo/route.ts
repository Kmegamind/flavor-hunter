import { swipeUndoResponse } from "../../../../server/swipe/handlers";
import { requestSwipeDeps } from "../../../../server/swipe/supabase-store";

/**
 * POST /api/swipe/undo with `{ batchId }`: undo the last swipe of the batch in progress (AC-03-13); an applied batch
 * cannot be reached (AC-03-14). Signed-in users only. See src/server/swipe/.
 */
export async function POST(request: Request) {
  return swipeUndoResponse(request, await requestSwipeDeps());
}
