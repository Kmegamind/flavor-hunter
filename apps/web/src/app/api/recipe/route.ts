import { recipeResponse } from "../../../server/ai/recipe/recipe";
import { requestRecipeDeps } from "../../../server/ai/recipe/supabase-deps";

/**
 * POST /api/recipe with `{ dishId, opened? }`: the recipe for one eligible dish, checked against the user's rules
 * before it is sent (AC-07-19). Answers `{ status: "ok" | "failed" | "unavailable" | "not_eligible", ... }`; see
 * src/server/ai/recipe/recipe.ts.
 */
export async function POST(request: Request) {
  return recipeResponse(request, await requestRecipeDeps());
}
