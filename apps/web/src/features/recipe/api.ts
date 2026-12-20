import type { RecipeAnswer } from "../../server/ai/recipe/recipe";

/**
 * The Recipe screen's calls (issue 101): POST /api/recipe (the checked recipe, src/server/ai/recipe/recipe.ts) and
 * GET / PUT /api/recipe/state (servings and ticks for the day, src/server/recipe/state.ts).
 */

export type RecipeState = { readonly servings: number; readonly ticks: readonly string[] };

export interface RecipeApi {
  /** The recipe or the state to show. `opened` is true on the first request of a screen visit (`recipe_opened`). Throws on a network failure. */
  load(dishId: string, opened: boolean): Promise<RecipeAnswer>;
  /** Today's servings and ticks for the dish, or null. */
  readState(dishId: string, day: string): Promise<RecipeState | null>;
  saveState(dishId: string, day: string, state: RecipeState): Promise<void>;
}

/** Where a Today card's Recipe button (and later a Loved row's Cook) goes. */
export function recipeHref(dishId: string): string {
  return `/recipe/${encodeURIComponent(dishId)}`;
}

/** The web search offered when recipes are unavailable (AC-08-20): "{dish} recipe". */
export function webSearchHref(dishName: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(`${dishName} recipe`)}`;
}

/** The user's local date, YYYY-MM-DD: ticks persist for that dish for the day (AC-08-19). */
export function localDay(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export const recipeApi: RecipeApi = {
  async load(dishId, opened) {
    const response = await fetch("/api/recipe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dishId, opened }),
    });
    if (response.status === 404) return { status: "not_eligible" };
    if (!response.ok) throw new Error(`/api/recipe answered ${response.status}`);
    return (await response.json()) as RecipeAnswer;
  },
  async readState(dishId, day) {
    const response = await fetch(
      `/api/recipe/state?dishId=${encodeURIComponent(dishId)}&day=${encodeURIComponent(day)}`,
    );
    if (!response.ok) throw new Error(`/api/recipe/state answered ${response.status}`);
    return ((await response.json()) as { state: RecipeState | null }).state;
  },
  async saveState(dishId, day, state) {
    const response = await fetch("/api/recipe/state", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dishId, day, servings: state.servings, ticks: state.ticks }),
    });
    if (!response.ok) throw new Error(`/api/recipe/state answered ${response.status}`);
  },
};
