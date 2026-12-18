import { favouriteCardsResponse } from "../../../../server/favourites/favourites";
import { requestFavouritesDeps } from "../../../../server/favourites/supabase-deps";

/**
 * POST /api/favourites/cards with `{ favourites }` (at most 3): the rows for saved favourites, in order, null where a
 * dish cannot be found. Signed-in users only; logs nothing. See src/server/favourites/.
 */
export async function POST(request: Request) {
  return favouriteCardsResponse(request, await requestFavouritesDeps());
}
