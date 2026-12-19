import { studyPlaceSearchResponse } from "@/server/study/inputs";

/**
 * GET /study/api/search/places?q= : the onboarding home picker's place search for a rater of the rating study
 * (issue #78, AC-11-30), the same handler as /api/search/places. Raters with a study cookie only.
 */
export async function GET(request: Request) {
  return studyPlaceSearchResponse(request);
}
