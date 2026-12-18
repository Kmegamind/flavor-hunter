// The taste profile (#40). Pure: no I/O, no clock, no randomness.
//
// The profile is never stored as a running state that signals mutate. It is always rebuilt:
//   region prior(s) → heat seed → favourites (strong positives) → every standing signal, oldest first.
// After a heat change in My rules (`heatChangedAt`, issue 148) earlier chili-heat too_much / too_little signals
// are left out, so chili heat restarts from the new seed.
// So undo is exact (AC-04-15): an undone signal is simply not replayed. The caller stores the result as a
// `taste_profile_snapshots` row and passes `asOf` to freeze the profile behind picks already shown (AC-04-12).
//
// Per dimension the state is a comfort band [low, high] and a sweet spot inside it, on the 0–1 scale,
// plus two evidence counts: one for averaging the sweet spot (prior, seed, favourites, signals) and one
// for confidence (in-app signals only, so a user fresh from onboarding is "Still learning", AC-05-12).
// This is the prototype heuristic; the Bayesian alternative is open decision 2 (S6). Every constant is in
// `ProfileConstants` and every ranking weight in `EngineConfig`, so neither is hard-coded here.
import { FLAVOUR_DIMENSIONS, type FlavourDimension, type FlavourVector } from "../types";
import type { EngineConfig, ProfileConstants } from "./config";
import type {
  DimensionProfile,
  ProfileInput,
  ProfileSignal,
  ProfileSnapshot,
  SignalKind,
  SkipReason,
} from "./types";

interface DimState {
  low: number;
  high: number;
  sweetSpot: number;
  /** Pseudo-observations behind the sweet spot. */
  meanEvidence: number;
  /** In-app signal evidence; drives confidence. */
  signalEvidence: number;
}

type State = Record<FlavourDimension, DimState>;

const DIMENSION_SET: ReadonlySet<string> = new Set(FLAVOUR_DIMENSIONS);
const SCOPED_KINDS: ReadonlySet<SignalKind> = new Set(["too_much", "too_little"]);

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

function keepOrdered(d: DimState): void {
  d.low = clamp01(Math.min(d.low, d.sweetSpot));
  d.high = clamp01(Math.max(d.high, d.sweetSpot));
}

function initialState(input: ProfileInput, c: ProfileConstants): { state: State; fallback: FlavourDimension[] } {
  const homes = new Set(input.homeRegions);
  const fallback: FlavourDimension[] = [];
  const state = {} as State;
  for (const dim of FLAVOUR_DIMENSIONS) {
    const rows = input.regionPriors.filter(
      (r) => homes.has(r.region) && r.mealGroup === "main" && r.dimension === dim && Number.isFinite(r.priorMean),
    );
    let mean = c.fallbackPriorMean;
    let sd = c.fallbackPriorSd;
    if (rows.length === 0) {
      fallback.push(dim);
    } else {
      // Mixture of the homes' priors: mean of means; variance = mean within-home variance + spread of means.
      const means = rows.map((r) => clamp01(r.priorMean));
      const sds = rows.map((r) => (r.priorSd !== null && Number.isFinite(r.priorSd) ? Math.abs(r.priorSd) : c.fallbackPriorSd));
      mean = means.reduce((a, b) => a + b, 0) / means.length;
      const within = sds.reduce((a, s) => a + s * s, 0) / sds.length;
      const between = means.reduce((a, m) => a + (m - mean) ** 2, 0) / means.length;
      sd = Math.sqrt(within + between);
    }
    state[dim] = {
      low: clamp01(mean - c.bandSd * sd),
      high: clamp01(mean + c.bandSd * sd),
      sweetSpot: mean,
      meanEvidence: c.priorWeight,
      signalEvidence: 0,
    };
  }
  // Heat comes from the user's own answer, not the region (AC-01-21 "heat seed").
  const seed = c.heatSeeds[input.heat];
  state.chili_heat = { ...seed, meanEvidence: c.heatSeedWeight, signalEvidence: 0 };
  return { state, fallback };
}

