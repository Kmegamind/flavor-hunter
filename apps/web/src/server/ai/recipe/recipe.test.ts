/**
 * Issue #100: POST /api/recipe, the recipe generation endpoint (docs/features/08-ai.md AC-08-15, AC-08-20;
 * 07-dietary-safety.md AC-07-19 [safety]). The AI call is mocked: nothing here reaches DeepSeek.
 *
 * Every safety test below fails if its check is removed: the rule check of the generated recipe, the single
 * regeneration with the rule restated, the blocked state, unknown composition failing closed, and the dish coming
 * from the shared eligibility entry point.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish } from "../../../engine/eligibility/test-fixtures";
import type { Dish, UserRules } from "../../../engine/types";
import { placeIndex } from "../../places/places";
import type { AiRequest, AiResult } from "../run";
import { matchesSchema } from "../schema";
import {
  RECIPE_INSTRUCTIONS,
  RECIPE_RETRY_INSTRUCTIONS,
  RECIPE_SCHEMA,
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

/** A recipe that passes every rule used in these tests (unless an ingredient or step is swapped in). */
function recipe(overrides: { ingredients?: string[]; steps?: string[]; tip?: string; serveWith?: string } = {}): RecipeOutput {
  const names = overrides.ingredients ?? ["olive oil", "onion", "chickpeas", "parsley"];
  const parts = ["base", "base", "star", "finish"] as const;
  return {
    totalMin: 40,
    handsOnMin: 15,
    difficulty: "Easy",
    servings: 2,
    tweaks: ["Toned to Medium · 1 chili instead of 3"],
    ingredients: names.map((name, i) => ({
      part: parts[Math.min(i, parts.length - 1)],
      name,
      amount: 200,
      unit: "g",
      usAmount: 7,
      usUnit: "oz",
    })),
    steps: (overrides.steps ?? ["Soften the onion in the oil.", "Add the chickpeas and simmer."]).map((text, i) => ({
      text,
      minutes: 5 + i,
      cue: "until glossy",
    })),
    tip: overrides.tip ?? "Mash a few chickpeas to thicken the sauce.",
    serveWith: overrides.serveWith ?? "Steamed rice",
  };
}

const ok = (data: RecipeOutput): AiResult<RecipeOutput> => ({ ok: true, outcome: "ok", data });

let ai: ReturnType<typeof vi.fn<RecipeDeps["ai"]>>;
let events: { name: string; props: Record<string, unknown> }[];
let rules: UserRules;
let eligible: Dish[];
let configured: boolean;

function deps(overrides: Partial<RecipeDeps> = {}): RecipeDeps {
  return {
    userId: async () => USER,
    eligibleDish: async (_userId, dishId) => {
      const dish = eligible.find((d) => d.dishId === dishId);
      return dish ? { dish, rules } : null;
    },
    places: async () => PLACES,
    configured: () => configured,
    ai,
    logEvent: async (_userId, name, props) => {
      events.push({ name, props });
    },
    ...overrides,
  };
}

beforeEach(() => {
  events = [];
  rules = NO_RULES;
  eligible = [DISH];
  configured = true;
  ai = vi.fn<RecipeDeps["ai"]>(async () => ok(recipe()));
});

const ruleChecks = () => events.filter((e) => e.name === "recipe_rule_check").map((e) => e.props);

describe("schema (AC-08-05, AC-08-15)", () => {
  it("accepts a full recipe", () => {
    expect(matchesSchema(RECIPE_SCHEMA, recipe())).toBe(true);
  });

  it("refuses a recipe without ingredients, steps or quantities", () => {
    expect(matchesSchema(RECIPE_SCHEMA, { ...recipe(), ingredients: [] })).toBe(false);
    expect(matchesSchema(RECIPE_SCHEMA, { ...recipe(), steps: [] })).toBe(false);
    const noUs: Partial<RecipeOutput["ingredients"][number]> = { ...recipe().ingredients[0] };
    delete noUs.usAmount;
    expect(matchesSchema(RECIPE_SCHEMA, { ...recipe(), ingredients: [noUs] })).toBe(false);
    expect(matchesSchema(RECIPE_SCHEMA, { ...recipe(), ingredients: [{ ...recipe().ingredients[0], part: "garnish" }] })).toBe(false);
  });

  it("allows 'to taste' quantities (null amounts)", () => {
    const r = recipe();
    expect(matchesSchema(RECIPE_SCHEMA, { ...r, ingredients: [{ ...r.ingredients[0], amount: null, usAmount: null }] })).toBe(true);
  });
});

