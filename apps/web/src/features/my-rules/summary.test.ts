/** Issue #89, AC-05-13 and AC-05-16: the My rules summary row's short form, and which changes loosen the rules. */
import { describe, expect, it } from "vitest";

import { NO_RULES_SUMMARY, isLoosening, summarizeRules, type MyRulesSettings } from "./summary";

const base: MyRulesSettings = { rules: [], skipTerms: [], heat: "medium", numbing: "a_little" };

describe("summarizeRules (AC-05-13)", () => {
  it("reads like the PRD example: heat, then rules, then skips", () => {
    expect(summarizeRules({ ...base, rules: ["peanut_free"], skipTerms: ["cilantro"] })).toBe(
      "Medium heat · No peanuts · Skip cilantro",
    );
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
    ).toBe("Not spicy · No numbing · Vegan · No dairy · No sesame");
  });

  it("names each heat level without doubling the word", () => {
    const first = (heat: MyRulesSettings["heat"]) => summarizeRules({ ...base, heat, rules: ["halal"] }).split(" · ")[0];
    expect((["not_spicy", "mild", "medium", "hot", "extra_hot"] as const).map(first)).toEqual([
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
