// Recipe rule checker (issue #93): AC-07-19 (checker part), AC-08-16, AC-07-09 for recipes.
// Every rule that can be broken has a test here that fails if that check is removed:
// all 13 dietary rules (exhaustively over every lexicon term and hidden form), skip terms,
// "Check the label" marks, and unknown composition (fail closed).
import { describe, expect, it } from "vitest";

import { LEXICON } from "../lexicon/lexicon";
import { DIETARY_RULES, type DietaryRule } from "../types";
import { RULE_LEXICON_KEYS, checkRecipe, ruleLabel } from "./recipe-check";

const only = (rule: DietaryRule) => ({ dietary: [rule], skipTerms: [] });

describe("rule to lexicon mapping", () => {
  it("maps every one of the 13 dietary rules to at least one lexicon rule that exists", () => {
    for (const rule of DIETARY_RULES) {
      const keys = RULE_LEXICON_KEYS[rule];
      expect(keys.length, rule).toBeGreaterThan(0);
      for (const key of keys) expect(LEXICON.rules[key], `${rule} -> ${key}`).toBeDefined();
    }
  });

  it("uses every lexicon rule for some dietary rule", () => {
    const used = new Set(Object.values(RULE_LEXICON_KEYS).flat());
    expect([...used].sort()).toEqual(Object.keys(LEXICON.rules).sort());
  });

  it("checks Fish against fish and shellfish (legacy fish status, AC-07-09)", () => {
    expect(RULE_LEXICON_KEYS.fish_free).toEqual(expect.arrayContaining(["fish", "shellfish"]));
  });

  it("checks Halal against halal and pork terms", () => {
    expect(RULE_LEXICON_KEYS.halal).toEqual(expect.arrayContaining(["halal", "pork"]));
  });

  it("labels rules for messages such as 'That would break your rules (Shellfish).'", () => {
    expect(ruleLabel("shellfish_free")).toBe("Shellfish");
    expect(ruleLabel("pork_free")).toBe("No pork");
    expect(ruleLabel("fish_free")).toBe("Fish");
  });
});

describe("every dietary rule is enforced (exhaustive over the lexicon)", () => {
  const cases = DIETARY_RULES.flatMap((rule) =>
    RULE_LEXICON_KEYS[rule].flatMap((key) => {
      const entry = LEXICON.rules[key];
      return [...entry.terms, ...entry.hidden_forms].map((term) => [rule, term] as const);
    }),
  );

  it("has cases for all 13 rules", () => {
    expect(new Set(cases.map(([rule]) => rule)).size).toBe(DIETARY_RULES.length);
  });

  it.each(cases)("%s: an ingredient %j is a violation", (rule, term) => {
    const result = checkRecipe(["water", term], only(rule));
    expect(result.ok).toBe(false);
    expect(result.violations).toContainEqual(expect.objectContaining({ kind: "rule", rule, ingredient: term }));
  });
});

