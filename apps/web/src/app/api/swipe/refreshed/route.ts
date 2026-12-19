import { swipeRefreshedChoiceResponse } from "../../../../server/swipe/handlers";
import { requestSwipeDeps } from "../../../../server/swipe/supabase-store";

/**
 * POST /api/swipe/refreshed with `{ choice }` ("see_new_picks", "keep_swiping" or "dismissed"): the answer to the
 * Picks Refreshed sheet, logged as `picks_refreshed_choice` (issue #82). Signed-in users only.
 */
export async function POST(request: Request) {
  return swipeRefreshedChoiceResponse(request, await requestSwipeDeps());
}