describe("a recipe that fits the rules", () => {
  it("is returned after one AI call and logged as pass", async () => {
    rules = { ...NO_RULES, dietary: ["fish_free"] };
    const answer = await buildRecipe(USER, DISH.dishId, deps());
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(answer.dish).toEqual({ dishId: DISH.dishId, name: "Test stew" });
    expect(answer.recipe.ingredients.map((i) => i.name)).toEqual(["olive oil", "onion", "chickpeas", "parsley"]);
    expect(answer.recipe.steps).toHaveLength(2);
    expect(ai).toHaveBeenCalledTimes(1);
    expect(ruleChecks()).toEqual([{ dish_id: DISH.dishId, result: "pass", rules_hit: [] }]);
  });

  it("sends the dish facts, the rule names, skips and heat; never the user id (AC-08-04)", async () => {
    rules = { ...NO_RULES, dietary: ["shellfish_free", "vegetarian"], skipTerms: ["cilantro"], heat: "mild" };
    await buildRecipe(USER, DISH.dishId, deps());
    const request = ai.mock.calls[0][0];
    expect(request.kind).toBe("recipe");
    expect(request.instructions).toBe(RECIPE_INSTRUCTIONS);
    expect(request.context.ruleNames).toEqual(["Vegetarian", "Shellfish", "Skip: cilantro"]);
    expect(request.context.dishes?.[0]).toMatchObject({ name: "Test stew", place: "Testland", heatLimit: "Mild" });
    expect(JSON.stringify(request)).not.toContain(USER);
    // Per user and dish (and rules): the cache key carries the dish and the rules, never the user id.
    expect(request.cache?.key).toMatchObject({ dishId: DISH.dishId });
  });

  it("marks ingredients that commonly hide an allergen with Check the label (AC-08-16)", async () => {
    rules = { ...NO_RULES, dietary: ["fish_free"] };
    ai.mockResolvedValue(ok(recipe({ ingredients: ["olive oil", "red curry paste", "chickpeas"] })));
    const answer = await buildRecipe(USER, DISH.dishId, deps());
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(answer.recipe.ingredients.map((i) => [i.name, i.checkLabel])).toEqual([
      ["olive oil", false],
      ["red curry paste", true],
      ["chickpeas", false],
    ]);
  });
});

describe("rule check with one regeneration and the blocked state (AC-07-19) [safety]", () => {
  it("regenerates once with the rule restated when the first recipe breaks a rule", async () => {
    rules = { ...NO_RULES, dietary: ["fish_free"] };
    ai.mockResolvedValueOnce(ok(recipe({ ingredients: ["fish sauce", "onion"] }))).mockResolvedValueOnce(ok(recipe()));
    const answer = await buildRecipe(USER, DISH.dishId, deps());
    expect(answer.status).toBe("ok");
    expect(ai).toHaveBeenCalledTimes(2);
    const retry = ai.mock.calls[1][0];
    expect(retry.instructions).toBe(RECIPE_RETRY_INSTRUCTIONS);
    expect(retry.context.dishes?.[0]).toMatchObject({ brokenRules: ["Fish"], avoid: ["fish sauce"] });
    // The retry is not cached, so a blocked answer never sticks.
    expect(retry.cache).toBeUndefined();
    expect(ruleChecks()).toEqual([{ dish_id: DISH.dishId, result: "regenerated_pass", rules_hit: ["fish_free"] }]);
  });

  it("returns the failed state, never the recipe, when the regenerated recipe still breaks a rule", async () => {
    rules = { ...NO_RULES, dietary: ["fish_free"] };
    ai.mockResolvedValue(ok(recipe({ ingredients: ["fish sauce", "onion"] })));
    const answer = await buildRecipe(USER, DISH.dishId, deps());
    expect(answer).toEqual({ status: "failed", dish: { dishId: DISH.dishId, name: "Test stew" } });
    expect(JSON.stringify(answer)).not.toContain("fish sauce");
    expect(ai).toHaveBeenCalledTimes(2);
    expect(ruleChecks()).toEqual([{ dish_id: DISH.dishId, result: "blocked", rules_hit: ["fish_free"] }]);
  });

  it("checks every one of the user's rules, not only the first", async () => {
    rules = { ...NO_RULES, dietary: ["vegetarian", "dairy_free"] };
    ai.mockResolvedValue(ok(recipe({ ingredients: ["onion", "ghee"] })));
    expect((await buildRecipe(USER, DISH.dishId, deps())).status).toBe("failed");
  });

  it("checks the steps, tip and Serve with too", async () => {
    rules = { ...NO_RULES, dietary: ["peanut_free"] };
    for (const bad of [
      recipe({ steps: ["Fry the onion in peanut oil."] }),
      recipe({ tip: "A spoon of peanut butter rounds it off." }),
      recipe({ serveWith: "Roasted peanuts" }),
    ]) {
      ai.mockReset();
      ai.mockResolvedValue(ok(bad));
      expect((await buildRecipe(USER, DISH.dishId, deps())).status).toBe("failed");
    }
  });

  it("treats a skip term like a rule", async () => {
    rules = { ...NO_RULES, skipTerms: ["cilantro"] };
    ai.mockResolvedValueOnce(ok(recipe({ ingredients: ["onion", "coriander leaf"] }))).mockResolvedValueOnce(ok(recipe()));
    expect((await buildRecipe(USER, DISH.dishId, deps())).status).toBe("ok");
    expect(ai.mock.calls[1][0].context.dishes?.[0]).toMatchObject({ brokenRules: ["Skip: cilantro"] });
    // The skip term is the user's own free text: the event says only "skip".
    expect(ruleChecks()[0]).toEqual({ dish_id: DISH.dishId, result: "regenerated_pass", rules_hit: ["skip"] });
  });

  it("fails closed on unknown composition (an ingredient the lexicon cannot read)", async () => {
    rules = { ...NO_RULES, dietary: ["fish_free"] };
    ai.mockResolvedValue(ok(recipe({ ingredients: ["onion", "\u9b5a\u9732"] })));
    const answer = await buildRecipe(USER, DISH.dishId, deps());
    expect(answer.status).toBe("failed");
    expect(ruleChecks()).toEqual([{ dish_id: DISH.dishId, result: "blocked", rules_hit: ["unknown"] }]);
  });

  it("re-checks a cached recipe like a fresh one", async () => {
    // runAiCall answers from the cache with the same shape; the check does not trust it more.
    rules = { ...NO_RULES, dietary: ["soy_free"] };
    ai.mockResolvedValue(ok(recipe({ ingredients: ["soy sauce", "onion"] })));
    expect((await buildRecipe(USER, DISH.dishId, deps())).status).toBe("failed");
  });
});

