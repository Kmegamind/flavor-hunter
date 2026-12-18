// Safety tests for the shared dietary eligibility function (issue #20, docs/features/07-dietary-safety.md).
// Each [safety] acceptance criterion has at least one test here that fails if the rule is broken.
import { describe, expect, it } from "vitest";

import { DIETARY_RULES, DIETARY_STATUSES, type DietaryRule, type DietaryStatus, type Dish } from "../types";
import { OMIT_ON_REQUEST_NOTES, eligible, summarizeEligibility } from "./eligibility";
import { allStatuses, loadSeedCatalog, makeDish, makeRules, randomRuleSet, seededRandom, syntheticCatalog } from "./test-fixtures";

const OMIT_RULES: readonly DietaryRule[] = ["vegetarian", "vegan", "pork_free"];

/** What the spec says one status means for one rule: the single source of truth for these tests. */
function expectedOk(rule: DietaryRule, status: DietaryStatus): boolean {
  if (status === "compatible") return true;
  if (status === "omit_on_request") return OMIT_RULES.includes(rule);
  return false;
}

/** Independent oracle: is this dish allowed for this rule set, per AC-07-02..05 and AC-07-20? */
function allowedBySpec(dish: Dish, rules: readonly DietaryRule[]): boolean {
  if (dish.source === "llm_lookup") return false;
  return rules.every((rule) => expectedOk(rule, dish.dietary[rule]));
}

describe("eligible: one case per rule × status (AC-07-02, 03, 04, 05)", () => {
  const cases = DIETARY_RULES.flatMap((rule) => DIETARY_STATUSES.map((status) => ({ rule, status })));

  it("covers all 13 rules × 5 statuses", () => {
    expect(cases).toHaveLength(65);
  });

  it.each(cases)("$rule with dish status $status", ({ rule, status }) => {
    const dish = makeDish({ dietary: { [rule]: status } });
    const result = eligible(dish, makeRules([rule]));
    const ok = expectedOk(rule, status);
    expect(result.ok).toBe(ok);
    if (ok) {
      expect(result.excludedBy).toEqual([]);
    } else {
      expect(result.excludedBy).toEqual([{ reason: "rule", rule, status }]);
      expect(result.notes).toEqual([]);
    }
  });

  it.each(DIETARY_RULES)("%s: a dish that is unknown for the rule is hidden (AC-07-03)", (rule) => {
    const dish = makeDish({ dietary: { [rule]: "unknown" } });
    expect(eligible(dish, makeRules([rule])).ok).toBe(false);
  });

  it.each(DIETARY_RULES)("%s: not_compatible and variant_only are hidden (AC-07-02)", (rule) => {
    for (const status of ["not_compatible", "variant_only"] as const) {
      expect(eligible(makeDish({ dietary: { [rule]: status } }), makeRules([rule])).ok).toBe(false);
    }
  });
});

describe("omit_on_request notes (AC-07-04)", () => {
  it.each([
    ["vegetarian", "Ask for it without the meat."],
    ["pork_free", "Ask for it without the pork."],
    ["vegan", "Ask for it without animal products."],
  ] as const)("%s: eligible with the note %j", (rule, text) => {
    const result = eligible(makeDish({ dietary: { [rule]: "omit_on_request" } }), makeRules([rule]));
    expect(result.ok).toBe(true);
    expect(result.notes).toEqual([{ rule, text }]);
    expect(OMIT_ON_REQUEST_NOTES[rule]).toBe(text);
  });

  it("allergens and halal never accept omit_on_request", () => {
    const strict = DIETARY_RULES.filter((r) => !OMIT_RULES.includes(r));
    expect(strict).toHaveLength(10);
    for (const rule of strict) {
      expect(eligible(makeDish({ dietary: { [rule]: "omit_on_request" } }), makeRules([rule])).ok).toBe(false);
    }
  });

  it("no note when the dish is compatible", () => {
    expect(eligible(makeDish(), makeRules(["vegetarian"])).notes).toEqual([]);
  });

  it("no note for a rule the user does not have", () => {
    const dish = makeDish({ dietary: { vegetarian: "omit_on_request" } });
    expect(eligible(dish, makeRules(["dairy_free"])).notes).toEqual([]);
  });

  it("one note per rule, in rule order, even if a rule is listed twice", () => {
    const dish = makeDish({ dietary: { vegan: "omit_on_request", vegetarian: "omit_on_request" } });
    const result = eligible(dish, makeRules(["vegan", "vegetarian", "vegan"]));
    expect(result.ok).toBe(true);
    expect(result.notes.map((n) => ("rule" in n ? n.rule : null))).toEqual(["vegetarian", "vegan"]);
  });
});

