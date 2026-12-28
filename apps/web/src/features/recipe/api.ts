import type { RecipeAnswer, RecipeView } from "../../server/ai/recipe/recipe";

import type { Adjustment } from "./adjust/adjustments";

/**
 * The Recipe screen's calls (issue 101): POST /api/recipe (the checked recipe, src/server/ai/recipe/recipe.ts) and
 * GET / PUT /api/recipe/state (servings, ticks and applied changes for the day, src/server/recipe/state.ts).
 */

export type RecipeState = {
  readonly servings: number;
  readonly ticks: readonly string[];
  /** The applied recipe changes (issue 102); missing means none. */
  readonly adjustments?: readonly Adjustment[];
};

/** The changes to write the recipe with (issue 102): every applied change, and the one just added, if any. */
export type RecipeChanges = { readonly adjustments: readonly Adjustment[]; readonly change?: Adjustment };

export interface RecipeApi {
  /**
   * The recipe or the state to show. `opened` is true on the first request of a screen visit (`recipe_opened`);
   * `changes` asks for the recipe with changes (issue 102). Throws on a network failure.
   */
  load(dishId: string, opened: boolean, changes?: RecipeChanges): Promise<RecipeAnswer>;
  /** Today's servings, ticks and applied changes for the dish, or null. */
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

/** GET /api/recipe/my-version: the saved My version re-checked by the server, `none`, or any recipe answer. */
export type MyVersionAnswer = { status: "none" } | (RecipeAnswer & { myVersion?: true });

/** What a Save as My version came back with (AC-08-26): saved, refused by the rule check (409), or failed. */
export type MyVersionSave = { status: "saved" } | { status: "breaks_rules"; rules: string[] } | { status: "failed" };

/**
 * The card recipe back's My version calls (issue 254; src/server/recipe/my-version.ts). The server decides
 * everything about rules: this only carries its answers.
 */
export interface MyVersionApi {
  /** The user's My version of the dish's version. Throws on a network or server failure. */
  read(dishId: string): Promise<MyVersionAnswer>;
  /** Saves the shown recipe and its changes for the dish's version. */
  save(dishId: string, adjustments: readonly Adjustment[], recipe: RecipeView): Promise<MyVersionSave>;
}

export const myVersionApi: MyVersionApi = {
  async read(dishId) {
    const response = await fetch(`/api/recipe/my-version?dishId=${encodeURIComponent(dishId)}`);
    if (response.status === 404) return { status: "not_eligible" };
    if (!response.ok) throw new Error(`/api/recipe/my-version answered ${response.status}`);
    return (await response.json()) as MyVersionAnswer;
  },
  async save(dishId, adjustments, recipe) {
    try {
      const response = await fetch("/api/recipe/my-version", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dishId, adjustments, recipe }),
      });
      if (response.status === 409) {
        const body = (await response.json().catch(() => null)) as { rules?: unknown } | null;
        const rules = Array.isArray(body?.rules) ? body.rules.filter((r): r is string => typeof r === "string") : [];
        return { status: "breaks_rules", rules };
      }
      return response.ok ? { status: "saved" } : { status: "failed" };
    } catch {
      return { status: "failed" };
    }
  },
};

export const recipeApi: RecipeApi = {
  async load(dishId, opened, changes) {
    const response = await fetch("/api/recipe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(changes ? { dishId, opened, ...changes } : { dishId, opened }),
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
      body: JSON.stringify({ dishId, day, servings: state.servings, ticks: state.ticks, adjustments: state.adjustments }),
    });
    if (!response.ok) throw new Error(`/api/recipe/state answered ${response.status}`);
  },
};
