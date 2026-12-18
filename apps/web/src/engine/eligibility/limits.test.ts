// Tests for personal limits in eligibility (issue #38, docs/features/07-dietary-safety.md AC-07-10..13).
// Safety model: every limit fails closed. Missing or invalid data hides the dish, it never lets it through.
import { describe, expect, it } from "vitest";

import { FLAVOUR_DIMENSIONS, HEAT_LEVELS, type Dish, type GrammarIngredient, type HeatLevel, type UserRules } from "../types";
import { eligible, summarizeEligibility } from "./eligibility";
import { HEAT_CEILINGS, HEAT_LIMITS, HEAT_TOLERANCE, checkLimits } from "./limits";
import { loadSeedCatalog, makeDish, makeRules } from "./test-fixtures";

const ZERO = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0]));

function withHeat(chiliHeat: number): Dish {
  return makeDish({ flavour: { ...ZERO, chili_heat: chiliHeat } as Dish["flavour"] });
}

function withIngredient(ingredient: Partial<GrammarIngredient> & { ingredient: string }, tier: "base" | "body" | "accent" = "base"): Dish {
  const item: GrammarIngredient = { prominence: 0.6, drives: [], ...ingredient };
  return makeDish({
    flavourGrammar: { base: [], body: [{ ingredient: "rice", prominence: 1, drives: [] }], accent: [], [tier]: tier === "body" ? [{ ingredient: "rice", prominence: 1, drives: [] }, item] : [item] },
  });
}

function rules(overrides: Partial<UserRules>): UserRules {
  return { ...makeRules(), ...overrides };
}

describe("heat ceiling (AC-07-10)", () => {
  it("ceilings and tolerance are the spec values", () => {
    expect(HEAT_CEILINGS).toEqual({ not_spicy: 0.12, mild: 0.35, medium: 0.6, hot: 0.82, extra_hot: 1.0 });
    expect(HEAT_TOLERANCE).toBe(0.03);
    expect(HEAT_LIMITS).toEqual({ not_spicy: 0.15, mild: 0.38, medium: 0.63, hot: 0.85, extra_hot: 1.03 });
  });

  it.each(HEAT_LEVELS)("%s: eligible at the ceiling and at ceiling + tolerance, hidden just above", (level) => {
    const limit = HEAT_LIMITS[level];
    expect(eligible(withHeat(HEAT_CEILINGS[level]), rules({ heat: level })).ok).toBe(true);
    expect(eligible(withHeat(limit), rules({ heat: level })).ok).toBe(true);
    const above = eligible(withHeat(limit + 0.001), rules({ heat: level }));
    expect(above.ok).toBe(false);
    expect(above.excludedBy).toEqual([{ reason: "heat", level, limit, chiliHeat: limit + 0.001 }]);
  });

  it("a dish with no heat is fine at every level", () => {
    for (const level of HEAT_LEVELS) expect(eligible(withHeat(0), rules({ heat: level })).ok).toBe(true);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -0.1, undefined as unknown as number])(
    "fails closed when chili heat is %s",
    (chiliHeat) => {
      expect(eligible(withHeat(chiliHeat), rules({ heat: "extra_hot" })).ok).toBe(false);
    },
  );

  it("an unrecognised heat level is treated as Not spicy (strictest)", () => {
    const r = rules({ heat: "volcanic" as HeatLevel });
    expect(eligible(withHeat(0.1), r).ok).toBe(true);
    expect(eligible(withHeat(0.2), r).ok).toBe(false);
  });
});

