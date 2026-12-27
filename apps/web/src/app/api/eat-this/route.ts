import { supabaseIdentityTags } from "../../../server/my-taste/supabase-deps";
import { eatThisResponse, todaysMealsResponse } from "../../../server/passport/eat-this";
import { requestEatThisDeps, supabaseEatThisDeps } from "../../../server/passport/supabase-deps";
import { createServerSupabaseClient } from "../../../server/supabase/server";

/**
 * POST /api/eat-this with `{ dishId, source, today? }`: log one meal (the only way to log a meal and earn a stamp,
 * AC-06-01) and return what it changed in the Passport. Signed-in users only. See src/server/passport/. A level-up
 * also carries the identity-card share text, built from the card's tags (AC-06-15, AC-05-04; issue 230).
 */
export async function POST(request: Request) {
  const client = await createServerSupabaseClient();
  return eatThisResponse(request, { ...supabaseEatThisDeps(client), identityTags: supabaseIdentityTags(client) });
}

/**
 * GET /api/eat-this?since=<start of the local day>: the user's meals of today, so an eaten dish's button stays
 * "Eating this" for the rest of the day (AC-02-23, issue #70).
 */
export async function GET(request: Request) {
  return todaysMealsResponse(request, await requestEatThisDeps());
}
