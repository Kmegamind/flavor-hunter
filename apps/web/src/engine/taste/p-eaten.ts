// P(eaten), the familiarity channel (AC-12-09), times the personal adjustment (AC-12-06, AC-12-07), capped at P_CAP.
// Pure: reads the dish's popularity fields (11) and the profile's homes and `p_eaten_adj`.
import { TASTE_CONSTANTS as K } from "../config/taste-constants";
import { adjustedPEaten } from "./familiarity";
import type { TasteProfile } from "./types";

/** What P(eaten) reads from a catalog version row (structural: any row with these fields works). */
export interface PopularityRow {
  readonly country: string;
  readonly family: string;
  /** 0-1; 0.05 when the dish has no popularity data (`pop_source` none, 11). */
  readonly pop_global: number;
  /** 0-1 for China-region rows that have a home figure; null otherwise (11). */
  readonly pop_home_CN: number | null;
}

/**
 * The China region (AC-12-09): catalog rows of China include the Taiwanese rows, and a user whose home is any of
 * these codes is a China-home user. A place list from the spec, not a tunable constant.
 */
export const CHINA_REGION: ReadonlySet<string> = new Set(["CN", "HK", "TW", "MO"]);

function hasChinaHome(homes: readonly string[]): boolean {
  return homes.some((h) => CHINA_REGION.has(h));
}

/**
 * The highest home score of d across the user's homes, or null when d is not a home dish (AC-12-09):
 * - China home: a China-region row with a pop_home_CN value scores by it; a China-region row with none is not a
 *   home dish (it takes the non-home path, never 0.05);
 * - any other home: a dish of that country scores by pop_global.
 */
function homeScore(d: PopularityRow, homes: readonly string[]): number | null {
  const scores: number[] = [];
  if (CHINA_REGION.has(d.country)) {
    if (hasChinaHome(homes) && d.pop_home_CN !== null) scores.push(d.pop_home_CN);
  } else if (homes.includes(d.country)) {
    scores.push(d.pop_global);
  }
  return scores.length > 0 ? Math.max(...scores) : null;
}

/**
 * True when d is a home dish for a user with these homes (AC-12-09): exactly when it has a home score, so a
 * China-region row with a null pop_home_CN is not a home dish for a China-home user. Used for home staples
 * (AC-12-26) and the onboarding home-card count (AC-12-11).
 */
export function isHomeDish(d: PopularityRow, homes: readonly string[]): boolean {
  return homeScore(d, homes) !== null;
}

/**
 * P(eaten) of d for this profile (AC-12-09): P_HOME_WEIGHT x home score for home dishes, P_GLOBAL_WEIGHT x pop_global
 * for all other dishes, times the personal adjustment for (country, family), capped at P_CAP (AC-12-07).
 */
export function pEaten(d: PopularityRow, p: TasteProfile): number {
  const home = homeScore(d, p.home_countries);
  const base = home !== null ? K.P_HOME_WEIGHT * home : K.P_GLOBAL_WEIGHT * d.pop_global;
  return adjustedPEaten(base, p, d.country, d.family);
}