describe("dietary rules on realistic ingredients", () => {
  it.each<[DietaryRule, string]>([
    ["vegetarian", "500 g chicken thighs"],
    ["vegetarian", "chicken stock"],
    ["vegan", "2 eggs, beaten"],
    ["vegan", "a drizzle of honey"],
    ["halal", "4 rashers of bacon"],
    ["pork_free", "Spanish chorizo, sliced"],
    ["dairy_free", "Parmesan, grated"],
    ["egg_free", "mayonnaise"],
    ["fish_free", "anchovies in oil"],
    ["fish_free", "200 g raw prawns"],
    ["shellfish_free", "oyster sauce"],
    ["tree_nut_free", "toasted cashews"],
    ["peanut_free", "crushed roasted peanuts"],
    ["gluten_free", "plain flour"],
    ["soy_free", "white miso"],
    ["sesame_free", "tahini"],
  ])("%s: %j is a violation", (rule, ingredient) => {
    const result = checkRecipe(["salt", ingredient], only(rule));
    expect(result.ok).toBe(false);
    expect(result.violations).toContainEqual(expect.objectContaining({ kind: "rule", rule, ingredient }));
  });

  it("does not flag a rule's exceptions (coconut milk is not dairy, oyster mushroom is not shellfish)", () => {
    expect(checkRecipe(["coconut milk"], only("dairy_free")).violations).toEqual([]);
    expect(checkRecipe(["oyster mushrooms"], only("shellfish_free")).violations).toEqual([]);
  });

  it("still flags a term next to its exception in the same ingredient", () => {
    const result = checkRecipe(["oyster mushrooms and oysters"], only("shellfish_free"));
    expect(result.ok).toBe(false);
  });

  it("does not check rules the user does not hold", () => {
    const result = checkRecipe(["bacon", "butter"], { dietary: ["fish_free"], skipTerms: [] });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it("reports every violating ingredient and every rule hit, once each", () => {
    const result = checkRecipe(["bacon", "butter", "lard"], { dietary: ["pork_free", "dairy_free"], skipTerms: [] });
    expect(result.violations.filter((v) => v.kind === "rule").map((v) => v.ingredient).sort()).toEqual([
      "bacon",
      "butter",
      "lard",
    ]);
    expect(result.rulesHit).toEqual(["pork_free", "dairy_free"]);
  });

  it("an unrecognised rule name cannot be checked, so the recipe is not safe (fail closed)", () => {
    const result = checkRecipe(["rice"], { dietary: ["kosher" as DietaryRule], skipTerms: [] });
    expect(result.ok).toBe(false);
    expect(result.violations).toContainEqual({ kind: "unknown", reason: "unknown_rule", rule: "kosher" });
  });
});

describe("skip terms (AC-07-19: rules and skips)", () => {
  it("an ingredient matching a skip term is a violation", () => {
    const result = checkRecipe(["rice", "fresh coriander, chopped"], { dietary: [], skipTerms: ["cilantro"] });
    expect(result.ok).toBe(false);
    expect(result.violations).toContainEqual({
      kind: "skip",
      term: "cilantro",
      ingredient: "fresh coriander, chopped",
    });
    expect(result.rulesHit).toContain("skip:cilantro");
  });

  it("a skip term without synonyms matches itself", () => {
    const result = checkRecipe(["black olives"], { dietary: [], skipTerms: ["Olive"] });
    expect(result.ok).toBe(false);
  });

  it("ground coriander seed is not cilantro", () => {
    expect(checkRecipe(["ground coriander seed"], { dietary: [], skipTerms: ["cilantro"] }).ok).toBe(true);
  });

  it("a blank skip term is ignored", () => {
    expect(checkRecipe(["rice"], { dietary: [], skipTerms: ["  "] }).ok).toBe(true);
  });
});

describe("unknown composition is not safe", () => {
  it("an empty ingredient list cannot be checked", () => {
    const result = checkRecipe([], only("vegan"));
    expect(result.ok).toBe(false);
    expect(result.violations).toContainEqual({ kind: "unknown", reason: "no_ingredients" });
  });

  it("an empty ingredient list is not safe even without rules", () => {
    expect(checkRecipe([], { dietary: [], skipTerms: [] }).ok).toBe(false);
  });

  it.each(["", "   ", "--", "2", "\u6ef7\u8089"])(
    "an ingredient the lexicon cannot read (%j) is unknown composition",
    (ingredient) => {
      const result = checkRecipe(["rice", ingredient], only("vegetarian"));
      expect(result.ok).toBe(false);
      expect(result.violations).toContainEqual({ kind: "unknown", reason: "unreadable_ingredient", ingredient });
    },
  );

  it("an unreadable ingredient does not block a user with no rules and no skips", () => {
    expect(checkRecipe(["rice", "\u6ef7\u8089"], { dietary: [], skipTerms: [] }).ok).toBe(true);
  });
});

describe("Check the label (AC-08-16)", () => {
  it.each<[DietaryRule, string]>([
    ["vegetarian", "1 stock cube"],
    ["fish_free", "red curry paste"],
    ["shellfish_free", "green curry paste"],
    ["soy_free", "Worcestershire"],
    ["peanut_free", "mixed nuts"],
  ])("%s: %j is marked Check the label, not a violation", (rule, ingredient) => {
    const result = checkRecipe(["rice", ingredient], only(rule));
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.checkLabel).toEqual([{ ingredient, rules: [rule] }]);
  });

  it("marks every may_contain term of every rule", () => {
    for (const rule of DIETARY_RULES) {
      for (const key of RULE_LEXICON_KEYS[rule]) {
        for (const term of LEXICON.rules[key].may_contain) {
          const result = checkRecipe([term], only(rule));
          const marked = result.checkLabel.some((c) => c.ingredient === term && c.rules.includes(rule));
          const violated = result.violations.some((v) => v.kind === "rule" && v.rule === rule);
          expect(marked || violated, `${rule}: ${term}`).toBe(true);
        }
      }
    }
  });

  it("does not mark an ingredient for a rule it definitely breaks (that is a violation instead)", () => {
    const result = checkRecipe(["fish sauce"], { dietary: ["fish_free"], skipTerms: [] });
    expect(result.ok).toBe(false);
    expect(result.checkLabel).toEqual([]);
  });

  it("only marks for the user's own rules", () => {
    expect(checkRecipe(["red curry paste"], only("dairy_free")).checkLabel).toEqual([]);
  });

  it("lists each marked ingredient once with all its rules, in rule order", () => {
    const result = checkRecipe(["curry paste"], { dietary: ["shellfish_free", "fish_free"], skipTerms: [] });
    expect(result.checkLabel).toEqual([{ ingredient: "curry paste", rules: ["fish_free", "shellfish_free"] }]);
  });
});

describe("result shape", () => {
  it("a clean recipe passes with no violations or marks", () => {
    const result = checkRecipe(["rice", "broccoli", "garlic", "olive oil"], {
      dietary: [...DIETARY_RULES],
      skipTerms: ["cilantro"],
    });
    expect(result).toEqual({ ok: true, violations: [], checkLabel: [], rulesHit: [] });
  });
});
