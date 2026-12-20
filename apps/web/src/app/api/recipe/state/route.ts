import { recipeStateGet, recipeStatePut } from "../../../../server/recipe/state";
import { requestRecipeStateDeps } from "../../../../server/recipe/supabase-deps";

/**
 * GET /api/recipe/state?dishId=&day= and PUT /api/recipe/state `{ dishId, day, servings, ticks, adjustments? }`: the
 * Recipe screen's servings, ticks and applied changes for that dish for the day (AC-08-18, AC-08-19, AC-08-17). See
 * src/server/recipe/state.ts.
 */
export async function GET(request: Request) {
  return recipeStateGet(request, await requestRecipeStateDeps());
}

export async function PUT(request: Request) {
  return recipeStatePut(request, await requestRecipeStateDeps());
}
