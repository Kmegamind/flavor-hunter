// Identity tags (#47, AC-05-02, Q7): 1–3 culinary phrases on the My Taste identity card, chosen from a fixed,
// owner-reviewed list. No LLM (AC-08-24), so they never fail and never need review. Pure and deterministic.
//
// When tags change (AC-05-03): they are a function of one stored profile snapshot. Snapshots are written only
// when onboarding completes and at each Picks Refreshed, so tags computed from the latest snapshot never
// change mid-session. Callers must not compute tags from a live, unsaved profile.
//
// THE PHRASE LIST BELOW IS FOR OWNER REVIEW (one phrase per dimension and direction).
import { COARSE_ONLY_DIMENSIONS, EXCLUDED_FROM_WEIGHTS } from "../profile/config";
import type { ProfileSnapshot } from "../profile/types";
import { FLAVOUR_DIMENSIONS, type FlavourDimension } from "../types";

/**
 * Dimensions that can produce a tag: every fine dimension that may carry ranking weight. Off the vector
 * (serving_temp, bitter) and coarse-only dimensions (hardness, elasticity) never tag: a public identity
 * should rest on the dimensions we trust at full resolution.
 */
export type TagDimension = Exclude<FlavourDimension, "serving_temp" | "bitter" | "hardness" | "elasticity">;

export const TAG_DIMENSIONS: readonly TagDimension[] = FLAVOUR_DIMENSIONS.filter(
  (d): d is TagDimension => !EXCLUDED_FROM_WEIGHTS.includes(d) && !COARSE_ONLY_DIMENSIONS.includes(d),
);

/** `high`: the sweet spot sits well above the reference; `low`: well below it. */
export const IDENTITY_TAG_PHRASES: Readonly<Record<TagDimension, { readonly high: string; readonly low: string }>> = {
  sweet: { high: "Sweet-savory balance", low: "Savory over sweet" },
  salty: { high: "Salt-and-savory", low: "Light on salt" },
  sour_citrus: { high: "Bright & sour", low: "Mellow, not sharp" },
  sour_ferment: { high: "Pickle & tang", low: "Fresh over pickled" },
  umami: { high: "Deep umami", low: "Clean & delicate" },
  richness: { high: "Slow-braised comfort", low: "Light & lean" },
  chili_heat: { high: "Chili-forward", low: "Gentle on heat" },
  warm_earthy_spice: { high: "Warm-spice devotee", low: "Simply seasoned" },
  herbaceous_green: { high: "Fresh-herb fan", low: "Herbs on the side" },
  allium_pungent: { high: "Garlic first", low: "Easy on garlic" },
  fracturability: { high: "Crunch seeker", low: "Soft & tender" },
  adhesiveness_viscosity: { high: "Saucy & spoonable", low: "Dry over saucy" },
  funky_ferment: { high: "Funk-curious", low: "Clean flavours" },
};

/** The single tag when no dimension stands out (AC-05-02). */
export const OPEN_TO_ANYTHING = "Open to anything";

/** The identity card shows 2–3 tags (AC-05-01); fewer only when fewer dimensions stand out. */
export const MAX_IDENTITY_TAGS = 3;

/**
 * A dimension stands out when its sweet spot is at least this many reference SDs from the reference mean.
 * HEURISTIC; tune with the development cohort only.
 */
export const TAG_STANDOUT_SD = 1;

export interface ReferencePoint {
  readonly mean: number;
  readonly sd: number;
}

/** Used for a dimension with no reference: the middle of the 0–1 scale, a quarter of it per SD. */
export const NEUTRAL_REFERENCE: ReferencePoint = { mean: 0.5, sd: 0.25 };

/** Floor on a reference SD, so a near-constant catalog dimension does not make every user stand out. */
const MIN_REFERENCE_SD = 0.05;

export interface IdentityTagOptions {
  /** What "typical" means per dimension, e.g. catalog main-dish means and SDs. Missing → `NEUTRAL_REFERENCE`. */
  readonly reference?: Readonly<Partial<Record<FlavourDimension, ReferencePoint>>>;
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

/**
 * Identity tags for one profile snapshot: up to three phrases, the most distinctive first, or
 * `["Open to anything"]`. Only dimensions with ranking weight in the snapshot count. Equal scores keep
 * dimension order, so the same snapshot always gives the same tags.
 */
export function identityTags(profile: ProfileSnapshot, options: IdentityTagOptions = {}): string[] {
  const weighted = new Set(profile.weightedDimensions);
  const scored: { tag: string; score: number }[] = [];
  for (const dim of TAG_DIMENSIONS) {
    if (!weighted.has(dim)) continue;
    const ref = options.reference?.[dim] ?? NEUTRAL_REFERENCE;
    const sweetSpot = profile.dimensions[dim].sweetSpot;
    if (!Number.isFinite(sweetSpot) || !Number.isFinite(ref.mean) || !Number.isFinite(ref.sd)) continue;
    const z = round6((sweetSpot - ref.mean) / Math.max(Math.abs(ref.sd), MIN_REFERENCE_SD));
    if (Math.abs(z) < TAG_STANDOUT_SD) continue;
    scored.push({ tag: z > 0 ? IDENTITY_TAG_PHRASES[dim].high : IDENTITY_TAG_PHRASES[dim].low, score: Math.abs(z) });
  }
  if (scored.length === 0) return [OPEN_TO_ANYTHING];
  // Stable sort: equal scores keep dimension order.
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_IDENTITY_TAGS)
    .map((s) => s.tag);
}
