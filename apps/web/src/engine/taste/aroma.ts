// The aroma slot (AC-12-13 as rewritten 2026-12-24): the strongest aroma families among a dish's flavour sources.
import { TASTE_CONSTANTS as K, type SlotName } from "../config/taste-constants";
import type { TasteDish } from "./types";

/**
 * The 11 aroma families (AC-12-13; owner answer 2026-12-24: pickled and pungent_funk are not aromas). The other
 * flavour sources (numbing, marine, fermented_bean, pickled, pungent_funk) never enter the aroma slot.
 */
export const AROMA_FAMILIES: readonly string[] = Object.freeze([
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
]);

const AROMA_SET: ReadonlySet<string> = new Set(AROMA_FAMILIES);

export function isAromaFamily(source: string): boolean {
  return AROMA_SET.has(source);
}

/**
 * The aroma of a dish: the top AROMA_SOURCES_MAX aroma families with strength >= AROMA_SOURCE_MIN, highest first,
 * ties broken alphabetically by family name. Empty when no family reaches the floor.
 */
export function aromaOf(flavourSources: Readonly<Record<string, number>>): string[] {
  return Object.entries(flavourSources)
    .filter(([family, strength]) => AROMA_SET.has(family) && strength >= K.AROMA_SOURCE_MIN)
    .sort(([fa, a], [fb, b]) => b - a || (fa < fb ? -1 : fa > fb ? 1 : 0))
    .slice(0, K.AROMA_SOURCES_MAX)
    .map(([family]) => family);
}

/**
 * The values a dish has on a slot (AC-12-13). The aroma slot is a set: aromaOf(flavour_sources), possibly empty (the
 * stored `slots.aroma` string is not read). Every other slot has exactly one value.
 */
export function slotValues(d: TasteDish, s: SlotName): readonly string[] {
  return s === "aroma" ? aromaOf(d.flavour_sources ?? {}) : [d.slots[s]];
}