describe("eligibility, failures and unavailability", () => {
  it("never writes a recipe for a dish the eligibility entry point does not hand out (AC-07-17)", async () => {
    eligible = [];
    const answer = await buildRecipe(USER, DISH.dishId, deps());
    expect(answer).toEqual({ status: "not_eligible" });
    expect(ai).not.toHaveBeenCalled();
  });

  it("shows the failed state for schema-invalid output, without a retry (AC-08-05, AC-08-20)", async () => {
    ai.mockResolvedValue({ ok: false, outcome: "invalid", data: recipe() });
    const answer = await buildRecipe(USER, DISH.dishId, deps());
    expect(answer.status).toBe("failed");
    expect(ai).toHaveBeenCalledTimes(1);
    expect(ruleChecks()).toEqual([]);
  });

  it.each(["timeout", "error"] as const)("shows the failed state on %s", async (outcome) => {
    ai.mockResolvedValue({ ok: false, outcome, data: recipe() });
    expect((await buildRecipe(USER, DISH.dishId, deps())).status).toBe("failed");
  });

  it("is unavailable when the user is over the recipe limit (AC-08-02, AC-08-20)", async () => {
    ai.mockResolvedValue({ ok: false, outcome: "rate_limited", data: recipe() });
    const answer = await buildRecipe(USER, DISH.dishId, deps());
    expect(answer).toEqual({ status: "unavailable", reason: "rate_limited", dish: { dishId: DISH.dishId, name: "Test stew" } });
    expect(events).toContainEqual({ name: "recipe_unavailable", props: { dish_id: DISH.dishId, reason: "rate_limited" } });
  });

  it("is unavailable, without an AI call, when recipes are not configured", async () => {
    configured = false;
    const answer = await buildRecipe(USER, DISH.dishId, deps());
    expect(answer).toMatchObject({ status: "unavailable", reason: "not_configured" });
    expect(ai).not.toHaveBeenCalled();
    expect(events).toContainEqual({ name: "recipe_unavailable", props: { dish_id: DISH.dishId, reason: "not_configured" } });
  });

  it("logs recipe_opened when the screen opens, not on Try again", async () => {
    await buildRecipe(USER, DISH.dishId, deps(), { opened: true });
    await buildRecipe(USER, DISH.dishId, deps(), { opened: false });
    expect(events.filter((e) => e.name === "recipe_opened")).toEqual([{ name: "recipe_opened", props: { dish_id: DISH.dishId } }]);
  });
});

describe("POST /api/recipe", () => {
  const post = (body: unknown) =>
    new Request("http://localhost/api/recipe", { method: "POST", body: JSON.stringify(body) });

  it("401 when signed out", async () => {
    const res = await recipeResponse(post({ dishId: DISH.dishId }), deps({ userId: async () => null }));
    expect(res.status).toBe(401);
  });

  it("400 for a bad body", async () => {
    for (const body of [{}, { dishId: "" }, { dishId: 5 }, { dishId: "x".repeat(101) }]) {
      expect((await recipeResponse(post(body), deps())).status).toBe(400);
    }
  });

  it("404 for a dish that is not eligible", async () => {
    eligible = [];
    expect((await recipeResponse(post({ dishId: DISH.dishId }), deps())).status).toBe(404);
  });

  it("200 with the recipe, no-store", async () => {
    const res = await recipeResponse(post({ dishId: DISH.dishId, opened: true }), deps());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ status: "ok", dish: { name: "Test stew" } });
  });

  it("503 without internals when the user's data cannot be read", async () => {
    const res = await recipeResponse(
      post({ dishId: DISH.dishId }),
      deps({
        eligibleDish: async () => {
          throw new Error("db password=secret");
        },
      }),
    );
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("secret");
  });
});

/** The request type the deps receive, so a wrong call shape fails type checking here too. */
export type _RecipeRequest = AiRequest<RecipeOutput>;
