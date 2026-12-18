import "server-only";

import { TAG_DIMENSIONS, type TagDimension } from "../../engine/templates/identity-tags";
import type { FlavourVector } from "../../engine/types";

/**
 * Up to 3 plain flavour words for a dish (AC-01-11; DESIGN 5.6 "Flavour word tag"). Only the dimensions trusted at
 * full resolution can name a dish (the same set as the identity tags): serving temperature and bitter are off the
 * vector, hardness and elasticity are coarse-only. A dimension needs at least MIN_WORD_VALUE to be named, so a mild
 * dish may show fewer than 3 words. Pure and deterministic; ties keep the fixed dimension order.
 *
 * THE WORD LIST BELOW IS FOR OWNER REVIEW (one word per dimension).
 */
export const FLAVOUR_WORDS: Readonly<Record<TagDimension, string>> = {
  sweet: "Sweet",
  salty: "Salty",
  sour_citrus: "Tangy",
  sour_ferment: "Pickled",
  umami: "Savory",
  richness: "Rich",
  chili_heat: "Spicy",
  warm_earthy_spice: "Warm-spiced",
  herbaceous_green: "Herby",
  allium_pungent: "Garlicky",
  fracturability: "Crunchy",
  adhesiveness_viscosity: "Saucy",
  funky_ferment: "Fermented",
};

/** The lowest value (0-1) a dimension needs before it names the dish. */
export const MIN_WORD_VALUE = 0.5;
export const MAX_WORDS = 3;

export function flavourWords(flavour: FlavourVector): string[] {
  return TAG_DIMENSIONS.map((d, order) => ({ d, order, v: flavour[d] }))
    .filter(({ v }) => typeof v === "number" && v >= MIN_WORD_VALUE)
    .sort((a, b) => b.v - a.v || a.order - b.order)
    .slice(0, MAX_WORDS)
    .map(({ d }) => FLAVOUR_WORDS[d]);
}
