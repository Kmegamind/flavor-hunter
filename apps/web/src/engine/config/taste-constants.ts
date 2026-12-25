// The taste-model constants (issue 242): the "Constants" table of docs/features/12-taste-model.md, written once.
//
// This is the only place a table value lives in src/. Every taste module reads it through TASTE_CONSTANTS; a guard
// test (taste-constants.test.ts) parses the markdown table and fails when the doc and this file drift apart, or
// when a module outside this file declares a table name again. Paired rows of the table ("A / B") are split into
// one name each. Change a value here and in the table together, and bump TASTE_ENGINE_VERSION (stored with every
// pick as `engine_version`, AC-11-23).
import { FLAVOUR_DIMENSIONS, type FlavourDimension } from "../types";

/** Version of the taste rules and constants below; stored with every pick (`engine_version`, AC-11-23). */
export const TASTE_ENGINE_VERSION = "taste-2026-12-24.2";

const SLOT_WEIGHT_TABLE = Object.freeze({
  pattern_carrier: 1.0,
  main_plain: 1.0,
  pattern: 0.6,
  carrier: 0.6,
  main: 0.6,
  aroma: 0.6,
  texture: 0.3,
  format: 0.3,
});

export const TASTE_CONSTANTS = Object.freeze({
  W_CRAVE: 1.0,
  W_LIKE: 0.85,
  V_CRAVE: 1.0,
  V_LIKE: 0.3,
  V_NO: -0.3,
  SHRINK_K: 2,
  SLOT_WEIGHTS: SLOT_WEIGHT_TABLE,
  DIST_SCALE: 0.3,
  SIM_L1_SHARE: 0.5,
  SCORE_KNN_SHARE: 0.8,
  TWIN_SIM: 0.8,
  NO_PENALTY: 0.3,
  CEIL_MARGIN: 0.05,
  SALTY_CEIL_MARGIN: 0.15,
  BITTER_LED_MIN: 0.5,
  DIM_BIN_EDGES: Object.freeze([0.35, 0.65] as const),
  P_HOME_WEIGHT: 0.9,
  P_GLOBAL_WEIGHT: 0.7,
  P_GATE_ONBOARDING: 0.6,
  P_GATE_BATCH: 0.4,
  P_FAMILIAR_MIN: 0.4,
  FAMILIAR_REST_DAYS: 14,
  P_FLOOR: 0.15,
  P_CAP: 0.95,
  NOIMP_FAMILY_MULT: 0.5,
  NOIMP_COUNTRY_MULT: 0.8,
  EATEN_FAMILY_MULT: 1.3,
  EATEN_COUNTRY_MULT: 1.1,
  NOIMP_STREAK: 3,
  STAPLE_P: 0.8,
  NO_IMPRESSION_COOLDOWN_DAYS: 60,
  NO_IMPRESSION_MAX_REASKS: 2,
  ONBOARDING_CARDS: 10,
  SWIPE_BATCH_SIZE: 5,
  HOME_CARD_MAX: 6,
  NONHOME_COVERAGE_MIN: 2,
  GATED_UNLOCK: 3,
  TAG_MIN_EVIDENCE: 3,
  TAG_MAX_SHOWN: 5,
  TAG_POS_SHARE: 0.75,
  LADDER_STEP: 0.15,
  SURPRISE_P_MIN: 0.1,
  ONBOARDING_REPLACEMENTS_MAX: 3,
  HOME_REGION_FALLBACK_MIN: 3,
  AROMA_SOURCES_MAX: 2,
  AROMA_SOURCE_MIN: 0.3,
  TAG_EVIDENCE_CRAVE: 3,
  TAG_EVIDENCE_LIKE: 1,
  TAG_EXAMPLE_MAX_TAGS: 2,
  TAG_MAIN_PREFIX_MIN: 3,
  TAG_MAIN_CRAVE_MIN: 3,
  TAG_MAIN_PATTERNS_MIN: 2,
  TAG_EXAMPLES_MIN: 2,
  TAG_EXAMPLES_MAX: 3,
  TAG_WOK_HEI_ROASTED_MIN: 0.4,
  TAG_SOURCE_MIN: 0.5,
  TAG_SOURCE_SPAN_MIN: 2,
  TAG_NAME_MAX_WORDS_WITH_MAIN: 4,
  COOK_TIME_LIMIT_PECKISH_MIN: 15,
  COOK_TIME_LIMIT_HUNGRY_MIN: 45,
  COOK_TIME_LIMIT_STARVING_MIN: 25,
});

export type TasteConstantName = keyof typeof TASTE_CONSTANTS;

/** Rows marked "Provisional" in the table: fitted to one tester or owner-approved for now; recalibrate later. */
export const PROVISIONAL_CONSTANTS: readonly TasteConstantName[] = Object.freeze([
  "W_LIKE",
  "SCORE_KNN_SHARE",
  "SALTY_CEIL_MARGIN",
  "BITTER_LED_MIN",
  "FAMILIAR_REST_DAYS",
  "P_FLOOR",
  "HOME_CARD_MAX",
  "NONHOME_COVERAGE_MIN",
  "GATED_UNLOCK",
  "TAG_POS_SHARE",
  "LADDER_STEP",
  "SURPRISE_P_MIN",
] as const);

/**
 * Floating-point precision, not a model constant (it is not in the feature 12 table and tunes nothing): computed
 * ceilings and block points are rounded to this many decimals, so a grid sum such as 0.7 - 0.05
 * (0.6499999999999999 in floating point) is stored as 0.65 and a dish exactly at it is kept (AC-12-12, AC-12-14).
 * Catalog dims sit on a 0.05 grid, far coarser than this.
 */
export const DIM_FLOAT_DECIMALS = 9;

/** `v` rounded to DIM_FLOAT_DECIMALS decimals (removes floating-point noise from sums of grid values). */
export function roundDim(v: number): number {
  const scale = 10 ** DIM_FLOAT_DECIMALS;
  return Math.round(v * scale) / scale;
}

/** Layer-3 slot names, in the order of the SLOT_WEIGHTS row. */
export type SlotName = keyof typeof SLOT_WEIGHT_TABLE;
export const SLOT_NAMES = Object.freeze(Object.keys(SLOT_WEIGHT_TABLE) as SlotName[]);

// Layer-1 roles (AC-11-23): salty is a wide-margin ceiling only (AC-12-14), bitter a ceiling only (AC-12-15),
// serving_temp has no role. Every other dim counts in closeness and may carry a ceiling.
const NOT_IN_CLOSENESS: readonly FlavourDimension[] = ["salty", "bitter", "serving_temp"];
const NO_CEILING: readonly FlavourDimension[] = ["serving_temp"];

/** The dims layer-1 closeness runs over (AC-12-13): 14 of the 17. */
export const CLOSENESS_DIMENSIONS: readonly FlavourDimension[] = Object.freeze(
  FLAVOUR_DIMENSIONS.filter((d) => !NOT_IN_CLOSENESS.includes(d)),
);

/** The dims that can carry a learned ceiling (AC-12-05, AC-12-14, AC-12-15): 16 of the 17. */
export const CEILING_DIMENSIONS: readonly FlavourDimension[] = Object.freeze(
  FLAVOUR_DIMENSIONS.filter((d) => !NO_CEILING.includes(d)),
);

/** Dims compared by bin centre, binned by TASTE_CONSTANTS.DIM_BIN_EDGES (AC-12-13). */
export const BINNED_DIMENSIONS: readonly FlavourDimension[] = Object.freeze(["hardness", "elasticity"] as const);
