import { eatThisResponse } from "../../../server/passport/eat-this";
import { requestEatThisDeps } from "../../../server/passport/supabase-deps";

/**
 * POST /api/eat-this with `{ dishId, source }`: log one meal (the only way to log a meal and earn a stamp, AC-06-01)
 * and return what it changed in the Passport. Signed-in users only. See src/server/passport/.
 */
export async function POST(request: Request) {
  return eatThisResponse(request, await requestEatThisDeps());
}
