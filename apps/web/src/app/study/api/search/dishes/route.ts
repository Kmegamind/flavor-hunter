import { studyDishSearchResponse } from "@/server/study/inputs";

/**
 * GET /study/api/search/dishes?q= : the onboarding dish search for a rater of the rating study (issue #78,
 * AC-11-30), the same handler as /api/search/dishes with the rater's study id. Raters with a study cookie only.
 */
export async function GET(request: Request) {
  return studyDishSearchResponse(request);
}
