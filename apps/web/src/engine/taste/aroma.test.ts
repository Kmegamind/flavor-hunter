// Issue #245 (coordinator brief, spec-gap sweep): the aroma slot of AC-12-13 as rewritten 2026-12-24. aroma = the
// top AROMA_SOURCES_MAX flavour sources with strength >= AROMA_SOURCE_MIN, from the 11 aroma families only (never
// numbing, marine, fermented_bean, pickled or pungent_funk), ties broken alphabetically by family name.
//
// Interface asked for, from the taste index: AROMA_FAMILIES (the 11 names) and aromaOf(flavour_sources) -> string[]
// (highest first). The overlap rule "two dishes match on aroma when they share a source" is NOT tested here: it changes
// the #242 score expectations (score.test.ts), so it belongs with the similarity.ts change of the sweep (tests.md).
import { describe, expect, it } from "vitest";

import { TASTE_CONSTANTS as K } from "../config/taste-constants";
import { AROMA_FAMILIES, aromaOf } from "./index";

const ELEVEN = [
  "citrusy",
  "fruity",
  "herbal",
  "roasted_smoky",
  "spicy_warm",
  "nutty",
  "mushroom",
  "caramel",
  "cheesy",
  "dairy_cream",
  "coconut",
];

describe("aroma slot (AC-12-13)", () => {
  it("preconditions: AROMA_SOURCES_MAX 2, AROMA_SOURCE_MIN 0.3", () => {
    expect([K.AROMA_SOURCES_MAX, K.AROMA_SOURCE_MIN]).toEqual([2, 0.3]);
  });

  it("AROMA_FAMILIES are the 11 families of AC-12-13", () => {
    expect([...AROMA_FAMILIES].sort()).toEqual([...ELEVEN].sort());
  });

  it("takes the top AROMA_SOURCES_MAX sources, highest first", () => {
    expect(aromaOf({ citrusy: 0.8, herbal: 0.6, nutty: 0.5 })).toEqual(["citrusy", "herbal"]);
    expect(aromaOf({ nutty: 0.5, herbal: 0.9 })).toEqual(["herbal", "nutty"]);
  });

  it("never uses numbing, marine, fermented_bean, pickled or pungent_funk, however strong", () => {
    expect(aromaOf({ numbing: 0.9, marine: 0.9, fermented_bean: 0.9, pickled: 0.9, pungent_funk: 0.9, citrusy: 0.4 })).toEqual(["citrusy"]);
  });

  it("a source exactly at AROMA_SOURCE_MIN counts; just below does not", () => {
    expect(aromaOf({ herbal: K.AROMA_SOURCE_MIN, citrusy: K.AROMA_SOURCE_MIN - 0.05 })).toEqual(["herbal"]);
  });

  it("ties break alphabetically by family name", () => {
    expect(aromaOf({ nutty: 0.5, herbal: 0.5, caramel: 0.5 })).toEqual(["caramel", "herbal"]);
    expect(aromaOf({ herbal: 0.7, nutty: 0.5, coconut: 0.5 })).toEqual(["herbal", "coconut"]);
  });

  it("no source at or above the floor: an empty aroma", () => {
    expect(aromaOf({})).toEqual([]);
    expect(aromaOf({ citrusy: 0.2, numbing: 0.8 })).toEqual([]);
  });
});
