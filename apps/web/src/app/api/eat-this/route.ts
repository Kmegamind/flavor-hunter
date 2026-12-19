import { eatThisResponse, todaysMealsResponse } from "../../../server/passport/eat-this";
import { requestEatThisDeps } from "../../../server/passport/supabase-deps";

/**
 * POST /api/eat-this with `{ dishId, source, today? }`: log one meal (the only way to log a meal and earn a stamp,
 * AC-06-01) and return what it changed in the Passport. Signed-in users only. See src/server/passport/.
 */
export async function POST(request: Request) {
  return eatThisResponse(request, await requestEatThisDeps());
}

/**
 * GET /api/eat-this?since=<start of the local day>: the user's meals of today, so an eaten dish's button stays
 * "Eating this" for the rest of the day (AC-02-23, issue #70).
 */
export async function GET(request: Request) {
  return todaysMealsResponse(request, await requestEatThisDeps());
}
