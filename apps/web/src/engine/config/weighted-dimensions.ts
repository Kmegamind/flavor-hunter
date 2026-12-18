// The weighted-dimension list with its evidence (issue #43, AC-11-23).
//
// An `engine_config` row (seeded from data/seed/engine_config.json) carries, next to what parseEngineConfig reads,
// the validation evidence for its list:
//   studies    study id -> where it is written up and which rule it applied
//   verdicts   dimension -> { verdict: pass | coarse | fail, alpha, ciLow, ciHigh, study }
//   offVector  dimension -> why it carries no weight although it may have passed (serving_temp, bitter)
// parseVerifiedEngineConfig refuses a list that weights a dimension without a recorded pass or coarse verdict, so
// no dimension can rank without evidence. The pipeline repeats these checks before loading
// (pipeline/src/flavor_pipeline/engine_config.py).
import { FLAVOUR_DIMENSIONS, type FlavourDimension } from "../types";
import { EXCLUDED_FROM_WEIGHTS, parseEngineConfig, type EngineConfig } from "../profile/config";

export type Verdict = "pass" | "coarse" | "fail";
const VERDICTS: readonly Verdict[] = ["pass", "coarse", "fail"];

export interface DimensionVerdict {
  readonly verdict: Verdict;
  /** Krippendorff's α and its 95 % CI from the study. */
  readonly alpha: number;
  readonly ciLow: number;
  readonly ciHigh: number;
  /** Key into `studies`. */
  readonly study: string;
}

export interface VerifiedEngineConfig {
  readonly config: EngineConfig;
  readonly verdicts: Readonly<Partial<Record<FlavourDimension, DimensionVerdict>>>;
  readonly offVector: Readonly<Partial<Record<FlavourDimension, string>>>;
}

/** Thresholds pre-registered for the #21 study (docs/research/2026-12-18-llm-self-consistency.md). */
const PASS_ALPHA = 0.8;
const MIN_ALPHA = 0.667;

/** pass: α ≥ 0.80 and CI lower bound ≥ 0.667; coarse: α ≥ 0.667 otherwise; fail: α < 0.667. */
export function verdictByRule(alpha: number, ciLow: number): Verdict {
  if (alpha >= PASS_ALPHA && ciLow >= MIN_ALPHA) return "pass";
  return alpha >= MIN_ALPHA ? "coarse" : "fail";
}

const DIMENSION_SET: ReadonlySet<string> = new Set(FLAVOUR_DIMENSIONS);

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function unitNumber(x: unknown, where: string): number {
  if (typeof x !== "number" || !Number.isFinite(x) || x < -1 || x > 1) {
    throw new Error(`engine_config: ${where} must be a number in [-1, 1]`);
  }
  return x;
}

function parseVerdict(dim: string, raw: unknown, studies: Record<string, unknown>): DimensionVerdict {
  if (!isRecord(raw)) throw new Error(`engine_config: verdicts.${dim} must be an object`);
  const { verdict, alpha, ciLow, ciHigh, study } = raw;
  if (!VERDICTS.includes(verdict as Verdict)) {
    throw new Error(`engine_config: verdicts.${dim}.verdict must be one of ${VERDICTS.join(", ")}`);
  }
  if (typeof study !== "string" || !isRecord(studies[study])) {
    throw new Error(`engine_config: verdicts.${dim} cites study ${String(study)}, which is not in studies`);
  }
  const v: DimensionVerdict = {
    verdict: verdict as Verdict,
    alpha: unitNumber(alpha, `verdicts.${dim}.alpha`),
    ciLow: unitNumber(ciLow, `verdicts.${dim}.ciLow`),
    ciHigh: unitNumber(ciHigh, `verdicts.${dim}.ciHigh`),
    study,
  };
  if (!(v.ciLow <= v.alpha && v.alpha <= v.ciHigh)) {
    throw new Error(`engine_config: verdicts.${dim} needs ciLow ≤ alpha ≤ ciHigh`);
  }
  if (v.verdict !== verdictByRule(v.alpha, v.ciLow)) {
    throw new Error(`engine_config: verdicts.${dim} says ${v.verdict}, but the rule gives ${verdictByRule(v.alpha, v.ciLow)}`);
  }
  return v;
}

/**
 * Parses an `engine_config` row (already JSON-decoded) and checks its evidence: every weighted dimension has a
 * recorded pass or coarse verdict, a coarse one ranks only through coarse bins, and serving_temp and bitter stay
 * off with their reason recorded. Throws on anything else.
 */
export function parseVerifiedEngineConfig(raw: unknown): VerifiedEngineConfig {
  if (!isRecord(raw)) throw new Error("engine_config: must be an object");
  const config = parseEngineConfig(raw);
  const { studies, verdicts: rawVerdicts, offVector: rawOff } = raw;
  if (!isRecord(studies)) throw new Error("engine_config: studies must be an object");
  if (!isRecord(rawVerdicts)) throw new Error("engine_config: verdicts must be an object");
  if (!isRecord(rawOff)) throw new Error("engine_config: offVector must be an object");

  const verdicts: Partial<Record<FlavourDimension, DimensionVerdict>> = {};
  for (const [dim, v] of Object.entries(rawVerdicts)) {
    if (!DIMENSION_SET.has(dim)) throw new Error(`engine_config: unknown dimension ${dim} in verdicts`);
    verdicts[dim as FlavourDimension] = parseVerdict(dim, v, studies);
  }

  for (const dim of Object.keys(config.dimensionWeights) as FlavourDimension[]) {
    const v = verdicts[dim];
    if (v === undefined) throw new Error(`engine_config: ${dim} carries weight but has no recorded verdict (AC-11-23)`);
    if (v.verdict === "fail") throw new Error(`engine_config: ${dim} carries weight but its verdict is fail`);
    if (v.verdict === "coarse" && config.coarseBins[dim] === undefined) {
      throw new Error(`engine_config: ${dim} is coarse in ${v.study} and needs coarse bins to carry weight`);
    }
  }

  const offVector: Partial<Record<FlavourDimension, string>> = {};
  for (const [dim, reason] of Object.entries(rawOff)) {
    if (!DIMENSION_SET.has(dim)) throw new Error(`engine_config: unknown dimension ${dim} in offVector`);
    if (typeof reason !== "string" || reason.trim() === "") {
      throw new Error(`engine_config: offVector.${dim} must give a reason`);
    }
    if (config.dimensionWeights[dim as FlavourDimension] !== undefined) {
      throw new Error(`engine_config: ${dim} is in offVector but carries weight`);
    }
    offVector[dim as FlavourDimension] = reason;
  }
  for (const dim of EXCLUDED_FROM_WEIGHTS) {
    if (offVector[dim] === undefined) throw new Error(`engine_config: ${dim} needs its reason in offVector`);
  }
  return { config, verdicts, offVector };
}