describe("numbing (AC-07-11)", () => {
  const strong = withIngredient({ ingredient: "sichuan peppercorns", prominence: 0.6 });
  const minor = withIngredient({ ingredient: "sansho pepper", prominence: 0.2 }, "accent");
  const optional = withIngredient({ ingredient: "timur (sichuan pepper)", prominence: 0.2, optional: true }, "accent");
  const none = makeDish();

  it("No numbing hides any dish with a non-optional numbing ingredient", () => {
    for (const dish of [strong, minor]) {
      const result = eligible(dish, rules({ numbing: "no_numbing" }));
      expect(result.ok).toBe(false);
      expect(result.excludedBy[0]).toMatchObject({ reason: "numbing", setting: "no_numbing" });
    }
  });

  it("No numbing keeps a dish whose numbing ingredient is optional, with a Skip note", () => {
    const result = eligible(optional, rules({ numbing: "no_numbing" }));
    expect(result.ok).toBe(true);
    expect(result.notes).toEqual([{ limit: "numbing", ingredient: "timur (sichuan pepper)", text: "Skip the timur (sichuan pepper)." }]);
  });

  it("A little hides only strongly numbing dishes (level 2)", () => {
    const r = rules({ numbing: "a_little" });
    expect(eligible(strong, r).ok).toBe(false);
    expect(eligible(minor, r).ok).toBe(true);
    expect(eligible(optional, r).ok).toBe(true);
    expect(eligible(optional, r).notes).toEqual([]);
  });

  it("a body-tier numbing ingredient is strong at any prominence", () => {
    const body = withIngredient({ ingredient: "jambu leaves", prominence: 0.1 }, "body");
    expect(checkLimits(body, rules({ numbing: "a_little" })).excludedBy).toHaveLength(1);
  });

  it("Bring the tingle applies no numbing limit", () => {
    for (const dish of [strong, minor, optional]) {
      const result = eligible(dish, rules({ numbing: "bring_the_tingle" }));
      expect(result.ok).toBe(true);
      expect(result.notes).toEqual([]);
    }
  });

  it("dishes with no numbing ingredient pass every setting", () => {
    for (const numbing of ["no_numbing", "a_little", "bring_the_tingle"] as const) {
      expect(eligible(none, rules({ numbing })).ok).toBe(true);
    }
  });

  it("the stored numbing level is respected even when the grammar shows nothing (fail closed)", () => {
    const stored2 = makeDish({ numbingLevel: 2 });
    const stored1 = makeDish({ numbingLevel: 1 });
    expect(eligible(stored2, rules({ numbing: "a_little" })).ok).toBe(false);
    expect(eligible(stored1, rules({ numbing: "no_numbing" })).ok).toBe(false);
    expect(eligible(stored1, rules({ numbing: "a_little" })).ok).toBe(true);
  });

  it("an invalid stored numbing level counts as strong (fail closed)", () => {
    const bad = makeDish({ numbingLevel: 7 as unknown as 2 });
    expect(eligible(bad, rules({ numbing: "a_little" })).ok).toBe(false);
  });

  it("a numbing term in the dish name or hidden-ingredient risks hides it under No numbing", () => {
    expect(eligible(makeDish({ canonicalName: "Mala tofu" }), rules({ numbing: "no_numbing" })).ok).toBe(false);
    expect(eligible(makeDish({ hiddenIngredientRisks: "Chili oil may contain Sichuan pepper" }), rules({ numbing: "no_numbing" })).ok).toBe(false);
  });

  it("an unrecognised numbing setting is treated as No numbing (strictest)", () => {
    expect(eligible(minor, rules({ numbing: "zero" as UserRules["numbing"] })).ok).toBe(false);
  });
});

describe("skip terms (AC-07-12)", () => {
  it("cilantro hides a dish with non-optional coriander leaf (a listed synonym)", () => {
    const dish = withIngredient({ ingredient: "chopped coriander leaves" }, "accent");
    const result = eligible(dish, rules({ skipTerms: ["cilantro"] }));
    expect(result.ok).toBe(false);
    expect(result.excludedBy).toEqual([{ reason: "skip", term: "cilantro", ingredient: "chopped coriander leaves", where: "grammar" }]);
  });

  it("an optional match keeps the dish with a Skip note", () => {
    const dish = withIngredient({ ingredient: "fresh coriander", optional: true, prominence: 0.1 }, "accent");
    const result = eligible(dish, rules({ skipTerms: ["Cilantro"] }));
    expect(result.ok).toBe(true);
    expect(result.notes).toEqual([{ limit: "skip", ingredient: "fresh coriander", text: "Skip the fresh coriander." }]);
  });

  it("one note per ingredient even when two skip terms match it", () => {
    const dish = withIngredient({ ingredient: "spring onion and cilantro", optional: true }, "accent");
    expect(eligible(dish, rules({ skipTerms: ["cilantro", "scallion"] })).notes).toHaveLength(1);
  });

  it("a term without synonyms matches itself, plurals included", () => {
    const dish = withIngredient({ ingredient: "black olives" }, "accent");
    expect(eligible(dish, rules({ skipTerms: ["olive"] })).ok).toBe(false);
    expect(eligible(dish, rules({ skipTerms: ["oliver"] })).ok).toBe(true);
  });

  it("a skip term in the dish name or hidden-ingredient risks hides the dish", () => {
    expect(eligible(makeDish({ canonicalName: "Lamb kofta" }), rules({ skipTerms: ["mutton"] })).ok).toBe(false);
    expect(eligible(makeDish({ hiddenIngredientRisks: "Curry paste may contain shrimp" }), rules({ skipTerms: ["prawn"] })).ok).toBe(false);
  });

  it("a name match that is only the optional ingredient keeps the dish with a note", () => {
    const dish = makeDish({
      canonicalName: "Noodles with cilantro",
      flavourGrammar: { base: [], body: [{ ingredient: "noodles", prominence: 1, drives: [] }], accent: [{ ingredient: "cilantro", prominence: 0.1, drives: [], optional: true }] },
    });
    const result = eligible(dish, rules({ skipTerms: ["cilantro"] }));
    expect(result.ok).toBe(true);
    expect(result.notes).toEqual([{ limit: "skip", ingredient: "cilantro", text: "Skip the cilantro." }]);
  });

  it("blank skip terms are ignored", () => {
    expect(eligible(makeDish(), rules({ skipTerms: ["", "   "] })).ok).toBe(true);
  });
});