function applyPositive(d: DimState, x: number, w: number, countsAsSignal: boolean): void {
  const alpha = w / (d.meanEvidence + w);
  d.sweetSpot += alpha * (x - d.sweetSpot);
  if (x > d.high) d.high += alpha * (x - d.high);
  if (x < d.low) d.low += alpha * (x - d.low);
  d.meanEvidence += w;
  if (countsAsSignal) d.signalEvidence += w;
  keepOrdered(d);
}

/** A whole-dish dislike: nudges the sweet spot away from the dish, more when the dish sat near it. */
function applyNegative(d: DimState, x: number, w: number, c: ProfileConstants): void {
  const half = Math.max((d.high - d.low) / 2, c.edgeMargin);
  const closeness = Math.max(0, 1 - Math.abs(x - d.sweetSpot) / half);
  const direction = Math.sign(d.sweetSpot - x);
  const alpha = w / (d.meanEvidence + w);
  d.sweetSpot = Math.min(d.high, Math.max(d.low, d.sweetSpot + c.negativeStep * alpha * closeness * half * direction));
  d.signalEvidence += w * c.negativeEvidenceShare;
}

/** "Too spicy" at level x: the comfort band now ends below x. */
function applyTooMuch(d: DimState, x: number, w: number, c: ProfileConstants): void {
  const edge = clamp01(x - c.edgeMargin);
  if (d.high > edge) d.high = edge;
  d.sweetSpot = Math.min(d.sweetSpot, d.high);
  d.low = Math.min(d.low, d.high);
  d.signalEvidence += w;
}

/** "Too mild" at level x: the comfort band now starts above x. */
function applyTooLittle(d: DimState, x: number, w: number, c: ProfileConstants): void {
  const edge = clamp01(x + c.edgeMargin);
  if (d.low < edge) d.low = edge;
  d.sweetSpot = Math.max(d.sweetSpot, d.low);
  d.high = Math.max(d.high, d.low);
  d.signalEvidence += w;
}

function valueOf(vector: FlavourVector, dim: FlavourDimension): number | null {
  const x = vector[dim];
  return typeof x === "number" && Number.isFinite(x) ? clamp01(x) : null;
}

function applySignal(state: State, s: ProfileSignal, vector: FlavourVector, c: ProfileConstants): void {
  const w = c.kindWeights[s.kind] * c.sourceWeights[s.source];
  if (s.kind === "too_much" || s.kind === "too_little") {
    const dim = s.dimension as FlavourDimension;
    const x = valueOf(vector, dim);
    if (x === null) return;
    if (s.kind === "too_much") applyTooMuch(state[dim], x, w, c);
    else applyTooLittle(state[dim], x, w, c);
    return;
  }
  for (const dim of FLAVOUR_DIMENSIONS) {
    const x = valueOf(vector, dim);
    if (x === null) continue;
    const d = state[dim];
    if (s.kind === "positive") applyPositive(d, x, w, true);
    else if (s.kind === "neutral") d.signalEvidence += w;
    else applyNegative(d, x, w, c);
  }
}

function parseTime(iso: string): number {
  // Require a date-like string; Date.parse alone accepts odd inputs on some engines.
  return /^\d{4}-\d{2}-\d{2}/.test(iso) ? Date.parse(iso) : Number.NaN;
}

/**
 * Builds the taste profile from onboarding answers and the signal log.
 * Never throws on bad data rows (they are listed in `skipped`); throws only on an unreadable `asOf`.
 */
