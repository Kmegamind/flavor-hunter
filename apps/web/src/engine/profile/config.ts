// Engine configuration for the taste profile (#40, AC-11-23): the version, which dimensions carry
// ranking weight, and the profile's tuning constants. Loaded from `engine_config` at run time;
// nothing here hard-codes which dimensions count.
//
// Rule (docs/decisions.md): no flavour dimension gets ranking weight until it passes the validation
// thresholds (AC-11-20 to AC-11-22). The default list (issue 148, owner decision on PR 136) is the 15 dimensions
// that passed the LLM self-consistency study (#21, docs/research/2026-12-18-llm-self-consistency.md) minus
// serving_temp and bitter: 13 fine dimensions, all at weight 1. PROVISIONAL until the human rating study (AC-11-21).
// The two "coarse only" dimensions, hardness and elasticity, rank only through coarse bins (`coarseBins`), at
// weight 1 (issue 152, owner decision 2026-12-18): 15 weighted dimensions in total.
import { FLAVOUR_DIMENSIONS, HEAT_LEVELS, type FlavourDimension, type HeatLevel } from "../types";
import type { SignalKind, SignalSource } from "./types";

/** Off the vector until an owner decision (17-dim audit §6, AC-11-23). */
export const EXCLUDED_FROM_WEIGHTS: readonly FlavourDimension[] = ["serving_temp", "bitter"];

/**
 * "Coarse only" in the #21 study (0.667 ≤ α < 0.80): usable in 3–4 bins, never as fine values (AC-11-20).
 * A config that weights one of these without bins is rejected.
 */
export const COARSE_ONLY_DIMENSIONS: readonly FlavourDimension[] = ["hardness", "elasticity"];

/** A coarse band has 3 or 4 bins, so 2 or 3 interior edges (AC-11-20). */
const MIN_BINS = 3;
const MAX_BINS = 4;

export interface HeatSeed {
  readonly low: number;
  readonly sweetSpot: number;
  readonly high: number;
}

/**
 * Tuning constants of the heuristic profile. All values are HEURISTIC starting points (the heuristic vs
 * Bayesian choice is open decision 2, S6) and are tuned only on the development cohort (AC-11-28).
 */
export interface ProfileConstants {
  /** Band half-width in prior SDs: band = mean ± bandSd · SD. */
  readonly bandSd: number;
  /** Pseudo-observations the region prior is worth when averaging the sweet spot. */
  readonly priorWeight: number;
  /** Pseudo-observations the heat seed is worth on chili_heat. */
  readonly heatSeedWeight: number;
  /** Strength of one onboarding favourite ("strong positive"). */
  readonly favouriteWeight: number;
  /** Prior used for a dimension with no region prior row. */
  readonly fallbackPriorMean: number;
  readonly fallbackPriorSd: number;
  /** Strength of one signal, per kind. */
  readonly kindWeights: Readonly<Record<SignalKind, number>>;
  /** Multiplier per source: a swipe is a quicker, weaker judgement than post-meal feedback. */
  readonly sourceWeights: Readonly<Record<SignalSource, number>>;
  /** Share of a negative signal's strength counted as evidence on each dimension (it is not attributable). */
  readonly negativeEvidenceShare: number;
  /** How far one negative signal can push the sweet spot, in band half-widths. */
  readonly negativeStep: number;
  /** Gap kept between a too_much / too_little dish and the new band edge. */
  readonly edgeMargin: number;
  /** confidence = evidence / (evidence + confidenceHalfEvidence). */
  readonly confidenceHalfEvidence: number;
  /** Bands with confidence below this are "Still learning". */
  readonly uncertainBelow: number;
  /** Starting chili_heat band per heat answer; ceilings match the eligibility heat ceilings (AC-07-10). */
  readonly heatSeeds: Readonly<Record<HeatLevel, HeatSeed>>;
}

export const DEFAULT_PROFILE_CONSTANTS: ProfileConstants = {
  bandSd: 1,
  priorWeight: 1,
  heatSeedWeight: 2,
  favouriteWeight: 3,
  fallbackPriorMean: 0.5,
  fallbackPriorSd: 0.25,
  kindWeights: { positive: 1, neutral: 1, negative: 1, too_much: 1, too_little: 1 },
  sourceWeights: { feedback: 1, card: 1, swipe: 0.5 },
  negativeEvidenceShare: 0.5,
  negativeStep: 0.5,
  edgeMargin: 0.05,
  confidenceHalfEvidence: 4,
  uncertainBelow: 0.5,
  heatSeeds: {
    not_spicy: { low: 0, sweetSpot: 0.03, high: 0.12 },
    mild: { low: 0, sweetSpot: 0.2, high: 0.35 },
    medium: { low: 0.12, sweetSpot: 0.45, high: 0.6 },
    hot: { low: 0.35, sweetSpot: 0.7, high: 0.82 },
    extra_hot: { low: 0.6, sweetSpot: 0.85, high: 1 },
  },
};

