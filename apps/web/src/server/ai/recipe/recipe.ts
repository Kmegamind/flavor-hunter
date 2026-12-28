import "server-only";

import { checkRecipe, ruleLabel, type RecipeCheckResult } from "../../../engine/recipe-check/recipe-check";
import { DIETARY_RULES, type DietaryRule, type Dish, type HeatLevel, type UserRules } from "../../../engine/types";
import { parseAdjustment, parseAdjustments, sameAdjustment, type Adjustment } from "../../../features/recipe/adjust/adjustments";
import { placeName, type PlaceIndex } from "../../places/places";
import type { DishFacts } from "../prompt";
import type { AiRequest, AiResult } from "../run";
import type { OutputSchema } from "../schema";
import { ADJUST_NOTE, changeInstructions, changeRulesHit, refusedRuleNames } from "./adjust";

/**
 * Recipes on the server (issue 100; docs/features/08-ai.md AC-08-15, AC-08-20; 07-dietary-safety.md AC-07-19).
 *
 *   POST /api/recipe  `{ dishId, opened?, adjustments?, change? }`  ->  RecipeAnswer
 *
 * The dish must be one the shared eligibility entry point hands out for this user (AC-07-17); otherwise no recipe is
 * written. The generated recipe (fresh or cached, through runAiCall) is checked with the recipe rule checker
 * (src/engine/recipe-check/) against the user's 13 rules and skip terms: its ingredients, steps, tip and Serve with.
 * A recipe that breaks a rule, or whose composition cannot be read, is regenerated once with the broken rules restated;
 * if that one breaks a rule too the answer is `failed` ("Couldn't write this recipe"). A violating recipe never leaves
 * this module. `recipe_rule_check` records pass / regenerated_pass / blocked.
 *
 * Changes (issue 102, AC-08-17, AC-07-21; ./adjust.ts): `adjustments` is the list of applied changes, `change` the one
 * the user just added (also in the list). A new change whose words break a rule is refused before any AI call; a
 * changed recipe goes through the same rule check and regeneration, and if it still breaks a rule the new change is
 * refused (`refused`, with the rules' names) so the screen keeps the recipe it had. A saved change that breaks a rule
 * added since is dropped. The answer carries the changes it applied.
 */

export const MAX_DISH_ID = 100;
export const PARTS = ["base", "star", "finish"] as const;
export type RecipePart = (typeof PARTS)[number];
export const DIFFICULTIES = ["Easy", "Some effort", "A project"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export type RecipeIngredient = {
  part: RecipePart;
  name: string;
  /** Metric quantity for `servings` people; null for "to taste". */
  amount: number | null;
  unit: string;
  /** US quantity for `servings` people; null for "to taste". */
  usAmount: number | null;
  usUnit: string;
};

export type RecipeOutput = {
  totalMin: number;
  handsOnMin: number;
  difficulty: Difficulty;
  /** The number of people the quantities are written for. */
  servings: number;
  /** How the recipe was fitted to the user's rules and heat ("Toned to Medium · 1 chili instead of 3"). */
  tweaks: string[];
  ingredients: RecipeIngredient[];
  steps: { text: string; minutes: number; cue: string }[];
  tip: string;
  serveWith: string;
};


/**
 * JSON Schema the model's answer must match (AC-08-05). Ajv's static schema type cannot express a required property
 * that may be null, so the object is cast; recipe.test.ts proves at run time that it accepts and refuses what it should.
 */
export const RECIPE_SCHEMA = {
  type: "object",
  properties: {
    totalMin: { type: "integer", minimum: 1, maximum: 1440 },
    handsOnMin: { type: "integer", minimum: 0, maximum: 1440 },
    difficulty: { type: "string", enum: [...DIFFICULTIES] },
    servings: { type: "integer", minimum: 1, maximum: 12 },
    tweaks: { type: "array", maxItems: 6, items: { type: "string", minLength: 1, maxLength: 120 } },
    ingredients: {
      type: "array",
      minItems: 1,
      maxItems: 30,
      items: {
        type: "object",
        properties: {
          part: { type: "string", enum: [...PARTS] },
          name: { type: "string", minLength: 1, maxLength: 80 },
          amount: { type: "number", minimum: 0, maximum: 100_000, nullable: true },
          unit: { type: "string", maxLength: 24 },
          usAmount: { type: "number", minimum: 0, maximum: 100_000, nullable: true },
          usUnit: { type: "string", maxLength: 24 },
        },
        required: ["part", "name", "amount", "unit", "usAmount", "usUnit"],
        additionalProperties: false,
      },
    },
    steps: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: {
        type: "object",
        properties: {
          text: { type: "string", minLength: 1, maxLength: 400 },
          minutes: { type: "integer", minimum: 0, maximum: 600 },
          cue: { type: "string", maxLength: 120 },
        },
        required: ["text", "minutes", "cue"],
        additionalProperties: false,
      },
    },
    tip: { type: "string", maxLength: 300 },
    serveWith: { type: "string", maxLength: 200 },
  },
  required: ["totalMin", "handsOnMin", "difficulty", "servings", "tweaks", "ingredients", "steps", "tip", "serveWith"],
  additionalProperties: false,
} as unknown as OutputSchema<RecipeOutput>;

