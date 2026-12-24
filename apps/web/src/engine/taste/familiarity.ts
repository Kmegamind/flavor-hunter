// The personal P(eaten) adjustment (AC-12-06, AC-12-07) and its cap (P_CAP).
import { TASTE_CONSTANTS as K } from "../config/taste-constants";
import type { CountryEatenAdjustment, TasteProfile } from "./types";

const NO_ADJUSTMENT: CountryEatenAdjustment = { families: {}, other_families: 1 };

/**
 * Multiplies the (country, family) cell by `familyMult` and every other family of the country by `countryMult`.
 * The two multipliers never meet on one cell; other countries are untouched.
 */
export function adjustFamiliarity(
  adj: TasteProfile["p_eaten_adj"],
  country: string,
  family: string,
  familyMult: number,
  countryMult: number,
): TasteProfile["p_eaten_adj"] {
  const cur = adj[country] ?? NO_ADJUSTMENT;
  const families: Record<string, number> = {};
  for (const [f, m] of Object.entries(cur.families)) families[f] = m * countryMult;
  families[family] = (cur.families[family] ?? cur.other_families) * familyMult;
  return { ...adj, [country]: { families, other_families: cur.other_families * countryMult } };
}

/** The personal multiplier on P(eaten) for dishes of (country, family); 1 when nothing was learned. */
export function pEatenAdjustment(p: TasteProfile, country: string, family: string): number {
  const cur = p.p_eaten_adj[country];
  if (!cur) return 1;
  return cur.families[family] ?? cur.other_families;
}

/** P(eaten) after the personal adjustment, capped at P_CAP (AC-12-07). */
export function adjustedPEaten(base: number, p: TasteProfile, country: string, family: string): number {
  return Math.min(K.P_CAP, base * pEatenAdjustment(p, country, family));
}