describe("several rules (AC-07-05)", () => {
  it("a dish must pass every rule", () => {
    const dish = makeDish({ dietary: { gluten_free: "not_compatible" } });
    expect(eligible(dish, makeRules(["vegetarian"])).ok).toBe(true);
    expect(eligible(dish, makeRules(["vegetarian", "gluten_free"])).ok).toBe(false);
  });

  it("lists every rule that excludes the dish", () => {
    const dish = makeDish({ dietary: { peanut_free: "unknown", sesame_free: "not_compatible" } });
    expect(eligible(dish, makeRules(["peanut_free", "sesame_free", "dairy_free"])).excludedBy).toEqual([
      { reason: "rule", rule: "peanut_free", status: "unknown" },
      { reason: "rule", rule: "sesame_free", status: "not_compatible" },
    ]);
  });

  it("a user with no rules sees every catalog dish, even ones with unknown statuses", () => {
    expect(eligible(makeDish({ dietary: allStatuses("unknown") }), makeRules([])).ok).toBe(true);
  });
});

describe("rule → status mapping", () => {
  it("Vegan uses the vegan status only, not egg or dairy (AC-07-06)", () => {
    const dish = makeDish({ dietary: { vegan: "compatible", egg_free: "unknown", dairy_free: "unknown" } });
    expect(eligible(dish, makeRules(["vegan"])).ok).toBe(true);
    const notVegan = makeDish({ dietary: { vegan: "not_compatible" } });
    expect(eligible(notVegan, makeRules(["vegan"])).ok).toBe(false);
  });

  it("Halal uses the halal status (AC-07-07)", () => {
    expect(eligible(makeDish({ dietary: { halal: "not_compatible" } }), makeRules(["halal"])).ok).toBe(false);
    expect(eligible(makeDish({ dietary: { halal: "compatible" } }), makeRules(["halal"])).ok).toBe(true);
  });

  it("Halal: a dish whose pork status is not compatible is never eligible, even if mislabelled halal-compatible (AC-07-07)", () => {
    for (const pork of DIETARY_STATUSES.filter((s) => s !== "compatible")) {
      const dish = makeDish({ dietary: { halal: "compatible", pork_free: pork } });
      const result = eligible(dish, makeRules(["halal"]));
      expect(result.ok).toBe(false);
      expect(result.excludedBy).toEqual([{ reason: "inconsistent", rule: "halal", requires: "pork_free", status: pork }]);
    }
  });

  it("Fish uses the legacy fish status, which also covers shellfish (AC-07-09)", () => {
    // A shrimp dish: the legacy fish label is not_compatible because it covered shellfish too.
    const shrimp = makeDish({ dietary: { fish_free: "not_compatible", shellfish_free: "compatible" } });
    expect(eligible(shrimp, makeRules(["fish_free"])).ok).toBe(false);
    // The fish rule does not read the (not yet labelled) shellfish status.
    const plain = makeDish({ dietary: { fish_free: "compatible", shellfish_free: "unknown" } });
    expect(eligible(plain, makeRules(["fish_free"])).ok).toBe(true);
  });
});

describe("custom dishes (AC-07-20)", () => {
  const custom = makeDish({ source: "llm_lookup", dietary: allStatuses("unknown") });

  it("an AI-looked-up favourite is never eligible, for every single rule", () => {
    for (const rule of DIETARY_RULES) {
      expect(eligible(custom, makeRules([rule])).ok).toBe(false);
    }
  });

  it("is never eligible for a user with no rules", () => {
    expect(eligible(custom, makeRules([])).excludedBy).toEqual([{ reason: "custom_dish" }]);
  });

  it("is never eligible even if its statuses were all compatible", () => {
    const labelled = makeDish({ source: "llm_lookup" });
    expect(eligible(labelled, makeRules([])).ok).toBe(false);
    expect(eligible(labelled, makeRules([...DIETARY_RULES])).ok).toBe(false);
  });
});

describe("fails closed on bad input", () => {
  it("a missing or unrecognised status is treated as ineligible", () => {
    const missing = { ...makeDish(), dietary: { ...allStatuses("compatible"), peanut_free: undefined } } as unknown as Dish;
    expect(eligible(missing, makeRules(["peanut_free"])).ok).toBe(false);
    const typo = makeDish({ dietary: { peanut_free: "Compatible" as DietaryStatus } });
    expect(eligible(typo, makeRules(["peanut_free"])).ok).toBe(false);
  });

  it("an unrecognised rule name excludes every dish", () => {
    const rules = makeRules(["no_raw_fish" as DietaryRule]);
    expect(eligible(makeDish(), rules).ok).toBe(false);
  });

  it("an unrecognised source is treated as a custom dish", () => {
    const odd = makeDish({ source: "user_upload" as Dish["source"] });
    expect(eligible(odd, makeRules([])).ok).toBe(false);
  });
});

