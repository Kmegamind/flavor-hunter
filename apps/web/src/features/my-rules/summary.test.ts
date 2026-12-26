/** Issue #89, AC-05-13 and AC-05-16: the My rules summary row's short form, and which changes loosen the rules. */
import { describe, expect, it } from "vitest";

import { NO_RULES_SUMMARY, isLoosening, summarizeRules, type MyRulesSettings } from "./summary";

const base: MyRulesSettings = { rules: [], skipTerms: [], heat: "medium", numbing: "a_little" };

describe("summarizeRules (AC-05-13)", () => {
  // Issue #253: AC-05-13 rewritten 2026-12-24 (owner decision; the order of AC-05-29, DESIGN 6.8 row 2): safety
  // first, diet and allergies, then ingredients the user doesn't eat, spice level last.
  it("reads like the AC-05-13 example: diet and allergies, then skips, heat last", () => {
    expect(summarizeRules({ ...base, rules: ["vegetarian", "peanut_free"], skipTerms: ["cilantro"] })).toBe(
      "Vegetarian · No peanuts · Skip cilantro · Medium heat",
    );
    expect(summarizeRules({ ...base, rules: ["peanut_free"], skipTerms: ["cilantro"] })).toBe(
      "No peanuts · Skip cilantro · Medium heat",
    );
  });

  it("puts heat and No numbing (the spice part) after every rule and skip", () => {
    const parts = summarizeRules({ rules: ["halal"], skipTerms: ["cilantro"], heat: "mild", numbing: "no_numbing" }).split(" · ");
    expect(parts.slice(0, 2)).toEqual(["Halal", "Skip cilantro"]);
    expect([...parts.slice(2)].sort()).toEqual(["Mild heat", "No numbing"].sort());
  });

  it('says "No rules set" when there are no dietary rules and no skips', () => {
    expect(NO_RULES_SUMMARY).toBe("No rules set");
    expect(summarizeRules(base)).toBe(NO_RULES_SUMMARY);
    expect(summarizeRules(null)).toBe(NO_RULES_SUMMARY);
  });

  it("uses the diet tag words in rule order and adds No numbing only when it is set", () => {
    expect(
      summarizeRules({
        rules: ["vegan", "dairy_free", "sesame_free"],
        skipTerms: [],
        heat: "not_spicy",
        numbing: "no_numbing",
      }),
    ).toMatch(/^Vegan · No dairy · No sesame · /);
    expect(summarizeRules({ rules: ["vegan"], skipTerms: [], heat: "medium", numbing: "a_little" })).not.toContain("numbing");
  });

  it("names each heat level without doubling the word", () => {
    const heatPart = (heat: MyRulesSettings["heat"]) => summarizeRules({ ...base, heat, rules: ["halal"] }).split(" · ").at(-1);
    expect((["not_spicy", "mild", "medium", "hot", "extra_hot"] as const).map(heatPart)).toEqual([
      "Not spicy",
      "Mild heat",
      "Medium heat",
      "Hot",
      "Extra hot",
    ]);
  });

  it('never uses the word "free" (decision 2026-12-19)', () => {
    const all = summarizeRules({
      ...base,
      rules: [
        "peanut_free",
        "tree_nut_free",
        "shellfish_free",
        "fish_free",
        "dairy_free",
        "egg_free",
        "gluten_free",
        "soy_free",
        "sesame_free",
        "pork_free",
      ],
    });
    expect(all.toLowerCase()).not.toContain("free");
  });
});

describe("isLoosening (AC-05-16)", () => {
  it("is true when a rule or skip is removed, heat is raised or numbing is relaxed", () => {
    expect(isLoosening({ ...base, rules: ["vegan"] }, base)).toBe(true);
    expect(isLoosening({ ...base, skipTerms: ["cilantro"] }, base)).toBe(true);
    expect(isLoosening(base, { ...base, heat: "hot" })).toBe(true);
    expect(isLoosening(base, { ...base, numbing: "bring_the_tingle" })).toBe(true);
  });

  it("is false for additions, lower heat, stricter numbing and no change", () => {
    expect(isLoosening(base, { ...base, rules: ["vegan"] })).toBe(false);
    expect(isLoosening(base, { ...base, skipTerms: ["cilantro"] })).toBe(false);
    expect(isLoosening(base, { ...base, heat: "mild" })).toBe(false);
    expect(isLoosening(base, { ...base, numbing: "no_numbing" })).toBe(false);
    expect(isLoosening(base, base)).toBe(false);
  });
});
