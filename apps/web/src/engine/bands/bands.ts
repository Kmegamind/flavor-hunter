// Comfort bands (#47). Pure: no I/O, no clock, no randomness.
//
// The profile (../profile) already keeps, per dimension, a band [low, high], a sweet spot and a confidence.
// This module turns a stored snapshot into what screens may see, and nothing more (05-my-taste.md,
// "Band derivation": the UI never receives raw model parameters):
//   - `deriveBands`: `{low, high, sweetSpot, uncertain}` on the 0–1 display scale for each shown row.
//   - `compareBands`: which bands moved between two snapshots and which way, for the Picks Refreshed lines
//     (AC-03-18) and the one-time "Changed" caption on My Taste (AC-05-07).
// "uncertain" is the profile's own flag (confidence below the engine constant `uncertainBelow`).
import type { ProfileSnapshot } from "../profile/types";
import type { FlavourDimension } from "../types";

/** The six "Your comfort zone" rows, in screen order: Heat, Sour, Sweet, Umami, Richness, Funk (AC-05-05). */
export const SHOWN_BAND_DIMENSIONS = [
  "chili_heat",
  "sour_citrus",
  "sweet",
  "umami",
  "richness",
  "funky_ferment",
] as const satisfies readonly FlavourDimension[];

/**
 * A band "changed meaningfully" when its low edge, high edge or sweet spot moved by more than this on the
 * 0–1 scale. HEURISTIC (the prototype used 0.03); tune with the development cohort only.
 */
export const BAND_CHANGE_THRESHOLD = 0.05;

export interface DisplayBand {
  readonly dimension: FlavourDimension;
  readonly low: number;
  readonly high: number;
  readonly sweetSpot: number;
  /** "Still learning": drawn with a dashed edge (AC-05-06). */
  readonly uncertain: boolean;
}

/** up / down: the band moved towards more / less of the dimension. narrower / wider: same centre, new width. */
export type BandDirection = "up" | "down" | "narrower" | "wider";

export interface BandChange {
  readonly dimension: FlavourDimension;
  readonly direction: BandDirection;
  /** Largest move of low, high or sweet spot, on the 0–1 scale (rounded to 4 places). */
  readonly magnitude: number;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0));
const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** Display bands for the given dimensions (default: the six My Taste rows), in that order. */
export function deriveBands(
  profile: ProfileSnapshot,
  dimensions: readonly FlavourDimension[] = SHOWN_BAND_DIMENSIONS,
): DisplayBand[] {
  return dimensions.map((dimension) => {
    const d = profile.dimensions[dimension];
    const sweetSpot = round4(clamp01(d.sweetSpot));
    return {
      dimension,
      low: Math.min(round4(clamp01(d.low)), sweetSpot),
      high: Math.max(round4(clamp01(d.high)), sweetSpot),
      sweetSpot,
      uncertain: d.uncertain,
    };
  });
}

/**
 * Bands that moved more than `threshold` between two snapshots, largest move first (ties keep the order of
 * `dimensions`). A confidence change alone is not a change: nothing on screen moves.
 */
export function compareBands(
  before: ProfileSnapshot,
  after: ProfileSnapshot,
  dimensions: readonly FlavourDimension[] = SHOWN_BAND_DIMENSIONS,
  threshold: number = BAND_CHANGE_THRESHOLD,
): BandChange[] {
  const a = deriveBands(before, dimensions);
  const b = deriveBands(after, dimensions);
  const changes: BandChange[] = [];
  dimensions.forEach((dimension, i) => {
    const dLow = b[i].low - a[i].low;
    const dHigh = b[i].high - a[i].high;
    const dSweet = b[i].sweetSpot - a[i].sweetSpot;
    const magnitude = round4(Math.max(Math.abs(dLow), Math.abs(dHigh), Math.abs(dSweet)));
    if (magnitude <= threshold) return;
    // Direction from where the band as a whole went: its centre and its sweet spot together.
    const shift = round4((dLow + dHigh) / 2 + dSweet);
    const widthChange = round4(dHigh - dLow);
    let direction: BandDirection;
    if (shift > 0) direction = "up";
    else if (shift < 0) direction = "down";
    else direction = widthChange < 0 ? "narrower" : "wider";
    changes.push({ dimension, direction, magnitude });
  });
  // Array.prototype.sort is stable, so equal magnitudes keep row order.
  return changes.sort((x, y) => y.magnitude - x.magnitude);
}