/** Fixed task instructions (prompt version 1). The user message carries the dish facts and the rule names only. */
export const RECIPE_INSTRUCTIONS = `You write a home recipe for one dish in a food app, in the clear, warm voice of a food writer.
The user message has "dishes" with one dish ("name", "place", "ingredients" with their part and whether they are optional, "heatLimit") and "ruleNames".
Write the dish as it is cooked where it comes from, for 2 servings, with ingredients a home cook can find.
"ruleNames" are the person's dietary rules and skipped ingredients ("Skip: ..."). The recipe must follow every one of them: never use an ingredient they exclude, or a product made from one (for example fish sauce for Fish, ghee for Milk/dairy, soy sauce for Soy and Wheat/gluten, lard for No pork). Leave such ingredients out or swap in one that fits, and say so in "tweaks".
Keep the heat at or below "heatLimit"; when you lower it, say how in "tweaks" (for example "Toned to Medium · 1 chili instead of 3"). "tweaks" is empty when nothing changed.
Write every ingredient name in plain English. Do not mention an excluded ingredient anywhere, not even to say it was left out, except in "tweaks".
"ingredients": each with "part" ("base" for the aromatics, sauce or broth, "star" for the main components, "finish" for garnish and final touches), "name", a metric quantity ("amount", "unit": g, ml, or a count with an empty unit) and the US quantity ("usAmount", "usUnit": oz, lb, tsp, tbsp, cup, or a count with an empty unit). Use null amounts only for "to taste".
"steps": numbered in order, each with "text", "minutes" and a short sensory "cue" (what you see, hear or smell when it is done).
"tip": one practical tip. "serveWith": what to serve it with. "totalMin", "handsOnMin" and "difficulty" ("Easy", "Some effort" or "A project") for the whole recipe.
Never claim the dish is safe, allergen-free or guaranteed, and never mention scores, algorithms or AI. Describe every food culture with respect.`;

/** The second attempt: the same task, with the rules the first recipe broke restated (AC-07-19). */
export const RECIPE_RETRY_INSTRUCTIONS = `${RECIPE_INSTRUCTIONS}
A first recipe for this dish broke the person's rules. The dish's "brokenRules" lists the rules it broke and "avoid" lists the ingredients that broke them. None of them, and nothing made from them, may appear anywhere in this recipe.`;

/** The task with changes to apply (issue 102); a recipe without changes keeps the original instructions and cache. */
export const RECIPE_ADJUST_INSTRUCTIONS = `${RECIPE_INSTRUCTIONS}
${ADJUST_NOTE}`;
export const RECIPE_ADJUST_RETRY_INSTRUCTIONS = `${RECIPE_RETRY_INSTRUCTIONS}
${ADJUST_NOTE}`;

export const HEAT_WORDS: Readonly<Record<HeatLevel, string>> = {
  not_spicy: "Not spicy",
  mild: "Mild",
  medium: "Medium",
  hot: "Hot",
  extra_hot: "Extra hot",
};

