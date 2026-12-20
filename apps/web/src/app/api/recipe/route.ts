import { recipeResponse } from "../../../server/ai/recipe/recipe";
import { requestRecipeDeps } from "../../../server/ai/recipe/supabase-deps";

/**
 * POST /api/recipe with `{ dishId, opened?, adjustments?, change? }`: the recipe for one eligible dish, with any
 * changes (issue 102), checked against the user's rules before it is sent (AC-07-19, AC-07-21). Answers
 * `{ status: "ok" | "refused" | "failed" | "unavailable" | "not_eligible", ... }`; see src/server/ai/recipe/recipe.ts.
 */
export async function POST(request: Request) {
  return recipeResponse(request, await requestRecipeDeps());
}
