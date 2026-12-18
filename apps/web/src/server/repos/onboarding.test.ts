/**
 * Issue #32: the pure half of the onboarding repository (input checks and value mapping). The database half is in
 * tests/db/onboarding-repo.test.ts, which needs the local Supabase stack.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import { DIETARY_RULES, FLAVOUR_DIMENSIONS, type FlavourVector } from "../../engine/types";
import {
  checkCustomDish,
  heatFromRow,
  heatToRow,
  normalizeSkipTerm,
  OnboardingInputError,
  rulesFromRow,
  rulesToRow,
} from "./onboarding";

describe("rules", () => {
  it("stores exactly the selected rules, all 13 columns written (AC-01-18)", () => {
    const row = rulesToRow(["vegan", "peanut_free"]);
    expect(Object.keys(row).sort()).toEqual([...DIETARY_RULES].sort());
    expect(Object.entries(row).filter(([, on]) => on).map(([rule]) => rule)).toEqual(["vegan", "peanut_free"]);
  });

  it("reads back the true columns in DIETARY_RULES order; no row means no rules", () => {
    expect(rulesFromRow({ ...rulesToRow([]), sesame_free: true, halal: true })).toEqual(["halal", "sesame_free"]);
    expect(rulesFromRow(null)).toEqual([]);
  });

  it("refuses an unknown rule instead of dropping it", () => {
    expect(() => rulesToRow(["no_raw_fish" as never])).toThrow(OnboardingInputError);
  });
});

describe("heat", () => {
  it("stores the heat level and numbing setting as their 0-based indexes", () => {
    expect(heatToRow({ heat: "medium", numbing: "a_little" })).toEqual({ level: 2, numbing: 1 });
    expect(heatToRow({ heat: "extra_hot", numbing: "bring_the_tingle" })).toEqual({ level: 4, numbing: 2 });
  });

  it("reads back the names and when the heat level last changed", () => {
    expect(heatFromRow({ level: 0, numbing: 0, heat_changed_at: "2026-12-18T07:00:00+00:00" })).toEqual({
      heat: "not_spicy",
      numbing: "no_numbing",
      heatChangedAt: "2026-12-18T07:00:00.000Z",
    });
  });

  it("fails closed: no row or an out-of-range value reads as the strictest setting", () => {
    const strictest = { heat: "not_spicy", numbing: "no_numbing", heatChangedAt: null };
    expect(heatFromRow(null)).toEqual(strictest);
    expect(heatFromRow({ level: 9, numbing: 7, heat_changed_at: null })).toEqual(strictest);
  });

  it("refuses an unknown heat level", () => {
    expect(() => heatToRow({ heat: "volcanic" as never, numbing: "a_little" })).toThrow(OnboardingInputError);
  });
});

describe("normalizeSkipTerm", () => {
  it("trims, collapses spaces and lower-cases", () => {
    expect(normalizeSkipTerm("  Bell   Pepper ")).toBe("bell pepper");
    expect(normalizeSkipTerm("Crème fraîche")).toBe("crème fraîche");
    expect(normalizeSkipTerm("Xiāngcài")).toBe("xiāngcài");
  });

  it.each(["", "   ", "a,b", 'say "cheese"', "(onion)", "x".repeat(61)])("refuses %j", (term) => {
    expect(() => normalizeSkipTerm(term)).toThrow(OnboardingInputError);
  });
});

describe("checkCustomDish", () => {
  const flavour = Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.5])) as FlavourVector;
  const dish = {
    name: "Grandma's lu rou fan",
    flavourGrammar: { base: [], body: [{ ingredient: "pork belly", prominence: 0.9, drives: ["richness"] }], accent: [] },
    flavour,
  } as const;

  it("accepts a complete estimate", () => {
    expect(() => checkCustomDish(dish)).not.toThrow();
  });

  it("refuses a flavour estimate with a missing or out-of-range dimension", () => {
    const missing = Object.fromEntries(Object.entries(flavour).filter(([dim]) => dim !== "sweet"));
    expect(() => checkCustomDish({ ...dish, flavour: missing as FlavourVector })).toThrow(OnboardingInputError);
    expect(() => checkCustomDish({ ...dish, flavour: { ...flavour, umami: 1.2 } })).toThrow(OnboardingInputError);
  });

  it("refuses a grammar without its three tiers", () => {
    expect(() => checkCustomDish({ ...dish, flavourGrammar: { body: [] } as never })).toThrow(OnboardingInputError);
  });
});
