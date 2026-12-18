// Test-only helper: a hand-made profile snapshot, so band and template tests control every number.
// Imported only by *.test.ts files (bands/ and templates/).
import { DEFAULT_ENGINE_CONFIG } from "../profile/config";
import type { DimensionProfile, ProfileSnapshot } from "../profile/types";
import { FLAVOUR_DIMENSIONS, type FlavourDimension } from "../types";

const NEUTRAL: DimensionProfile = { low: 0.25, high: 0.75, sweetSpot: 0.5, confidence: 0.6, uncertain: false, weight: 1 };

/** Every dimension at a neutral band (0.25–0.75, sweet spot 0.5, confident), with per-dimension overrides. */
export function snapshot(
  overrides: Partial<Record<FlavourDimension, Partial<DimensionProfile>>> = {},
  weightedDimensions: readonly FlavourDimension[] = FLAVOUR_DIMENSIONS.filter(
    (d) => (DEFAULT_ENGINE_CONFIG.dimensionWeights[d] ?? 0) > 0,
  ),
): ProfileSnapshot {
  const dimensions = Object.fromEntries(
    FLAVOUR_DIMENSIONS.map((d) => [
      d,
      { ...NEUTRAL, weight: weightedDimensions.includes(d) ? 1 : 0, ...overrides[d] },
    ]),
  ) as Record<FlavourDimension, DimensionProfile>;
  return {
    engineVersion: "test",
    weightedDimensions,
    dimensions,
    appliedSignalIds: [],
    skipped: [],
    priorFallbackDimensions: [],
    asOf: null,
  };
}
