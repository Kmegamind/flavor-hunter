import { describe, expect, it } from "vitest";

import { SHOWN_BAND_DIMENSIONS } from "../../engine/bands/bands";
import { BANNED_TERMS } from "../../engine/templates/wording";
import { CHANGE_LINE_TEMPLATES } from "../../engine/templates/change-lines";
import type { FlavourDimension } from "../../engine/types";
import { BAND_WORDS, BANDS_HELP_TEXT, bandLabel, scaleWord } from "./wording";

describe("band wording (AC-05-05, AC-05-08)", () => {
  it("names the six rows with the end labels of AC-05-05", () => {
    const rows = SHOWN_BAND_DIMENSIONS.map((d) => [BAND_WORDS[d]!.name, BAND_WORDS[d]!.ends.join(" - ")]);
    expect(rows).toEqual([
      ["Heat", "mild - hot"],
      ["Sour", "gentle - puckery"],
      ["Sweet", "barely - very"],
      ["Umami", "light - deep"],
      ["Richness", "light - rich"],
      ["Funk", "clean - funky"],
    ]);
  });

  it("has words for every dimension that can carry ranking weight", () => {
    for (const d of Object.keys(CHANGE_LINE_TEMPLATES) as FlavourDimension[]) {
      expect(BAND_WORDS[d], d).toBeDefined();
    }
  });

  it("reads the AC-05-08 example word for word", () => {
    expect(bandLabel("chili_heat", { low: 0.1, high: 0.5, sweetSpot: 0.45, uncertain: true }, false)).toBe(
      "Heat: you enjoy mild to medium, sweet spot is medium. Still learning.",
    );
  });

  it("says one word when both edges fall in the same third, and says Changed", () => {
    expect(bandLabel("chili_heat", { low: 0.4, high: 0.6, sweetSpot: 0.5, uncertain: false }, true)).toBe(
      "Heat: you enjoy medium, sweet spot is medium. Changed.",
    );
  });

  it("maps the 0-1 scale to three words, no numbers", () => {
    expect([0, 0.33, 0.34, 0.66, 0.67, 1].map((v) => scaleWord("chili_heat", v))).toEqual([
      "mild",
      "mild",
      "medium",
      "medium",
      "hot",
      "hot",
    ]);
  });

  it("never uses a banned term or a digit", () => {
    const texts = [
      BANDS_HELP_TEXT,
      ...Object.values(BAND_WORDS).flatMap((w) => [w!.name, ...w!.ends, ...w!.scale]),
    ];
    for (const text of texts) {
      expect(text).not.toMatch(/\d/);
      for (const banned of BANNED_TERMS) expect(text.toLowerCase(), text).not.toMatch(banned);
    }
  });

  it("explains the bands with the exact AC-05-10 copy", () => {
    expect(BANDS_HELP_TEXT).toBe(
      "The shaded band is your comfort zone — dishes inside it are ones you're likely to enjoy. The dot is your sweet spot. To change it, tell us how dishes taste to you — tap Too spicy or Not for me on any pick.",
    );
  });
});