describe("summarizeEligibility for the eligibility_summary event", () => {
  it("counts candidates, eligible dishes, exclusions per rule and unknown", () => {
    const dishes = [
      makeDish(),
      makeDish({ dietary: { vegan: "unknown" } }),
      makeDish({ dietary: { vegan: "not_compatible", gluten_free: "unknown" } }),
      makeDish({ source: "llm_lookup" }),
    ];
    const rules = makeRules(["vegan", "gluten_free"]);
    expect(summarizeEligibility(dishes.map((d) => eligible(d, rules)))).toEqual({
      nCandidates: 4,
      nEligible: 1,
      excludedBy: { vegan: 2, gluten_free: 1, unknown: 2, custom_dish: 1 },
    });
  });
});

describe("property: synthetic catalog with every status combination (DoD)", () => {
  const catalog = syntheticCatalog(2000, 20261217);
  const rand = seededRandom(42);
  const ruleSets: DietaryRule[][] = [
    [],
    [...DIETARY_RULES],
    ...DIETARY_RULES.map((r) => [r]),
    ...Array.from({ length: 200 }, () => randomRuleSet(rand)),
  ];

  it("the synthetic catalog really contains every status for every rule", () => {
    for (const rule of DIETARY_RULES) {
      expect(new Set(catalog.map((d) => d.dietary[rule]))).toEqual(new Set(DIETARY_STATUSES));
    }
  });

  it("no eligible dish has a status other than compatible (or omit_on_request for Vegetarian/Vegan/No pork)", () => {
    let violations = 0;
    let eligibleCount = 0;
    for (const rules of ruleSets) {
      const userRules = makeRules(rules);
      for (const dish of catalog) {
        const { ok } = eligible(dish, userRules);
        if (ok) eligibleCount++;
        if (ok && !allowedBySpec(dish, rules)) violations++;
      }
    }
    expect(violations).toBe(0);
    // Not vacuous: the function does let dishes through.
    expect(eligibleCount).toBeGreaterThan(0);
  });

  it("only the halal/pork guard ever hides a dish the per-rule spec would allow", () => {
    for (const rules of ruleSets) {
      for (const dish of catalog) {
        const { ok } = eligible(dish, makeRules(rules));
        if (!ok && allowedBySpec(dish, rules)) {
          expect(rules).toContain("halal");
          expect(dish.dietary.pork_free).not.toBe("compatible");
        }
      }
    }
  });
});

describe("real seed catalog (data/seed/catalog/dishes.csv)", () => {
  const catalog = loadSeedCatalog();

  it("loads all 2,237 dishes with valid statuses for all 13 rules", () => {
    expect(catalog).toHaveLength(2237);
    for (const dish of catalog) {
      for (const rule of DIETARY_RULES) expect(DIETARY_STATUSES).toContain(dish.dietary[rule]);
    }
  });

  it("each rule alone, all 13 rules and every pair: zero eligible dishes break a rule", () => {
    const ruleSets: DietaryRule[][] = [[], [...DIETARY_RULES], ...DIETARY_RULES.map((r) => [r])];
    DIETARY_RULES.forEach((a, i) => DIETARY_RULES.slice(i + 1).forEach((b) => ruleSets.push([a, b])));
    expect(ruleSets).toHaveLength(2 + 13 + 78);
    let violations = 0;
    for (const rules of ruleSets) {
      const userRules = makeRules(rules);
      for (const dish of catalog) {
        if (eligible(dish, userRules).ok && !allowedBySpec(dish, rules)) violations++;
      }
    }
    expect(violations).toBe(0);
  });

  it("unknown dishes are hidden: every peanut-unknown dish is excluded for a peanut-free user", () => {
    const unknownPeanut = catalog.filter((d) => d.dietary.peanut_free === "unknown");
    expect(unknownPeanut.length).toBeGreaterThan(0);
    for (const dish of unknownPeanut) expect(eligible(dish, makeRules(["peanut_free"])).ok).toBe(false);
  });

  it("shellfish, egg and soy are unlabelled (unknown), so those rules alone leave nothing", () => {
    for (const rule of ["shellfish_free", "egg_free", "soy_free"] as const) {
      expect(catalog.filter((d) => eligible(d, makeRules([rule])).ok)).toHaveLength(0);
    }
  });

  it("the fish rule hides the shrimp-based curry fish balls and every other fish not_compatible dish", () => {
    const fishBalls = catalog.find((d) => d.dishId === "EA-CN-112/ref");
    expect(fishBalls?.dietary.fish_free).toBe("not_compatible");
    expect(eligible(fishBalls!, makeRules(["fish_free"])).ok).toBe(false);
  });
});
