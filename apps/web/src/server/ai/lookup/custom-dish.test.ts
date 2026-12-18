/**
 * Issue #53, AC-07-20 [safety] and AC-08-08: a custom dish (an AI-looked-up favourite) carries all 13 dietary
 * statuses `unknown`, and the shared eligibility function rejects it for every user, whatever their rules.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { eligible } from "../../../engine/eligibility/eligibility";
import { DIETARY_RULES, FLAVOUR_DIMENSIONS, HEAT_LEVELS, NUMBING_SETTINGS, type UserRules } from "../../../engine/types";
import type { CustomDish } from "../../repos/onboarding";
import { customDishAsDish } from "./custom-dish";

const STORED: CustomDish = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Grandma's lu rou fan",
  nativeName: "\u6ef7\u8089\u98ef" /* lu rou fan, escaped: committed text is English-only */,
  nativeLanguage: "zh-Hant",
  countryCode: "TW",
  description: "Braised pork belly over rice.",
  flavourGrammar: {
    base: [{ ingredient: "soy sauce", prominence: 0.6, drives: ["salty", "umami"] }],
    body: [{ ingredient: "pork belly", prominence: 0.9, drives: ["richness"] }],
    accent: [{ ingredient: "pickled mustard greens", prominence: 0.3, drives: ["sour_ferment"], optional: true }],
  },
  // A bland estimate: every limit (heat, numbing) would let it through, so only the custom-dish rule can stop it.
  flavour: Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0])) as CustomDish["flavour"],
  source: "llm_lookup",
  createdAt: "2026-12-18T10:00:00.000Z",
};

function rulesFor(mask: number): UserRules {
  return {
    dietary: DIETARY_RULES.filter((_, i) => mask & (1 << i)),
    heat: HEAT_LEVELS[HEAT_LEVELS.length - 1],
    numbing: NUMBING_SETTINGS[NUMBING_SETTINGS.length - 1],
    skipTerms: [],
    notForMe: [],
  };
}

describe("customDishAsDish", () => {
  const dish = customDishAsDish(STORED);

  it("marks the dish as an llm_lookup custom dish with all 13 dietary statuses unknown", () => {
    expect(dish.source).toBe("llm_lookup");
    expect(Object.keys(dish.dietary).sort()).toEqual([...DIETARY_RULES].sort());
    for (const rule of DIETARY_RULES) expect(dish.dietary[rule]).toBe("unknown");
  });

  it("keeps the 17-dimension estimate and the ingredients as the taste signal", () => {
    expect(dish.dishId).toBe(`custom:${STORED.id}`);
    expect(dish.flavour).toEqual(STORED.flavour);
    expect(dish.flavourGrammar).toEqual(STORED.flavourGrammar);
    expect(dish.canonicalName).toBe(STORED.name);
  });

  it("never claims statuses even when the stored record carries extra fields", () => {
    const tampered = { ...STORED, dietary: Object.fromEntries(DIETARY_RULES.map((r) => [r, "compatible"])) };
    const converted = customDishAsDish(tampered as CustomDish);
    for (const rule of DIETARY_RULES) expect(converted.dietary[rule]).toBe("unknown");
  });

  it("is rejected by eligible() for every one of the 2^13 rule sets, including no rules (AC-07-20)", () => {
    let accepted = 0;
    for (let mask = 0; mask < 1 << DIETARY_RULES.length; mask++) {
      const result = eligible(dish, rulesFor(mask));
      if (result.ok) accepted++;
      expect(result.excludedBy).toContainEqual({ reason: "custom_dish" });
    }
    expect(accepted).toBe(0);
  });
});
