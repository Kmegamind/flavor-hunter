import "server-only";

import { parseAdjustments, type Adjustment } from "../../features/recipe/adjust/adjustments";
import { changeRulesHit, refusedRuleNames } from "../ai/recipe/adjust";
import {
  buildRecipe,
  checkRecipeOutput,
  MAX_DISH_ID,
  RECIPE_SCHEMA,
  recipeView,
  type RecipeAnswer,
  type RecipeDeps,
  type RecipeOutput,
} from "../ai/recipe/recipe";
import { matchesSchema } from "../ai/schema";

/**
 * "My version": a saved recipe tweak, one per user and version (issue 254; docs/features/08-ai.md AC-08-26 [safety],
 * AC-08-25; re-checked like any recipe, AC-08-16 [safety]; 07-dietary-safety.md AC-07-16, AC-07-17, AC-07-19).
 *
 *   GET /api/recipe/my-version?dishId=                       ->  MyVersionAnswer (404 when the dish is not eligible)
 *   PUT /api/recipe/my-version { dishId, adjustments, recipe } ->  { ok: true } | 409 { error: "breaks_rules", rules }
 *
 * The version id is the dish id the shared eligibility entry point hands out (dish ids are version ids, AC-11-44),
 * never a value from the request. A saved recipe is shown only after the same checks as the base recipe, against the
 * user's CURRENT rules: the dish must still be handed out (AC-07-17), and the saved recipe and its changes in the
 * user's words must pass the recipe rule check (checkRecipeOutput, AC-07-19). Otherwise it is re-toned through
 * buildRecipe with the saved changes (the same flow and checks as the base recipe), or not shown at all.
 */

export type StoredMyVersion = { adjustments: unknown; recipe: unknown; savedAt: string };

export interface MyVersionDeps extends RecipeDeps {
  /** The user's saved row for this version, or null. Untrusted: parsed and re-checked before anything is shown. */
  readMyVersion(userId: string, versionId: string): Promise<StoredMyVersion | null>;
  /** Insert or replace the user's row for this version. */
  writeMyVersion(userId: string, versionId: string, version: { adjustments: Adjustment[]; recipe: RecipeOutput }): Promise<void>;
}

export type MyVersionAnswer = { status: "none" } | (RecipeAnswer & { myVersion?: true });

/** A recipe from untrusted JSON (stored row or request body), without the view's "Check the label" marks, or null. */
function parseRecipe(value: unknown): RecipeOutput | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const ingredients = Array.isArray(record.ingredients)
    ? record.ingredients.map((i) => {
        if (typeof i !== "object" || i === null || Array.isArray(i)) return i;
        const { checkLabel, ...rest } = i as Record<string, unknown>;
        // "Check the label" is worked out again on every show; anything but the view's boolean is not a recipe.
        return checkLabel === undefined || typeof checkLabel === "boolean" ? rest : i;
      })
    : record.ingredients;
  const candidate: unknown = { ...record, ingredients };
  return matchesSchema(RECIPE_SCHEMA, candidate) ? candidate : null;
}

/** Saved changes in the user's own words that break a current rule (they are never sent back). */
function brokenChanges(adjustments: readonly Adjustment[], rules: Parameters<typeof changeRulesHit>[1]): string[] {
  return adjustments.flatMap((a) => (a.kind === "text" ? changeRulesHit(a.text, rules) : []));
}

/** The user's My version of one eligible dish, re-checked against the current rules, or `none`. */
export async function showMyVersion(userId: string, dishId: string, deps: MyVersionDeps): Promise<MyVersionAnswer> {
  const found = await deps.eligibleDish(userId, dishId);
  if (!found) return { status: "not_eligible" };
  const { dish, rules } = found;
  const versionId = dish.dishId;
  const row = await deps.readMyVersion(userId, versionId);
  if (!row) return { status: "none" };

  const adjustments = parseAdjustments(row.adjustments);
  const recipe = parseRecipe(row.recipe);
  if (adjustments && recipe && brokenChanges(adjustments, rules).length === 0) {
    const checked = checkRecipeOutput(recipe, rules);
    if (checked.ok) {
      // Opening the back on My version is a recipe open (02 event table); with `none` POST /api/recipe logs it.
      try {
        await deps.logEvent(userId, "recipe_opened", { dish_id: versionId });
      } catch {
        console.error("recipe_opened event failed");
      }
      return {
        status: "ok",
        dish: { dishId: versionId, name: dish.canonicalName },
        recipe: recipeView(recipe, checked.ingredients),
        adjustments,
        myVersion: true,
      };
    }
  }
  // Never shown as saved: re-toned through the same flow and checks as the base recipe, with the saved changes (a
  // saved change that breaks a rule is dropped there), or a non-ok answer.
  return buildRecipe(userId, versionId, deps, { opened: true, adjustments: adjustments ?? [] });
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const validDishId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_DISH_ID;

/** GET /api/recipe/my-version?dishId=. 401 signed out, 400 no dish id, 404 not eligible, 503 when data cannot be read. */
export async function myVersionGet(request: Request, deps: MyVersionDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const dishId = new URL(request.url).searchParams.get("dishId");
  if (!validDishId(dishId)) return json({ error: "bad_request" }, 400);
  try {
    const answer = await showMyVersion(userId, dishId, deps);
    return json(answer, answer.status === "not_eligible" ? 404 : 200);
  } catch (err) {
    console.error("my version read failed", err instanceof Error ? err.name : "unknown");
    return json({ error: "my_version_unavailable" }, 503);
  }
}

/**
 * PUT /api/recipe/my-version `{ dishId, adjustments, recipe }`: Save as My version. 401 signed out, 400 bad body,
 * 404 not eligible, 409 when the recipe or a change in the user's words breaks a current rule or cannot be read for
 * one (nothing is written), 503 when data cannot be read or written.
 */
export async function myVersionPut(request: Request, deps: MyVersionDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const record = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const dishId = record.dishId;
  const adjustments = parseAdjustments(record.adjustments);
  const recipe = parseRecipe(record.recipe);
  if (!validDishId(dishId) || adjustments === null || recipe === null) return json({ error: "bad_request" }, 400);

  try {
    const found = await deps.eligibleDish(userId, dishId);
    if (!found) return json({ status: "not_eligible" }, 404);
    const checked = checkRecipeOutput(recipe, found.rules);
    const changeHits = brokenChanges(adjustments, found.rules);
    if (!checked.ok || changeHits.length > 0) {
      return json({ error: "breaks_rules", rules: refusedRuleNames([...checked.rulesHit, ...changeHits]) }, 409);
    }
    await deps.writeMyVersion(userId, found.dish.dishId, { adjustments, recipe });
    return json({ ok: true });
  } catch (err) {
    console.error("my version save failed", err instanceof Error ? err.name : "unknown");
    return json({ error: "my_version_unavailable" }, 503);
  }
}
