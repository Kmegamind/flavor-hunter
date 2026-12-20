// Issue #102: the recipe changes model shared by the Recipe screen and the server (AC-08-17).
import { describe, expect, it } from "vitest";

import {
  ADJUSTMENT_CHIPS,
  MAX_ADJUSTMENTS,
  MAX_CHANGE_TEXT,
  QUICK_CHIPS,
  adjustmentLabel,
  parseAdjustments,
  parseChangeText,
  sameAdjustment,
  type Adjustment,
} from "./adjustments";

describe("quick chips (AC-08-17)", () => {
  it("are the six of the spec, in order", () => {
    expect(QUICK_CHIPS.map((c) => c.label)).toEqual([
      "Original way",
      "Quicker",
      "Vegetarian",
      "Less oil",
      "Air fryer",
      "For 4 people",
    ]);
  });

  it("every chip but Original way is a change that can be applied", () => {
    expect(Object.keys(ADJUSTMENT_CHIPS)).toEqual(["quicker", "vegetarian", "less_oil", "air_fryer", "for_4"]);
    expect(QUICK_CHIPS[0].id).toBe("original");
  });
});

describe("labels", () => {
  it("names a chip by its label and a free-text change by its text", () => {
    expect(adjustmentLabel({ kind: "chip", chip: "less_oil" })).toBe("Less oil");
    expect(adjustmentLabel({ kind: "text", text: "extra garlic" })).toBe("extra garlic");
  });
});

describe("free text", () => {
  it("is trimmed with spaces collapsed; empty or too long is refused", () => {
    expect(parseChangeText("  make it   with tofu ")).toBe("make it with tofu");
    expect(parseChangeText("   ")).toBeNull();
    expect(parseChangeText("x".repeat(MAX_CHANGE_TEXT))).toHaveLength(MAX_CHANGE_TEXT);
    expect(parseChangeText("x".repeat(MAX_CHANGE_TEXT + 1))).toBeNull();
  });
});

describe("parseAdjustments", () => {
  const quicker: Adjustment = { kind: "chip", chip: "quicker" };
  const tofu: Adjustment = { kind: "text", text: "with tofu" };

  it("accepts a valid list and an empty one", () => {
    expect(parseAdjustments([quicker, tofu])).toEqual([quicker, tofu]);
    expect(parseAdjustments([])).toEqual([]);
  });

  it("normalises free text", () => {
    expect(parseAdjustments([{ kind: "text", text: " with  tofu " }])).toEqual([tofu]);
  });

  it("refuses unknown chips, Original way, bad text, duplicates, extra keys and too many", () => {
    for (const bad of [
      "quicker",
      [{ kind: "chip", chip: "deep_fried" }],
      [{ kind: "chip", chip: "original" }],
      [{ kind: "text", text: "" }],
      [{ kind: "text", text: "x".repeat(MAX_CHANGE_TEXT + 1) }],
      [{ kind: "text", text: 4 }],
      [quicker, quicker],
      [tofu, { kind: "text", text: "With tofu " }],
      [{ ...quicker, extra: 1 }],
      Array.from({ length: MAX_ADJUSTMENTS + 1 }, (_, i) => ({ kind: "text", text: `change ${i}` })),
    ]) {
      expect(parseAdjustments(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("compares changes by kind and value, ignoring case for text", () => {
    expect(sameAdjustment(quicker, { kind: "chip", chip: "quicker" })).toBe(true);
    expect(sameAdjustment(tofu, { kind: "text", text: "With Tofu" })).toBe(true);
    expect(sameAdjustment(quicker, tofu)).toBe(false);
  });
});