export interface EngineConfig {
  /** Stored with every pick and snapshot as `engine_version`. */
  readonly version: string;
  /** Only validated dimensions, each with weight > 0. Absent = no ranking weight. */
  readonly dimensionWeights: Readonly<Partial<Record<FlavourDimension, number>>>;
  /**
   * Interior bin edges (strictly ascending, inside (0, 1)) for dimensions that rank only in coarse bands.
   * Bins are [0, e1), [e1, e2), …, [eN, 1]. A binned dimension compares bins, never fine values (fit.ts).
   */
  readonly coarseBins: Readonly<Partial<Record<FlavourDimension, readonly number[]>>>;
  readonly profile: ProfileConstants;
}

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  version: "profile-heuristic-0.3.0+weights-llm13-coarse2-provisional",
  dimensionWeights: {
    sweet: 1,
    salty: 1,
    sour_citrus: 1,
    sour_ferment: 1,
    umami: 1,
    richness: 1,
    chili_heat: 1,
    warm_earthy_spice: 1,
    herbaceous_green: 1,
    allium_pungent: 1,
    fracturability: 1,
    adhesiveness_viscosity: 1,
    funky_ferment: 1,
    hardness: 1,
    elasticity: 1,
  },
  // Three bins: low < 0.35 ≤ mid < 0.65 ≤ high. These are the #21 study's pre-registered 4-bin edges without
  // its "zero" bin (< 0.025), because hardness and elasticity have almost no zeros in the catalog (audit §7a).
  // Hardness and elasticity rank only through these bins (issue 152).
  coarseBins: {
    hardness: [0.35, 0.65],
    elasticity: [0.35, 0.65],
  },
  profile: DEFAULT_PROFILE_CONSTANTS,
};

const DIMENSION_SET: ReadonlySet<string> = new Set(FLAVOUR_DIMENSIONS);

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function nonNegative(x: unknown, where: string): number {
  if (typeof x !== "number" || !Number.isFinite(x) || x < 0) {
    throw new Error(`engine_config: ${where} must be a finite number ≥ 0`);
  }
  return x;
}

/** Validates numbers in a (possibly nested) override against the shape of the defaults. */
function mergeConstants(defaults: unknown, override: unknown, where: string): unknown {
  if (typeof defaults === "number") return nonNegative(override, where);
  if (!isRecord(defaults) || !isRecord(override)) throw new Error(`engine_config: ${where} must be an object`);
  const out: Record<string, unknown> = { ...defaults };
  for (const [key, value] of Object.entries(override)) {
    if (!(key in defaults)) throw new Error(`engine_config: unknown setting ${where}.${key}`);
    out[key] = mergeConstants(defaults[key], value, `${where}.${key}`);
  }
  return out;
}

/**
 * Parses an `engine_config` row (already JSON-decoded). Throws on anything invalid, so a bad config
 * stops the engine instead of silently ranking on unvalidated dimensions.
 */
export function parseEngineConfig(raw: unknown): EngineConfig {
  if (!isRecord(raw)) throw new Error("engine_config: must be an object");
  const { version, dimensionWeights, coarseBins, profile } = raw;
  if (typeof version !== "string" || version.trim() === "") throw new Error("engine_config: version is required");
  if (!isRecord(dimensionWeights)) throw new Error("engine_config: dimensionWeights must be an object");

  const weights: Partial<Record<FlavourDimension, number>> = {};
  for (const [dim, w] of Object.entries(dimensionWeights)) {
    if (!DIMENSION_SET.has(dim)) throw new Error(`engine_config: unknown dimension ${dim}`);
    const weight = nonNegative(w, `dimensionWeights.${dim}`);
    if (weight === 0) continue;
    if (EXCLUDED_FROM_WEIGHTS.includes(dim as FlavourDimension)) {
      throw new Error(`engine_config: ${dim} stays off the vector until the owner decides (AC-11-23)`);
    }
    weights[dim as FlavourDimension] = weight;
  }

  const bins = parseCoarseBins(coarseBins === undefined ? {} : coarseBins);
  for (const dim of COARSE_ONLY_DIMENSIONS) {
    if (weights[dim] !== undefined && bins[dim] === undefined) {
      throw new Error(`engine_config: ${dim} is coarse only (#21) and needs coarseBins to carry weight`);
    }
  }

  const constants =
    profile === undefined
      ? DEFAULT_PROFILE_CONSTANTS
      : (mergeConstants(DEFAULT_PROFILE_CONSTANTS, profile, "profile") as ProfileConstants);
  for (const level of HEAT_LEVELS) {
    const s = constants.heatSeeds[level];
    if (!(s.low <= s.sweetSpot && s.sweetSpot <= s.high && s.high <= 1)) {
      throw new Error(`engine_config: heat seed ${level} must satisfy low ≤ sweetSpot ≤ high ≤ 1`);
    }
  }
  return { version, dimensionWeights: weights, coarseBins: bins, profile: constants };
}

function parseCoarseBins(raw: unknown): Partial<Record<FlavourDimension, readonly number[]>> {
  if (!isRecord(raw)) throw new Error("engine_config: coarseBins must be an object");
  const out: Partial<Record<FlavourDimension, readonly number[]>> = {};
  for (const [dim, edges] of Object.entries(raw)) {
    if (!DIMENSION_SET.has(dim)) throw new Error(`engine_config: unknown dimension ${dim} in coarseBins`);
    if (!Array.isArray(edges) || edges.length + 1 < MIN_BINS || edges.length + 1 > MAX_BINS) {
      throw new Error(`engine_config: coarseBins.${dim} must give ${MIN_BINS}–${MAX_BINS} bins`);
    }
    let previous = 0;
    for (const e of edges) {
      if (typeof e !== "number" || !Number.isFinite(e) || e <= previous || e >= 1) {
        throw new Error(`engine_config: coarseBins.${dim} edges must be strictly ascending inside (0, 1)`);
      }
      previous = e;
    }
    out[dim as FlavourDimension] = [...(edges as number[])];
  }
  return out;
}
