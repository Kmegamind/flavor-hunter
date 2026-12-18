/**
 * Issue #56 (AC-01-11): a favourites row shows up to 3 plain flavour words for the dish.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { BANNED_TERMS } from "../../engine/templates/wording";
import { FLAVOUR_DIMENSIONS, type FlavourDimension, type FlavourVector } from "../../engine/types";
import { FLAVOUR_WORDS, flavourWords, MIN_WORD_VALUE } from "./flavour-words";

const flat = (over: Partial<Record<FlavourDimension, number>> = {}): FlavourVector =>
  ({ ...Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, 0.1])), ...over }) as FlavourVector;

describe("flavourWords", () => {
  it("names the three strongest trusted dimensions, strongest first", () => {
    expect(flavourWords(flat({ sour_citrus: 0.9, allium_pungent: 0.7, salty: 0.8, umami: 0.6 }))).toEqual([
      "Tangy",
      "Salty",
      "Garlicky",
    ]);
  });

  it("leaves out weak dimensions, so a mild dish can have fewer than 3 words", () => {
    expect(flavourWords(flat({ richness: 0.6, sweet: MIN_WORD_VALUE - 0.01 }))).toEqual(["Rich"]);
    expect(flavourWords(flat())).toEqual([]);
  });

  it("never uses dimensions off the vector or coarse-only (serving temperature, bitter, hardness, elasticity)", () => {
    expect(flavourWords(flat({ serving_temp: 1, bitter: 1, hardness: 1, elasticity: 1 }))).toEqual([]);
  });

  it("breaks ties in the fixed dimension order", () => {
    expect(flavourWords(flat({ funky_ferment: 0.7, sweet: 0.7 }))).toEqual(["Sweet", "Fermented"]);
  });

  it("uses plain food words only (product rule 7)", () => {
    for (const word of Object.values(FLAVOUR_WORDS)) {
      for (const banned of BANNED_TERMS) expect(word.toLowerCase()).not.toMatch(banned);
    }
  });
});
