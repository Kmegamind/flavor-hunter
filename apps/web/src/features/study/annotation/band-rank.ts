/**
 * Band-and-rank annotation (owner decision 2026-12-20, feature 11, AC-11-34). Instead of a 0-10 slider per dish and
 * dimension, the rater works one dimension at a time over every dish they have eaten:
 *   1. put each dish in one of 5 bands: None (0), A little (1-3), Clear (4-6), Strong (7-9), Extreme (10), or
 *      "Can't judge" (no answer is saved);
 *   2. order the dishes inside each of A little, Clear and Strong that holds 2 or more, from most to least.
 * Serving temperature keeps its 5 categories and has no ordering step.
 *
 * The derived 0-10 score is the one rule in deriveScore(); the raw answer (band, position, dishes in the band) is
 * stored next to it, so the analysis can re-derive or use the ranks directly. Same rubric (RUBRIC_VERSION), same
 * definitions and anchors; the method is stored as BAND_RANK_METHOD. Pure: shared by the screen and the server.
 */
import { ANNOTATION_DIMENSIONS, SERVING_TEMPERATURE_KEY } from "./rubric";

/** Stored with every answer (study_band_rank_* tables): the annotation method and its version. */
export const BAND_RANK_METHOD = "band-rank-v1";

export type BandKey = "none" | "little" | "clear" | "strong" | "extreme";

export interface Band {
  readonly key: BandKey;
  readonly label: string;
  readonly lo: number;
  readonly hi: number;
  /** True when the rater orders the dishes inside the band (2 or more); None and Extreme are flat. */
  readonly ordered: boolean;
}

export const BANDS: readonly Band[] = [
  { key: "none", label: "None", lo: 0, hi: 0, ordered: false },
  { key: "little", label: "A little", lo: 1, hi: 3, ordered: true },
  { key: "clear", label: "Clear", lo: 4, hi: 6, ordered: true },
  { key: "strong", label: "Strong", lo: 7, hi: 9, ordered: true },
  { key: "extreme", label: "Extreme", lo: 10, hi: 10, ordered: false },
];

export const BAND_BY_KEY: ReadonlyMap<BandKey, Band> = new Map(BANDS.map((b) => [b.key, b]));

/** "0", "1-3" (with an en dash), ...: the band's range as shown on screen. */
export function bandRange(band: Band): string {
  return band.lo === band.hi ? String(band.lo) : `${band.lo}–${band.hi}`;
}

/** The band a 0-10 score falls in (where a rubric anchor is shown). */
export function bandOfScore(score: number): BandKey {
  const band = BANDS.find((b) => score >= b.lo && score <= b.hi) ?? BANDS.find((b) => score < b.lo);
  return (band ?? BANDS[BANDS.length - 1]).key;
}

/**
 * The derived 0-10 score of one answer. Band range lo-hi with n ordered dishes: position i (0 = most) gets
 * hi - i * (hi - lo) / (n - 1); a lone dish (n = 1) gets (lo + hi) / 2. None is 0 and Extreme is 10 (no position).
 */
export function deriveScore(band: BandKey, position: number | null, bandSize: number | null): number {
  const b = BAND_BY_KEY.get(band);
  if (!b) throw new Error(`unknown band ${band}`);
  if (!b.ordered) {
    if (position !== null || bandSize !== null) throw new Error(`${band} has no order`);
    return b.lo;
  }
  if (
    position === null ||
    bandSize === null ||
    !Number.isInteger(position) ||
    !Number.isInteger(bandSize) ||
    bandSize < 1 ||
    position < 0 ||
    position >= bandSize
  ) {
    throw new Error(`position ${position} of ${bandSize} is not in the band`);
  }
  if (bandSize === 1) return (b.lo + b.hi) / 2;
  return b.hi - (position * (b.hi - b.lo)) / (bandSize - 1);
}

/** The fixed dimension order of a pass: the rubric's 16 dimensions, then serving temperature. */
export const BAND_RANK_DIMENSIONS: readonly string[] = [
  ...ANNOTATION_DIMENSIONS.map((d) => d.key),
  SERVING_TEMPERATURE_KEY,
];

/** Resume: the first dimension (in BAND_RANK_DIMENSIONS order) not saved yet, or null when every one is. */
export function nextDimension(done: Iterable<string>): string | null {
  const saved = new Set(done);
  return BAND_RANK_DIMENSIONS.find((d) => !saved.has(d)) ?? null;
}

/** A dish's choice on one dimension screen. */
export type BandChoice = BandKey | "cant_judge";

/** One saved answer: the raw band and rank (position 0 = most; null in None and Extreme). */
export interface BandAnswer {
  readonly dishId: string;
  readonly band: BandKey;
  readonly position: number | null;
  readonly bandSize: number | null;
}

export interface BandRankState {
  readonly choice: Readonly<Record<string, BandChoice>>;
  /** Dish ids per band, most first (the order they were placed in until the rater reorders). */
  readonly order: Readonly<Record<BandKey, readonly string[]>>;
}

export type BandRankAction =
  | { readonly type: "place"; readonly dishId: string; readonly choice: BandChoice | null }
  | { readonly type: "move"; readonly dishId: string; readonly direction: "up" | "down" };

export function emptyBandRank(): BandRankState {
  return { choice: {}, order: { none: [], little: [], clear: [], strong: [], extreme: [] } };
}

const isBand = (c: BandChoice | null | undefined): c is BandKey => !!c && c !== "cant_judge";

export function bandRankReducer(state: BandRankState, action: BandRankAction): BandRankState {
  const current = state.choice[action.dishId];
  if (action.type === "place") {
    if (current === action.choice || (current === undefined && action.choice === null)) return state;
    const choice = { ...state.choice };
    if (action.choice === null) delete choice[action.dishId];
    else choice[action.dishId] = action.choice;
    const order = { ...state.order };
    if (isBand(current)) order[current] = order[current].filter((id) => id !== action.dishId);
    if (isBand(action.choice)) order[action.choice] = [...order[action.choice], action.dishId];
    return { choice, order };
  }
  if (!isBand(current)) return state;
  const list = state.order[current];
  const i = list.indexOf(action.dishId);
  const j = action.direction === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= list.length) return state;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return { ...state, order: { ...state.order, [current]: next } };
}

/** True when every dish has a band or "Can't judge". */
export function isPlaced(state: BandRankState, dishIds: readonly string[]): boolean {
  return dishIds.every((id) => state.choice[id] !== undefined);
}

/** The bands the rater still has to order (step 2): A little, Clear or Strong with 2 or more dishes. */
export function bandsToOrder(state: BandRankState): BandKey[] {
  return BANDS.filter((b) => b.ordered && state.order[b.key].length >= 2).map((b) => b.key);
}

/** The answers to save, band by band, most first; "Can't judge" sends nothing. */
export function toBandAnswers(state: BandRankState): BandAnswer[] {
  return BANDS.flatMap((b) =>
    state.order[b.key].map((dishId, i, list) => ({
      dishId,
      band: b.key,
      position: b.ordered ? i : null,
      bandSize: b.ordered ? list.length : null,
    })),
  );
}
