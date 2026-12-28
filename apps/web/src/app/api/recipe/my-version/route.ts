import { myVersionGet, myVersionPut } from "../../../../server/recipe/my-version";
import { requestMyVersionDeps } from "../../../../server/recipe/supabase-deps";

/**
 * GET /api/recipe/my-version?dishId= and PUT /api/recipe/my-version `{ dishId, adjustments, recipe }`: the user's
 * saved recipe tweak for the dish's version, re-checked against the current rules on every show (AC-08-26, AC-08-16).
 * See src/server/recipe/my-version.ts.
 */
export async function GET(request: Request) {
  return myVersionGet(request, await requestMyVersionDeps());
}

export async function PUT(request: Request) {
  return myVersionPut(request, await requestMyVersionDeps());
}
