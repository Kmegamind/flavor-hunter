// Issue #242: every taste-model constant from the constants table in docs/features/12-taste-model.md, in one
// config module, versioned with the engine version; provisional values are marked (AC-12-13, AC-12-14, AC-11-23).
import { describe, expect, it } from "vitest";

import { FLAVOUR_DIMENSIONS } from "../types";
import {
  BINNED_DIMENSIONS,
  CEILING_DIMENSIONS,
  CLOSENESS_DIMENSIONS,
  DIM_BIN_EDGES,
  PROVISIONAL_CONSTANTS,
  TASTE_CONSTANTS,
  TASTE_ENGINE_VERSION,
} from "./taste-constants";

/** The constants table of feature 12, one row per name (combined rows split). */
const TABLE: Record<string, unknown> = {
  W_CRAVE: 1.0,
  W_LIKE: 0.85,
  V_CRAVE: 1.0,
  V_LIKE: 0.3,
  V_NO: -0.3,
  SHRINK_K: 2,
  SLOT_WEIGHTS: {
    pattern_carrier: 1.0,
    main_plain: 1.0,
    pattern: 0.6,
    carrier: 0.6,
    main: 0.6,
    aroma: 0.6,
    texture: 0.3,
    format: 0.3,
  },
  DIST_SCALE: 0.3,
  SIM_L1_SHARE: 0.5,
  SCORE_KNN_SHARE: 0.8,
  TWIN_SIM: 0.8,
  NO_PENALTY: 0.3,
  CEIL_MARGIN: 0.05,
  SALTY_CEIL_MARGIN: 0.15,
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
};

describe("TASTE_CONSTANTS (feature 12 constants table)", () => {
  it.each(Object.entries(TABLE))("%s has the value in the table", (name, value) => {
    expect((TASTE_CONSTANTS as Record<string, unknown>)[name]).toEqual(value);
  });

  it("holds exactly the names in the table, nothing hidden", () => {
    expect(Object.keys(TASTE_CONSTANTS).sort()).toEqual(Object.keys(TABLE).sort());
  });

  it("is frozen, so no caller can change a constant at run time", () => {
    expect(Object.isFrozen(TASTE_CONSTANTS)).toBe(true);
    expect(Object.isFrozen(TASTE_CONSTANTS.SLOT_WEIGHTS)).toBe(true);
  });

  it("marks exactly the provisional rows of the table", () => {
    expect([...PROVISIONAL_CONSTANTS].sort()).toEqual(
      [
        "W_LIKE",
        "SCORE_KNN_SHARE",
        "P_FLOOR",
        "HOME_CARD_MAX",
        "NONHOME_COVERAGE_MIN",
        "TAG_POS_SHARE",
        "FAMILIAR_REST_DAYS",
        "GATED_UNLOCK",
        "SALTY_CEIL_MARGIN",
      ].sort(),
    );
  });

  it("keeps SALTY_CEIL_MARGIN above CEIL_MARGIN (AC-12-14)", () => {
    expect(TASTE_CONSTANTS.SALTY_CEIL_MARGIN).toBeGreaterThan(TASTE_CONSTANTS.CEIL_MARGIN);
  });

  it("is versioned with a non-empty engine version string", () => {
    expect(typeof TASTE_ENGINE_VERSION).toBe("string");
    expect(TASTE_ENGINE_VERSION.length).toBeGreaterThan(0);
  });
});

describe("layer-1 roles (AC-11-23, AC-12-13 to AC-12-15)", () => {
  it("closeness uses the 14 ranked dims: never salty (AC-12-14), bitter (ceiling only, AC-12-15) or serving_temp", () => {
    expect([...CLOSENESS_DIMENSIONS].sort()).toEqual(
      FLAVOUR_DIMENSIONS.filter((d) => !["salty", "bitter", "serving_temp"].includes(d)).sort(),
    );
    expect(CLOSENESS_DIMENSIONS).toHaveLength(14);
  });

  it("every dim except serving_temp can carry a learned ceiling, salty and bitter included", () => {
    expect([...CEILING_DIMENSIONS].sort()).toEqual(FLAVOUR_DIMENSIONS.filter((d) => d !== "serving_temp").sort());
  });

  it("hardness and elasticity are binned at 0.35 and 0.65 (decisions.md 2026-12-18)", () => {
    expect([...BINNED_DIMENSIONS].sort()).toEqual(["elasticity", "hardness"]);
    expect(DIM_BIN_EDGES).toEqual([0.35, 0.65]);
  });
});