export type RecipeView = Omit<RecipeOutput, "ingredients"> & {
  /** Each ingredient with "Check the label" when it commonly hides something one of the user's rules excludes (AC-08-16). */
  ingredients: (RecipeIngredient & { checkLabel: boolean })[];
};

export type RecipeDishRef = { dishId: string; name: string };

export type RecipeAnswer =
  /** `adjustments`: the changes this recipe applies (empty for the recipe as first written). */
  | { status: "ok"; dish: RecipeDishRef; recipe: RecipeView; adjustments: Adjustment[] }
  /** The new change would break a rule: "That would break your rules ({rules})." The screen keeps its recipe. */
  | { status: "refused"; dish: RecipeDishRef; rules: string[] }
  /** Generation failed, or the recipe still broke a rule after one regeneration: "Couldn't write this recipe". */
  | { status: "failed"; dish: RecipeDishRef }
  /** Recipes are disabled for now: "Recipes aren't available right now" with "Search the web". */
  | { status: "unavailable"; dish: RecipeDishRef; reason: "rate_limited" | "not_configured" }
  | { status: "not_eligible" };

export interface RecipeDeps {
  /** The signed-in user's id, or null. */
  userId(): Promise<string | null>;
  /** The dish if getEligibleDishes hands it out for this user, with the rules it was checked against; else null. */
  eligibleDish(userId: string, dishId: string): Promise<{ dish: Dish; rules: UserRules } | null>;
  places(): Promise<PlaceIndex>;
  /** False when recipes are switched off by configuration (no AI key on the server). Never exposes the key. */
  configured(): boolean;
  /** One AI call (runAiCall in the app, a mock in tests). */
  ai(request: AiRequest<RecipeOutput>): Promise<AiResult<RecipeOutput>>;
  /** Writes one product event (logEvent). */
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

/** Every text of the recipe that names what goes into the dish. Tweaks are explanations and may name what was left out. */
function checkedTexts(recipe: RecipeOutput): { ingredients: string[]; other: string[] } {
  return {
    ingredients: recipe.ingredients.map((i) => i.name),
    other: [...recipe.steps.map((s) => s.text), recipe.tip, recipe.serveWith].filter((t) => t.trim() !== ""),
  };
}

export type RecipeRuleCheck = { ok: boolean; ingredients: RecipeCheckResult; rulesHit: string[]; avoid: string[] };
type Check = RecipeRuleCheck;

/**
 * The rule and skip-term check of a whole recipe (ingredients, steps, tip, Serve with) against the user's rules;
 * unreadable composition fails it (AC-07-19). The one check every recipe passes before it is shown, including a
 * saved My version (AC-08-26).
 */
export function checkRecipeOutput(recipe: RecipeOutput, rules: UserRules): RecipeRuleCheck {
  return check(recipe, rules);
}

function check(recipe: RecipeOutput, rules: UserRules): Check {
  const texts = checkedTexts(recipe);
  const ingredients = checkRecipe(texts.ingredients, rules);
  const other = texts.other.length > 0 ? checkRecipe(texts.other, rules) : null;
  const rulesHit = [...new Set([...ingredients.rulesHit, ...(other?.rulesHit ?? [])])];
  // What to name in the retry prompt: the ingredient as listed, or the matched term inside a step, tip or Serve with.
  const avoid = new Set<string>();
  for (const v of ingredients.violations) {
    if (v.kind !== "unknown" || v.reason === "unreadable_ingredient") avoid.add(v.ingredient);
  }
  for (const v of other?.violations ?? []) if (v.kind !== "unknown") avoid.add(v.term);
  const ok = ingredients.violations.length === 0 && (other?.violations.length ?? 0) === 0;
  return { ok, ingredients, rulesHit, avoid: [...avoid] };
}

/** Rule names for the prompt: dietary labels in canonical order, then "Skip: <term>". */
function ruleNames(rules: UserRules): string[] {
  const wanted = new Set<string>(rules.dietary);
  return [
    ...DIETARY_RULES.filter((r) => wanted.has(r)).map(ruleLabel),
    ...[...new Set(rules.skipTerms.map((t) => t.trim()).filter(Boolean))].map((t) => `Skip: ${t}`),
  ];
}

/** The broken rules restated for the retry prompt. */
function brokenRuleNames(rulesHit: readonly string[]): string[] {
  return rulesHit.map((hit) => {
    if (hit.startsWith("skip:")) return `Skip: ${hit.slice(5)}`;
    if (hit === "unknown") return "Every ingredient named in plain English";
    return ruleLabel(hit as DietaryRule);
  });
}

/** For the event: the user's skip terms are free text, so a skip hit is recorded only as "skip". */
function eventRulesHit(rulesHit: readonly string[]): string[] {
  return [...new Set(rulesHit.map((hit) => (hit.startsWith("skip:") ? "skip" : hit)))];
}

function dishFacts(dish: Dish, places: PlaceIndex, rules: UserRules): DishFacts {
  const g = dish.flavourGrammar;
  const tier = (part: RecipePart, items: Dish["flavourGrammar"]["base"]) =>
    items.map((i) => ({ name: i.ingredient.trim().toLowerCase(), part, optional: i.optional === true }));
  return {
    name: dish.canonicalName,
    place: placeName(places, dish.countryCode) ?? dish.region,
    ingredients: [...tier("base", g.base), ...tier("star", g.body), ...tier("finish", g.accent)],
    heatLimit: HEAT_WORDS[rules.heat],
  };
}

/** The recipe as shown, each ingredient marked "Check the label" from the current check (AC-08-16). */
export function recipeView(recipe: RecipeOutput, result: RecipeCheckResult): RecipeView {
  return view(recipe, result);
}

function view(recipe: RecipeOutput, result: RecipeCheckResult): RecipeView {
  const marked = new Set(result.checkLabel.map((m) => m.ingredient));
  return { ...recipe, ingredients: recipe.ingredients.map((i) => ({ ...i, checkLabel: marked.has(i.name) })) };
}

async function safeEvent(deps: RecipeDeps, userId: string, name: string, props: Record<string, unknown>): Promise<void> {
  try {
    await deps.logEvent(userId, name, props);
  } catch {
    console.error(`${name} event failed`);
  }
}

/** The recipe for one eligible dish, checked against the user's rules (AC-07-19), or the state the screen shows. */
export async function buildRecipe(
  userId: string,
  dishId: string,
  deps: RecipeDeps,
  options: { opened?: boolean; adjustments?: readonly Adjustment[]; change?: Adjustment } = {},
): Promise<RecipeAnswer> {
  const found = await deps.eligibleDish(userId, dishId);
  if (!found) return { status: "not_eligible" };
  const { dish, rules } = found;
  const ref: RecipeDishRef = { dishId: dish.dishId, name: dish.canonicalName };
  if (options.opened) await safeEvent(deps, userId, "recipe_opened", { dish_id: dish.dishId });

  const unavailable = async (reason: "rate_limited" | "not_configured"): Promise<RecipeAnswer> => {
    await safeEvent(deps, userId, "recipe_unavailable", { dish_id: dish.dishId, reason });
    return { status: "unavailable", dish: ref, reason };
  };
  const change = options.change;
  const refuse = async (rulesHit: readonly string[]): Promise<RecipeAnswer> => {
    await safeEvent(deps, userId, "recipe_change_refused", { dish_id: dish.dishId, rules_hit: eventRulesHit(rulesHit) });
    return { status: "refused", dish: ref, rules: refusedRuleNames(rulesHit) };
  };
  // A new change whose own words break a rule is refused before any AI call (AC-07-21).
  if (change?.kind === "text") {
    const hit = changeRulesHit(change.text, rules);
    if (hit.length > 0) return refuse(hit);
  }
  // A saved change that breaks a rule added since is dropped, never applied.
  const adjustments = (options.adjustments ?? []).filter(
    (a) => a.kind !== "text" || changeRulesHit(a.text, rules).length === 0,
  );
  const adjusted = adjustments.length > 0;

  if (!deps.configured()) return unavailable("not_configured");

  const places = await deps.places();
  const facts = dishFacts(dish, places, rules);
  const names = ruleNames(rules);
  const fallback: RecipeOutput = {
    totalMin: 1,
    handsOnMin: 0,
    difficulty: "Easy",
    servings: 2,
    tweaks: [],
    ingredients: [],
    steps: [],
    tip: "",
    serveWith: "",
  };

  const changed: DishFacts = adjusted ? { ...facts, changes: changeInstructions(adjustments) } : facts;
  const first = await deps.ai({
    kind: "recipe",
    instructions: adjusted ? RECIPE_ADJUST_INSTRUCTIONS : RECIPE_INSTRUCTIONS,
    context: { dishes: [changed], ruleNames: names },
    schema: RECIPE_SCHEMA,
    fallback,
    // Per user and dish (AC-08-06; open question 3): the dish facts and rules are part of the key, the user id never;
    // per adjustment set too, and a recipe without changes keeps the key it always had.
    cache: {
      key: adjusted
        ? { dishId: dish.dishId, facts, ruleNames: names, adjustments }
        : { dishId: dish.dishId, facts, ruleNames: names },
    },
  });
  if (!first.ok) return first.outcome === "rate_limited" ? unavailable("rate_limited") : { status: "failed", dish: ref };

  const shown = async (data: RecipeOutput, result: RecipeCheckResult): Promise<RecipeAnswer> => {
    if (change) {
      await safeEvent(deps, userId, "recipe_adjusted", {
        dish_id: dish.dishId,
        input: change.kind === "chip" ? "chip" : "free_text",
        chip: change.kind === "chip" ? change.chip : null,
      });
    }
    return { status: "ok", dish: ref, recipe: view(data, result), adjustments: [...adjustments] };
  };

  const firstCheck = check(first.data, rules);
  if (firstCheck.ok) {
    await safeEvent(deps, userId, "recipe_rule_check", { dish_id: dish.dishId, result: "pass", rules_hit: [] });
    return shown(first.data, firstCheck.ingredients);
  }

  // One regeneration with the broken rules restated. Not cached, so a blocked answer never sticks.
  const second = await deps.ai({
    kind: "recipe",
    instructions: adjusted ? RECIPE_ADJUST_RETRY_INSTRUCTIONS : RECIPE_RETRY_INSTRUCTIONS,
    context: {
      dishes: [{ ...changed, brokenRules: brokenRuleNames(firstCheck.rulesHit), avoid: firstCheck.avoid }],
      ruleNames: names,
    },
    schema: RECIPE_SCHEMA,
    fallback,
  });
  const secondCheck = second.ok ? check(second.data, rules) : null;
  const passed = second.ok && secondCheck?.ok === true;
  await safeEvent(deps, userId, "recipe_rule_check", {
    dish_id: dish.dishId,
    result: passed ? "regenerated_pass" : "blocked",
    rules_hit: eventRulesHit(firstCheck.rulesHit),
  });
  if (passed) return shown(second.data, secondCheck!.ingredients);
  if (!second.ok && second.outcome === "rate_limited") return unavailable("rate_limited");
  // The changed recipe still breaks a rule: the new change is refused and the screen keeps its recipe (AC-07-21).
  const stillBroken = (secondCheck ?? firstCheck).rulesHit;
  if (change && refusedRuleNames(stillBroken).length > 0) return refuse(stillBroken);
  return { status: "failed", dish: ref };
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** POST /api/recipe. 401 signed out, 400 bad body, 404 dish not eligible, 503 when the user's data cannot be read. */
export async function recipeResponse(request: Request, deps: RecipeDeps): Promise<Response> {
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
  if (typeof dishId !== "string" || dishId.length === 0 || dishId.length > MAX_DISH_ID) {
    return json({ error: "bad_request" }, 400);
  }
  const adjustments = record.adjustments === undefined ? [] : parseAdjustments(record.adjustments);
  const change = record.change === undefined ? undefined : parseAdjustment(record.change);
  if (adjustments === null || change === null || (change && !adjustments.some((a) => sameAdjustment(a, change)))) {
    return json({ error: "bad_request" }, 400);
  }
  try {
    const answer = await buildRecipe(userId, dishId, deps, { opened: record.opened === true, adjustments, change });
    return json(answer, answer.status === "not_eligible" ? 404 : 200);
  } catch (err) {
    console.error("recipe failed", err instanceof Error ? err.name : "unknown");
    return json({ error: "recipe_unavailable" }, 503);
  }
}
