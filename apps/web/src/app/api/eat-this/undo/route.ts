import { undoEatThisResponse } from "../../../../server/passport/eat-this";
import { requestEatThisDeps } from "../../../../server/passport/supabase-deps";

/**
 * POST /api/eat-this/undo with `{ mealLogId }`: the Eat this toast's Undo (AC-06-03). Signed-in users only; 404 when
 * there is no meal of the user's with that id left to undo. See src/server/passport/.
 */
export async function POST(request: Request) {
  return undoEatThisResponse(request, await requestEatThisDeps());
}
