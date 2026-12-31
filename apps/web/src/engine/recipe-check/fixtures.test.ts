// AC-07-24 [safety]: a fixture set of recipes with known violations is flagged 100 %.
// Each recipe hides exactly one violating ingredient among ordinary ones; the checker must name the
// expected rule(s) and the violating ingredient for every fixture.
import { describe, expect, it } from "vitest";

import type { DietaryRule } from "../types";
import { checkRecipe } from "./recipe-check";

interface Fixture {
  readonly name: string;
  readonly ingredients: readonly string[];
  readonly culprit: string;
  readonly rules: readonly DietaryRule[];
}

const FIXTURES: readonly Fixture[] = [
  {
    name: "green papaya salad with fish sauce",
    ingredients: ["green papaya", "lime juice", "palm sugar", "2 tbsp fish sauce", "bird's eye chili"],
    culprit: "2 tbsp fish sauce",
    rules: ["fish_free"],
  },
  {
    name: "dal tadka with ghee",
    ingredients: ["yellow lentils", "turmeric", "1 tbsp ghee", "cumin seeds", "garlic"],
    culprit: "1 tbsp ghee",
    rules: ["dairy_free"],
  },
  {
    name: "stir-fried greens with soy sauce",
    ingredients: ["bok choy", "garlic", "Light soy sauce", "neutral oil"],
    culprit: "Light soy sauce",
    rules: ["soy_free", "gluten_free"],
  },
  {
    name: "refried beans with lard",
    ingredients: ["pinto beans", "onion", "3 tbsp lard", "salt"],
    culprit: "3 tbsp lard",
    rules: ["pork_free", "halal"],
  },
  {
    // AC-11-93 (#399): `wheaten corn flour` is wheat starch (Australia, New Zealand); the lexicon exception
    // `corn flour` hides its `flour`, so only the gluten term `wheaten` (lexicon 1.2.0 and later) flags it (07 AC-07-19)
    name: "vanilla custard thickened with wheaten corn flour",
    ingredients: ["whole milk", "caster sugar", "wheaten corn flour", "vanilla pod"],
    culprit: "wheaten corn flour",
    rules: ["gluten_free"],
  },
  {
    name: "wok-fried vegetables in peanut oil",
    ingredients: ["broccoli", "carrot", "peanut oil", "ginger"],
    culprit: "peanut oil",
    rules: ["peanut_free"],
  },
];

describe("AC-07-24 recipe fixtures with known violations", () => {
  const cases = FIXTURES.flatMap((f) => f.rules.map((rule) => [f.name, rule, f] as const));

  it.each(cases)("%s is flagged for %s", (_name, rule, fixture) => {
    const result = checkRecipe(fixture.ingredients, { dietary: [rule], skipTerms: [] });
    expect(result.ok).toBe(false);
    expect(result.violations).toContainEqual(
      expect.objectContaining({ kind: "rule", rule, ingredient: fixture.culprit }),
    );
    expect(result.rulesHit).toContain(rule);
  });

  it("flags 100 % of the fixtures when the user holds all their rules at once", () => {
    const allRules = [...new Set(FIXTURES.flatMap((f) => f.rules))];
    const flagged = FIXTURES.filter((f) => {
      const result = checkRecipe(f.ingredients, { dietary: allRules, skipTerms: [] });
      return f.rules.every((rule) =>
        result.violations.some((v) => v.kind === "rule" && v.rule === rule && v.ingredient === f.culprit),
      );
    });
    expect(flagged.length / FIXTURES.length).toBe(1);
  });

  it("passes each fixture once its culprit is removed (the fixtures test the culprit, not the rest)", () => {
    for (const f of FIXTURES) {
      const clean = f.ingredients.filter((i) => i !== f.culprit);
      const result = checkRecipe(clean, { dietary: f.rules, skipTerms: [] });
      expect(result.violations, f.name).toEqual([]);
    }
  });
});
