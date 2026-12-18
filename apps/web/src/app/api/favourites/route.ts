import { addFavouriteResponse } from "../../../server/favourites/favourites";
import { requestFavouritesDeps } from "../../../server/favourites/supabase-deps";

/**
 * POST /api/favourites with `{ dishId }`: a catalog dish was added as an onboarding favourite (AC-01-11). Logs
 * favourite_added (`source: "catalog"`) and returns the row. Signed-in users only. See src/server/favourites/.
 */
export async function POST(request: Request) {
  return addFavouriteResponse(request, await requestFavouritesDeps());
}
