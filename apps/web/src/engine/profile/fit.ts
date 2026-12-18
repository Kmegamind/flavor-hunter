// Taste fit (issue 148): the one place where ranking weights meet the profile. Pure, like profile.ts.
//
// tasteFit(profile, dish) = weighted mean over the weighted dimensions of 1 − |dish − sweet spot|, on 0–1.
// Only dimensions with weight > 0 in engine_config count, so which dimensions rank is data, not code.
// A dimension with `coarseBins` (hardness, elasticity: "coarse only" in #21) is compared by bin: the dish
// value and the sweet spot are both replaced by the centre of their bin, so two dishes in the same bin are
// never separated by that dimension. This is the profile term rankToday (#44) builds on; it is a number for
// the engine only and is never shown to the user (PRD §6.3).
import { FLAVOUR_DIMENSIONS, type FlavourDimension, type FlavourVector } from "../types";
import type { EngineConfig } from "./config";
import type { ProfileSnapshot } from "./types";

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * The value a dimension contributes to ranking: the value itself, or for a binned dimension the centre of
 * its bin. Bins are [0, e1), [e1, e2), …, [eN, 1], so a value on an edge belongs to the bin above it.
 */
export function rankingValue(dim: FlavourDimension, x: number, config: EngineConfig): number {
  const v = clamp01(x);
  const edges = config.coarseBins[dim];
  if (edges === undefined) return v;
  let lo = 0;
  for (const edge of edges) {
    if (v < edge) return (lo + edge) / 2;
    lo = edge;
  }
  return (lo + 1) / 2;
}

/**
 * How well a dish sits in the user's taste on the weighted dimensions, 0 (far) to 1 (at the sweet spot).
 * Dimensions where the dish has no finite value are left out. Returns null when no weighted dimension
 * has a value (for example while the weight list is empty), so the caller can fall back to other terms.
 */
export function tasteFit(profile: ProfileSnapshot, vector: FlavourVector, config: EngineConfig): number | null {
  let total = 0;
  let weightSum = 0;
  for (const dim of FLAVOUR_DIMENSIONS) {
    const w = config.dimensionWeights[dim] ?? 0;
    const x = vector[dim];
    if (w <= 0 || typeof x !== "number" || !Number.isFinite(x)) continue;
    const dish = rankingValue(dim, x, config);
    const spot = rankingValue(dim, profile.dimensions[dim].sweetSpot, config);
    total += w * (1 - Math.abs(dish - spot));
    weightSum += w;
  }
  return weightSum === 0 ? null : total / weightSum;
}
