// Issue #101: servings rescale quantities locally, without an AI call (AC-08-18).
import { describe, expect, it } from "vitest";

import { formatMetric, formatUs, quantityText, scaleAmount } from "./scale";

const ing = (amount: number | null, unit: string, usAmount: number | null, usUnit: string) => ({ amount, unit, usAmount, usUnit });

describe("rescaling 2 -> 4 -> 3 servings (AC-08-18)", () => {
  const rice = ing(200, "g", 7, "oz");
  const sauce = ing(30, "ml", 2, "tbsp");
  const eggs = ing(2, "", 2, "");
  const cream = ing(240, "ml", 1, "cup");

  it("is unchanged at the written servings", () => {
    expect(quantityText(rice, 2, 2)).toBe("200 g · 7 oz");
    expect(quantityText(sauce, 2, 2)).toBe("30 ml · 2 tbsp");
  });

  it("doubles for 4", () => {
    expect(quantityText(rice, 2, 4)).toBe("400 g · 14 oz");
    expect(quantityText(sauce, 2, 4)).toBe("60 ml · 4 tbsp");
    expect(quantityText(eggs, 2, 4)).toBe("4");
    expect(quantityText(cream, 2, 4)).toBe("480 ml · 2 cup");
  });

  it("goes to 1.5x for 3, with kitchen fractions in US units", () => {
    expect(quantityText(rice, 2, 3)).toBe("300 g · 10 ½ oz");
    expect(quantityText(sauce, 2, 3)).toBe("45 ml · 3 tbsp");
    expect(quantityText(eggs, 2, 3)).toBe("3");
    expect(quantityText(cream, 2, 3)).toBe("360 ml · 1 ½ cup");
  });

  it("keeps 'to taste' without a number", () => {
    expect(quantityText(ing(null, "", null, ""), 2, 4)).toBe("to taste");
  });
});

describe("formatting", () => {
  it("rounds metric to what a kitchen scale shows", () => {
    expect(formatMetric(7.5, "g")).toBe("7.5 g");
    expect(formatMetric(13.3, "g")).toBe("13 g");
    expect(formatMetric(333.3, "g")).toBe("335 g");
    expect(formatMetric(1500, "g")).toBe("1.5 kg");
    expect(formatMetric(1500, "ml")).toBe("1.5 l");
  });

  it("uses quarter and third fractions for US units and counts", () => {
    expect(formatUs(0.25, "tsp")).toBe("¼ tsp");
    expect(formatUs(0.33, "cup")).toBe("⅓ cup");
    expect(formatUs(2.75, "tbsp")).toBe("2 ¾ tbsp");
    expect(formatUs(1.5, "")).toBe("1 ½");
    expect(formatUs(0.05, "tsp")).toBe("a pinch");
  });

  it("scales by the ratio of servings", () => {
    expect(scaleAmount(200, 2, 3)).toBe(300);
    expect(scaleAmount(null, 2, 3)).toBeNull();
  });
});
