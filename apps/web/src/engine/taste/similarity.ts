// Layer-1 closeness, layer-3 overlap and their blend (AC-12-13).
import {
  BINNED_DIMENSIONS,
  CLOSENESS_DIMENSIONS,
  SLOT_NAMES,
  TASTE_CONSTANTS as K,
} from "../config/taste-constants";
import type { FlavourDimension } from "../types";
import { slotValues } from "./aroma";
import type { TasteDish } from "./types";

/** The ends of the 0..1 dim scale (not tunable constants: the rubric's range). */
const SCALE_LOW = 0;
const SCALE_HIGH = 1;

const BINNED: ReadonlySet<FlavourDimension> = new Set(BINNED_DIMENSIONS);

/** Centre of the DIM_BIN_EDGES bin holding `v`; a value on an edge belongs to the bin above. */
function binCentre(v: number): number {
  const edges = K.DIM_BIN_EDGES;
  const i = edges.filter((e) => v >= e).length;
  const low = i === 0 ? SCALE_LOW : edges[i - 1];
  const high = i === edges.length ? SCALE_HIGH : edges[i];
  return (low + high) / 2;
}

function dimValue(d: TasteDish, k: FlavourDimension): number {
  const v = d.dims[k];
  return BINNED.has(k) ? binCentre(v) : v;
}

/** max(0, 1 - mean |x - a| / DIST_SCALE) over the closeness dims (never salty, bitter or serving_temp). */
export function closeness(x: TasteDish, a: TasteDish): number {
  let sum = 0;
  for (const k of CLOSENESS_DIMENSIONS) sum += Math.abs(dimValue(x, k) - dimValue(a, k));
  const mean = sum / CLOSENESS_DIMENSIONS.length;
  return Math.max(0, 1 - mean / K.DIST_SCALE);
}

const TOTAL_SLOT_WEIGHT = SLOT_NAMES.reduce((s, n) => s + K.SLOT_WEIGHTS[n], 0);

/**
 * Share of SLOT_WEIGHTS on the slots where x and a match: the same value, or on the aroma slot at least one shared
 * source (an empty aroma matches nothing, AC-12-13).
 */
export function overlap(x: TasteDish, a: TasteDish): number {
  let matched = 0;
  for (const s of SLOT_NAMES) {
    const av = slotValues(a, s);
    if (slotValues(x, s).some((v) => av.includes(v))) matched += K.SLOT_WEIGHTS[s];
  }
  return matched / TOTAL_SLOT_WEIGHT;
}

/** sim = SIM_L1_SHARE x closeness + (1 - SIM_L1_SHARE) x overlap. */
export function similarity(x: TasteDish, a: TasteDish): number {
  return K.SIM_L1_SHARE * closeness(x, a) + (1 - K.SIM_L1_SHARE) * overlap(x, a);
}

export { TOTAL_SLOT_WEIGHT };