export function buildProfile(input: ProfileInput, config: EngineConfig): ProfileSnapshot {
  const c = config.profile;
  const skipped: { id: string; reason: SkipReason }[] = [];
  const { state, fallback } = initialState(input, c);

  for (const dishId of input.favourites) {
    const vector = input.flavours.get(dishId);
    if (!vector) {
      skipped.push({ id: dishId, reason: "unknown_dish" });
      continue;
    }
    for (const dim of FLAVOUR_DIMENSIONS) {
      const x = valueOf(vector, dim);
      if (x !== null) applyPositive(state[dim], x, c.favouriteWeight, false);
    }
  }

  let asOf: number | null = null;
  if (input.asOf !== undefined) {
    asOf = parseTime(input.asOf);
    if (Number.isNaN(asOf)) throw new Error(`buildProfile: unreadable asOf ${input.asOf}`);
  }

  // A heat change (issue 148) supersedes earlier chili-heat chips, once it is known at asOf.
  let heatResetAt: number | null = null;
  if (input.heatChangedAt !== undefined && input.heatChangedAt !== null) {
    const t = parseTime(input.heatChangedAt);
    if (Number.isNaN(t)) throw new Error(`buildProfile: unreadable heatChangedAt ${input.heatChangedAt}`);
    if (asOf === null || t <= asOf) heatResetAt = t;
  }

  const standing: { s: ProfileSignal; t: number }[] = [];
  for (const s of input.signals) {
    const t = parseTime(s.createdAt);
    const undoneT = s.undoneAt === null ? null : parseTime(s.undoneAt);
    if (Number.isNaN(t) || (undoneT !== null && Number.isNaN(undoneT))) {
      skipped.push({ id: s.id, reason: "invalid_timestamp" });
      continue;
    }
    if (asOf !== null && t > asOf) continue; // not yet known
    if (undoneT !== null && (asOf === null || undoneT <= asOf)) continue; // undone: as if it never happened
    standing.push({ s, t });
  }
  standing.sort((a, b) => a.t - b.t || (a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : 0));

  const applied: string[] = [];
  for (const { s, t } of standing) {
    if (SCOPED_KINDS.has(s.kind) && (s.dimension === undefined || !DIMENSION_SET.has(s.dimension))) {
      skipped.push({ id: s.id, reason: "missing_dimension" });
      continue;
    }
    if (heatResetAt !== null && t < heatResetAt && SCOPED_KINDS.has(s.kind) && s.dimension === "chili_heat") {
      skipped.push({ id: s.id, reason: "superseded_by_heat_change" });
      continue;
    }
    const vector = input.flavours.get(s.dishId);
    if (!vector) {
      skipped.push({ id: s.id, reason: "unknown_dish" });
      continue;
    }
    applySignal(state, s, vector, c);
    applied.push(s.id);
  }

  const dimensions = {} as Record<FlavourDimension, DimensionProfile>;
  for (const dim of FLAVOUR_DIMENSIONS) {
    const d = state[dim];
    const confidence = d.signalEvidence / (d.signalEvidence + c.confidenceHalfEvidence);
    dimensions[dim] = {
      low: round4(d.low),
      high: round4(d.high),
      sweetSpot: round4(d.sweetSpot),
      confidence: round4(confidence),
      uncertain: confidence < c.uncertainBelow,
      weight: config.dimensionWeights[dim] ?? 0,
    };
  }

  return {
    engineVersion: config.version,
    weightedDimensions: FLAVOUR_DIMENSIONS.filter((dim) => (config.dimensionWeights[dim] ?? 0) > 0),
    dimensions,
    appliedSignalIds: applied,
    skipped,
    priorFallbackDimensions: fallback,
    asOf: input.asOf ?? null,
  };
}

export const REASON_CHIPS = ["too_spicy", "too_mild", "too_heavy", "too_sour", "not_my_thing"] as const;
export type ReasonChip = (typeof REASON_CHIPS)[number];

export interface ScopedSignalSpec {
  readonly kind: "too_much" | "too_little";
  readonly dimension: FlavourDimension;
}

const CHIP_SIGNALS: Readonly<Record<ReasonChip, readonly ScopedSignalSpec[]>> = {
  too_spicy: [{ kind: "too_much", dimension: "chili_heat" }],
  too_mild: [{ kind: "too_little", dimension: "chili_heat" }],
  too_heavy: [{ kind: "too_much", dimension: "richness" }],
  too_sour: [
    { kind: "too_much", dimension: "sour_citrus" },
    { kind: "too_much", dimension: "sour_ferment" },
  ],
  // Not my thing is a whole-dish negative only; the caller stores the Not for me negative itself.
  not_my_thing: [],
};

/** The scoped signals a reason chip stands for (04-feedback.md, "Engine"). */
export function reasonChipSignals(chip: ReasonChip): readonly ScopedSignalSpec[] {
  return CHIP_SIGNALS[chip];
}
