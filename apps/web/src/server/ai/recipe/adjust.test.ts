/**
 * Issue #102: recipe changes on the server (docs/features/08-ai.md AC-08-17; 07-dietary-safety.md AC-07-21 [safety]).
 * The AI call is mocked: nothing here reaches DeepSeek.
 *
 * Each safety test fails when its check is removed: the check of the requested words before any AI call, the rule
 * check of the changed recipe (with its one regeneration), and the refusal that leaves the recipe unchanged.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { Adjustment } from "../../../features/recipe/adjust/adjustments";
import { makeDish } from "../../../engine/eligibility/test-fixtures";
import type { Dish, UserRules } from "../../../engine/types";
import { placeIndex } from "../../places/places";
import type { AiRequest, AiResult } from "../run";
import { changeRulesHit, refusedRuleNames } from "./adjust";
import {
  RECIPE_ADJUST_INSTRUCTIONS,
  RECIPE_INSTRUCTIONS,
  buildRecipe,
  recipeResponse,
  type RecipeDeps,
  type RecipeOutput,
} from "./recipe";

const USER = "00000000-0000-4000-a000-00000000000a";
const PLACES = placeIndex([{ iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] }]);
const DISH: Dish = makeDish({
  dishId: "T-1/ref",
  conceptId: "T-1",
  canonicalName: "Test stew",
  countryCode: "XT",
  flavourGrammar: {
    base: [{ ingredient: "onion", prominence: 0.6, drives: [] }],
    body: [{ ingredient: "chickpeas", prominence: 1, drives: [] }],
    accent: [{ ingredient: "parsley", prominence: 0.3, drives: [], optional: true }],
  },
});
const NO_RULES: UserRules = { dietary: [], heat: "medium", numbing: "bring_the_tingle", skipTerms: [], notForMe: [] };
const SHELLFISH: UserRules = { ...NO_RULES, dietary: ["shellfish_free"] };

function recipe(ingredients: string[] = ["olive oil", "onion", "chickpeas", "parsley"], totalMin = 40): RecipeOutput {
  return {
    totalMin,
    handsOnMin: 15,
    difficulty: "Easy",
    servings: 2,
    tweaks: [],
    ingredients: ingredients.map((name) => ({ part: "star", name, amount: 100, unit: "g", usAmount: 4, usUnit: "oz" })),
    steps: [{ text: "Cook everything together.", minutes: 20, cue: "until tender" }],
    tip: "",
    serveWith: "Rice",
  };
}
const ok = (data: RecipeOutput): AiResult<RecipeOutput> => ({ ok: true, outcome: "ok", data });

let ai: ReturnType<typeof vi.fn<RecipeDeps["ai"]>>;
let events: { name: string; props: Record<string, unknown> }[];
let rules: UserRules;

function deps(overrides: Partial<RecipeDeps> = {}): RecipeDeps {
  return {
    userId: async () => USER,
    eligibleDish: async (_u, dishId) => (dishId === DISH.dishId ? { dish: DISH, rules } : null),
    places: async () => PLACES,
    configured: () => true,
    ai,
    logEvent: async (_u, name, props) => {
      events.push({ name, props });
    },
    ...overrides,
  };
}

beforeEach(() => {
  events = [];
  rules = NO_RULES;
  ai = vi.fn<RecipeDeps["ai"]>(async () => ok(recipe()));
});

const prawns: Adjustment = { kind: "text", text: "make it with prawns" };
const quicker: Adjustment = { kind: "chip", chip: "quicker" };
const named = (name: string) => events.filter((e) => e.name === name).map((e) => e.props);

describe("the requested words are checked against the rules (AC-07-21) [safety]", () => {
  it("finds the rule a requested ingredient breaks", () => {
    expect(changeRulesHit("make it with prawns", SHELLFISH)).toEqual(["shellfish_free"]);
    expect(changeRulesHit("add some chicken", { ...NO_RULES, dietary: ["vegetarian"] })).toEqual(["vegetarian"]);
    expect(changeRulesHit("top with cilantro", { ...NO_RULES, skipTerms: ["cilantro"] })).toEqual(["skip:cilantro"]);
  });

  it("does not refuse asking to leave the ingredient out", () => {
    for (const text of ["no prawns please", "make it without shrimp", "leave out the crab", "replace the prawns with tofu", "shellfish-free"]) {
      expect(changeRulesHit(text, SHELLFISH), text).toEqual([]);
    }
  });

  it("still refuses an ingredient asked for next to one left out", () => {
    expect(changeRulesHit("no onion, add prawns", SHELLFISH)).toEqual(["shellfish_free"]);
    expect(changeRulesHit("prawns instead of chickpeas", SHELLFISH)).toEqual(["shellfish_free"]);
  });

  it("ignores words it cannot read and users without rules", () => {
    expect(changeRulesHit("\u7d20\u98df", SHELLFISH)).toEqual([]);
    expect(changeRulesHit("make it with prawns", NO_RULES)).toEqual([]);
  });

  it("names the rules as the user knows them; a skipped ingredient by the user's word", () => {
    expect(refusedRuleNames(["shellfish_free", "pork_free", "skip:cilantro", "unknown"])).toEqual([
      "Shellfish",
      "No pork",
      "cilantro",
    ]);
  });
});

describe("a change that breaks a rule is refused and the recipe stays (AC-07-21) [safety]", () => {
  it("'make it with prawns' for a Shellfish user: refused with the rule's name, no AI call", async () => {
    rules = SHELLFISH;
    const answer = await buildRecipe(USER, DISH.dishId, deps(), { adjustments: [prawns], change: prawns });
    expect(answer).toEqual({ status: "refused", dish: { dishId: DISH.dishId, name: "Test stew" }, rules: ["Shellfish"] });
    expect(ai).not.toHaveBeenCalled();
    expect(named("recipe_change_refused")).toEqual([{ dish_id: DISH.dishId, rules_hit: ["shellfish_free"] }]);
    expect(named("recipe_adjusted")).toEqual([]);
  });

  it("a skipped ingredient is refused and recorded only as 'skip' (the user's words stay out of events)", async () => {
    rules = { ...NO_RULES, skipTerms: ["cilantro"] };
    const change: Adjustment = { kind: "text", text: "lots of cilantro" };
    const answer = await buildRecipe(USER, DISH.dishId, deps(), { adjustments: [change], change });
    expect(answer).toMatchObject({ status: "refused", rules: ["cilantro"] });
    expect(named("recipe_change_refused")).toEqual([{ dish_id: DISH.dishId, rules_hit: ["skip"] }]);
  });

  it("a changed recipe that still breaks a rule after one regeneration is refused, never shown", async () => {
    rules = SHELLFISH;
    const seafood: Adjustment = { kind: "text", text: "like a seaside stew" };
    ai.mockResolvedValue(ok(recipe(["onion", "prawns"])));
    const answer = await buildRecipe(USER, DISH.dishId, deps(), { adjustments: [seafood], change: seafood });
    expect(answer).toMatchObject({ status: "refused", rules: ["Shellfish"] });
    expect(JSON.stringify(answer)).not.toContain("prawns");
    expect(ai).toHaveBeenCalledTimes(2);
    expect(named("recipe_change_refused")).toEqual([{ dish_id: DISH.dishId, rules_hit: ["shellfish_free"] }]);
  });

  it("a changed recipe whose first answer breaks a rule is regenerated once and shown when the second fits", async () => {
    rules = SHELLFISH;
    ai.mockResolvedValueOnce(ok(recipe(["onion", "prawns"]))).mockResolvedValueOnce(ok(recipe(["onion", "tofu"])));
    const answer = await buildRecipe(USER, DISH.dishId, deps(), { adjustments: [quicker], change: quicker });
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(answer.recipe.ingredients.map((i) => i.name)).toEqual(["onion", "tofu"]);
    expect(answer.adjustments).toEqual([quicker]);
  });

  it("a saved change that breaks a rule added since is dropped, not applied", async () => {
    rules = SHELLFISH;
    const answer = await buildRecipe(USER, DISH.dishId, deps(), { adjustments: [quicker, prawns] });
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(answer.adjustments).toEqual([quicker]);
    const request = ai.mock.calls[0][0] as AiRequest<RecipeOutput>;
    expect(JSON.stringify(request.context)).not.toContain("prawns");
  });
});

describe("a change that fits is applied (AC-08-17)", () => {
  it("sends the changes with the rules, re-checks the result and logs recipe_adjusted", async () => {
    rules = SHELLFISH;
    ai.mockResolvedValue(ok(recipe(undefined, 20)));
    const answer = await buildRecipe(USER, DISH.dishId, deps(), { adjustments: [quicker], change: quicker });
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(answer.recipe.totalMin).toBe(20);
    expect(answer.adjustments).toEqual([quicker]);
    const request = ai.mock.calls[0][0] as AiRequest<RecipeOutput>;
    expect(request.instructions).toBe(RECIPE_ADJUST_INSTRUCTIONS);
    const dish = request.context.dishes?.[0] as { changes: string[] };
    expect(dish.changes).toEqual(["Make it quicker: fewer steps and shortcuts, less total time."]);
    expect(request.context.ruleNames).toEqual(["Shellfish"]);
    expect(named("recipe_adjusted")).toEqual([{ dish_id: DISH.dishId, input: "chip", chip: "quicker" }]);
    expect(named("recipe_rule_check")).toEqual([{ dish_id: DISH.dishId, result: "pass", rules_hit: [] }]);
  });

  it("free text goes to the recipe writer but never into an event", async () => {
    const tofu: Adjustment = { kind: "text", text: "with tofu" };
    await buildRecipe(USER, DISH.dishId, deps(), { adjustments: [tofu], change: tofu });
    const request = ai.mock.calls[0][0] as AiRequest<RecipeOutput>;
    expect((request.context.dishes?.[0] as { changes: string[] }).changes).toEqual(["with tofu"]);
    expect(named("recipe_adjusted")).toEqual([{ dish_id: DISH.dishId, input: "free_text", chip: null }]);
    expect(JSON.stringify(events)).not.toContain("tofu");
  });

  it("caches per adjustment set; without changes the request is the original one", async () => {
    await buildRecipe(USER, DISH.dishId, deps());
    await buildRecipe(USER, DISH.dishId, deps(), { adjustments: [quicker] });
    const [plain, changed] = ai.mock.calls.map((c) => c[0] as AiRequest<RecipeOutput>);
    expect(plain.instructions).toBe(RECIPE_INSTRUCTIONS);
    expect(JSON.stringify(plain.context)).not.toContain("changes");
    expect(plain.cache?.key).not.toEqual(changed.cache?.key);
    expect(JSON.stringify(changed.cache?.key)).toContain("quicker");
  });

  it("a removal (no new change) logs no recipe_adjusted", async () => {
    await buildRecipe(USER, DISH.dishId, deps(), { adjustments: [] });
    expect(named("recipe_adjusted")).toEqual([]);
  });
});

describe("POST /api/recipe with changes", () => {
  const post = (body: unknown) => new Request("http://localhost/api/recipe", { method: "POST", body: JSON.stringify(body) });

  it("refuses a rule-breaking change with 200 and the rule's name", async () => {
    rules = SHELLFISH;
    const res = await recipeResponse(post({ dishId: DISH.dishId, adjustments: [prawns], change: prawns }), deps());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "refused", rules: ["Shellfish"] });
  });

  it("400 for bad changes, or a new change that is not in the list", async () => {
    for (const body of [
      { dishId: DISH.dishId, adjustments: "quicker" },
      { dishId: DISH.dishId, adjustments: [{ kind: "chip", chip: "deep_fried" }] },
      { dishId: DISH.dishId, adjustments: [], change: quicker },
      { dishId: DISH.dishId, adjustments: [quicker], change: { kind: "chip" } },
    ]) {
      expect((await recipeResponse(post(body), deps())).status, JSON.stringify(body)).toBe(400);
    }
    expect(ai).not.toHaveBeenCalled();
  });
});