describe("Not for me (AC-07-13)", () => {
  it("a dish marked Not for me is ineligible", () => {
    const result = eligible(makeDish({ dishId: "X/ref" }), rules({ notForMe: ["X/ref"] }));
    expect(result.ok).toBe(false);
    expect(result.excludedBy).toEqual([{ reason: "not_for_me" }]);
  });

  it("is eligible again once the mark is undone", () => {
    expect(eligible(makeDish({ dishId: "X/ref" }), rules({ notForMe: [] })).ok).toBe(true);
  });

  it("only the marked dish is hidden, not other variants of the concept", () => {
    expect(eligible(makeDish({ dishId: "X/other", conceptId: "X" }), rules({ notForMe: ["X/ref"] })).ok).toBe(true);
  });
});

describe("personal limits combine with dietary rules", () => {
  it("every reason is reported and notes are dropped when the dish is excluded", () => {
    const dish = makeDish({
      dishId: "D/ref",
      dietary: { vegetarian: "omit_on_request", peanut_free: "unknown" },
      flavour: { ...ZERO, chili_heat: 0.9 } as Dish["flavour"],
    });
    const result = eligible(dish, rules({ dietary: ["vegetarian", "peanut_free"], heat: "mild", notForMe: ["D/ref"] }));
    expect(result.ok).toBe(false);
    expect(result.notes).toEqual([]);
    expect(result.excludedBy.map((e) => e.reason)).toEqual(["rule", "heat", "not_for_me"]);
  });

  it("dietary and limit notes appear together on an eligible dish", () => {
    const dish = makeDish({
      dietary: { vegetarian: "omit_on_request" },
      flavourGrammar: { base: [], body: [{ ingredient: "noodles", prominence: 1, drives: [] }], accent: [{ ingredient: "cilantro", prominence: 0.1, drives: [], optional: true }] },
    });
    const result = eligible(dish, rules({ dietary: ["vegetarian"], skipTerms: ["cilantro"] }));
    expect(result.ok).toBe(true);
    expect(result.notes).toEqual([
      { rule: "vegetarian", text: "Ask for it without the meat." },
      { limit: "skip", ingredient: "cilantro", text: "Skip the cilantro." },
    ]);
  });

  it("summarizeEligibility counts heat, numbing, skip and Not for me exclusions", () => {
    const results = [
      eligible(withHeat(0.9), rules({ heat: "mild" })),
      eligible(withIngredient({ ingredient: "sichuan pepper" }), rules({ numbing: "no_numbing" })),
      eligible(withIngredient({ ingredient: "cilantro" }), rules({ skipTerms: ["cilantro"] })),
      eligible(makeDish({ dishId: "N" }), rules({ notForMe: ["N"] })),
      eligible(makeDish(), rules({})),
    ];
    const summary = summarizeEligibility(results);
    expect(summary.nEligible).toBe(1);
    expect(summary.excludedBy).toEqual({ heat: 1, numbing: 1, skip: 1, not_for_me: 1 });
  });
});

describe("real seed catalog: zero limit violations (AC-07-23 subset)", () => {
  const catalog = loadSeedCatalog();
  const grammarOf = (d: Dish) => [...d.flavourGrammar.base, ...d.flavourGrammar.body, ...d.flavourGrammar.accent];

  it.each(HEAT_LEVELS)("%s: no eligible dish is above the ceiling + tolerance", (level: HeatLevel) => {
    const shown = catalog.filter((d) => eligible(d, rules({ heat: level })).ok);
    expect(shown.filter((d) => d.flavour.chili_heat > HEAT_CEILINGS[level] + HEAT_TOLERANCE + 1e-9)).toEqual([]);
    expect(shown.length).toBeGreaterThan(0);
  });

  it("No numbing: no eligible dish has a non-optional Sichuan pepper, timur, sansho, jambu or mala ingredient", () => {
    // Independent oracle: a plain regex over the raw ingredient text, not the lexicon.
    const numbing = /sichuan|szechuan|timur|sansho|jambu|\bmala\b|huajiao/i;
    const hidden = catalog.filter((d) => grammarOf(d).some((i) => !i.optional && numbing.test(i.ingredient)));
    expect(hidden.length).toBe(21);
    for (const dish of hidden) expect(eligible(dish, rules({ numbing: "no_numbing" })).ok).toBe(false);
  });

  it("Skip cilantro: no eligible dish has non-optional cilantro or coriander leaf", () => {
    const cilantro = /cilantro|coriander lea|fresh coriander|chinese parsley/i;
    const r = rules({ skipTerms: ["cilantro"] });
    const violations = catalog.filter((d) => eligible(d, r).ok && grammarOf(d).some((i) => !i.optional && cilantro.test(i.ingredient)));
    expect(violations).toEqual([]);
  });

  it("default limits (Extra hot, Bring the tingle, no skips) hide nothing, so the dietary results are unchanged", () => {
    expect(catalog.filter((d) => !eligible(d, makeRules()).ok)).toEqual([]);
  });
});
