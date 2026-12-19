import { studyFavouriteCardsResponse } from "@/server/study/inputs";

/**
 * POST /study/api/favourites/cards with `{ favourites }`: the rows for a rater's chosen favourites (issue #78,
 * AC-11-30), the same handler as /api/favourites/cards. Catalog dishes only; raters with a study cookie only.
 */
export async function POST(request: Request) {
  return studyFavouriteCardsResponse(request);
}
