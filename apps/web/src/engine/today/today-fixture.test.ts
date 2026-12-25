// Issue #244: checks on the synthetic Today fixture (tests/taste/today-fixtures.ts), so the Today slot tests fail only
// for the engine, never for a fixture slip. These use the real #242 scoring (scoreDish, pEaten, replay) and pass before
// the Today engine exists. Hand arithmetic: .agent-handoff/244/tests.md.
import { describe, expect, it } from "vitest";

import { TASTE_CONSTANTS as K } from "../config/taste-constants";
import { eligible } from "../eligibility/eligibility";
import { makeRules } from "../eligibility/test-fixtures";
import { createProfile, pEaten, replay, scoreDish, similarity, type TasteEvent, type TasteProfile } from "../taste";
import {
  BASE,
  BITTER_TWIN,
  CN_RARE,
  CN_WELL,
  EXCL,
  EXCL_TWIN,
  EXP_1,
  EXP_2,
  EXP_LOWER,
  EXP_SAME_HI,
  EXP_SAME_LO,
  EXP_SAME_MID,
  FILLERS,
  HOME_1,
  HOME_2,
  HOT_TWIN,
  JP_LOW_FAR,
  JP_LOW_MID,
  JP_LOW_P,
  JP_MID,
  JP_OK,
  JP_TOP,
  LIKE2,
  LOVE,
  MY_SEA,
  NEW_WORLD,
  NH_50,
  NH_70,
  NH_90,
  NODATA_EXP,
  NODATA_TWIN,
  TW_HOME,
  TWIN_A,
  TWIN_B,
  TWIN_C,
  todayCatalog,
  toTodayEligibilityDish,
  withStatus,
  type TodaySynthetic,
} from "../../../tests/taste/today-fixtures";

const ALL: readonly TodaySynthetic[] = [
  ...BASE,
  LIKE2,
  JP_LOW_P,
  JP_LOW_MID,
  JP_LOW_FAR,
  JP_MID,
  JP_OK,
  JP_TOP,
  TW_HOME,
  MY_SEA,
  NODATA_TWIN,
  NODATA_EXP,
  EXP_SAME_HI,
  EXP_SAME_MID,
  EXP_SAME_LO,
  EXP_LOWER,
  BITTER_TWIN,
  HOT_TWIN,
  EXCL,
  EXCL_TWIN,
  NH_90,
  NH_70,
  NH_50,
];
const catalog = todayCatalog(ALL);

function profile(homes: readonly string[], events: readonly TasteEvent[]): TasteProfile {
  return replay(createProfile({ home_countries: homes }), events, catalog);
}
const LOVED = profile(["CN"], [{ kind: "answer", version_id: LOVE.version_id, answer: "crave" }]);
const score = (d: TodaySynthetic, p: TasteProfile = LOVED) => scoreDish(d, p, catalog).score;

describe("Today fixture: scores for the loved user (one Crave on LOVE)", () => {
  it("matches the hand arithmetic (score = 0.4 + 0.4667 x ov)", () => {
    const expected: [TodaySynthetic, number][] = [
      [LOVE, 0.8667],
      [TWIN_A, 0.8387],
      [TWIN_B, 0.7733],
      [TWIN_C, 0.7453],
      [EXP_1, 0.7173],
      [CN_WELL, 0.6893],
      [EXP_2, 0.6613],
      [HOME_1, 0.6333],
      [HOME_2, 0.484],
      [CN_RARE, 0.484],
      [FILLERS[0], 0.484],
      [JP_TOP, 0.6893],
      [JP_MID, 0.6333],
      [JP_LOW_P, 0.6893],
      [JP_OK, 0.484],
      [JP_LOW_MID, 0.6333],
      [JP_LOW_FAR, 0.484],
      [TW_HOME, 0.6613],
      [MY_SEA, 0.6333],
      [EXP_SAME_HI, 0.7173],
      [EXP_SAME_MID, 0.7173],
      [EXP_SAME_LO, 0.7173],
      [EXP_LOWER, 0.6613],
      [BITTER_TWIN, 0.8387],
      [HOT_TWIN, 0.7815],
      [EXCL_TWIN, 0.6893],
    ];
    for (const [d, s] of expected) expect(score(d), d.version_id).toBeCloseTo(s, 3);
  });

  it("orders the base world TWIN_A > TWIN_B > TWIN_C > EXP_1 > CN_WELL > EXP_2 > HOME_1 > HOME_2", () => {
    const order = [TWIN_A, TWIN_B, TWIN_C, EXP_1, CN_WELL, EXP_2, HOME_1, HOME_2].map((d) => score(d));
    for (let i = 1; i < order.length; i += 1) expect(order[i - 1]).toBeGreaterThan(order[i]);
  });

  it("HOT_TWIN outranks TWIN_B; EXCL_TWIN outranks EXP_2; EXCL_TWIN is a twin of EXCL", () => {
    expect(score(HOT_TWIN)).toBeGreaterThan(score(TWIN_B));
    expect(score(EXCL_TWIN)).toBeGreaterThan(score(EXP_2));
    expect(score(EXCL_TWIN)).toBeLessThan(score(EXP_1));
    expect(similarity(EXCL_TWIN, EXCL)).toBeGreaterThanOrEqual(K.TWIN_SIM);
  });

  it("a Wouldn't order answer on HOME_1 drops it below HOME_2 (0.3075 < 0.4747)", () => {
    const p = profile(["CN"], [
      { kind: "answer", version_id: LOVE.version_id, answer: "crave" },
      { kind: "answer", version_id: HOME_1.version_id, answer: "wouldnt_order" },
    ]);
    expect(score(HOME_1, p)).toBeCloseTo(0.3075, 3);
    expect(score(HOME_2, p)).toBeCloseTo(0.4747, 3);
  });

  it("with LOVE (Crave) and LIKE2 (Would order), LOVE scores higher", () => {
    const p = profile(["CN"], [
      { kind: "answer", version_id: LOVE.version_id, answer: "crave" },
      { kind: "answer", version_id: LIKE2.version_id, answer: "would_order" },
    ]);
    expect(score(LOVE, p)).toBeGreaterThan(score(LIKE2, p));
  });
});

describe("Today fixture: P(eaten)", () => {
  it("non-home rows, home rows and the floors sit where the tests need them", () => {
    const cn = LOVED;
    const jp = profile(["JP"], []);
    expect(pEaten(TWIN_A, cn)).toBeCloseTo(0.63, 6);
    expect(pEaten(HOME_1, cn)).toBeCloseTo(0.81, 6);
    expect(pEaten(CN_RARE, cn)).toBeCloseTo(0.27, 6);
    expect(pEaten(NODATA_TWIN, cn)).toBeLessThan(K.P_FLOOR);
    expect(pEaten(NODATA_EXP, cn)).toBeLessThan(K.P_FLOOR);
    expect(pEaten(JP_LOW_P, jp)).toBeLessThan(K.P_FAMILIAR_MIN);
    expect(pEaten(JP_MID, jp)).toBeGreaterThanOrEqual(K.P_FAMILIAR_MIN);
    expect(pEaten(JP_OK, jp)).toBeGreaterThanOrEqual(K.P_FAMILIAR_MIN);
    expect(pEaten(JP_TOP, jp)).toBeGreaterThanOrEqual(K.P_FAMILIAR_MIN);
    expect(pEaten(JP_LOW_MID, jp)).toBeCloseTo(0.27, 6);
    expect(pEaten(JP_LOW_FAR, jp)).toBeCloseTo(0.18, 6);
    expect(pEaten(JP_LOW_FAR, jp)).toBeGreaterThanOrEqual(K.P_FLOOR);
    expect(pEaten(MY_SEA, profile(["SG"], []))).toBeGreaterThanOrEqual(K.P_FAMILIAR_MIN);
    expect(pEaten(EXP_SAME_HI, cn)).toBeGreaterThan(pEaten(EXP_SAME_MID, cn));
    expect(pEaten(EXP_SAME_MID, cn)).toBeGreaterThan(pEaten(EXP_SAME_LO, cn));
    expect(pEaten(EXP_SAME_LO, cn)).toBeGreaterThanOrEqual(K.P_FLOOR);
  });

  it("new user: every NEW_WORLD score is 0; NH_90 > NH_70 >= P_FAMILIAR_MIN > NH_50", () => {
    const p = profile(["CN"], []);
    for (const d of NEW_WORLD) expect(score(d, p), d.version_id).toBe(0);
    expect(pEaten(NH_90, p)).toBeGreaterThan(pEaten(NH_70, p));
    expect(pEaten(NH_70, p)).toBeGreaterThanOrEqual(K.P_FAMILIAR_MIN);
    expect(pEaten(NH_50, p)).toBeLessThan(K.P_FAMILIAR_MIN);
  });
});

describe("Today fixture: rows", () => {
  it("version ids and families are unique across the fixture (the family rule tests set shared families on purpose)", () => {
    expect(new Set(ALL.map((d) => d.version_id)).size).toBe(ALL.length);
    expect(new Set(ALL.map((d) => d.family)).size).toBe(ALL.length);
  });

  it("every base row is a meal-eligible main that takes 30 minutes", () => {
    for (const d of BASE) {
      expect(d.meal_role, d.version_id).toBe("main");
      expect(d.meal_eligible, d.version_id).toBe(true);
      expect(d.make_time_min, d.version_id).toBe(30);
    }
  });

  it("toTodayEligibilityDish carries statuses into the real eligibility function", () => {
    const bad = withStatus(HOME_1, "egg_free", "unknown");
    expect(eligible(toTodayEligibilityDish(bad), makeRules(["egg_free"])).ok).toBe(false);
    expect(eligible(toTodayEligibilityDish(HOME_1), makeRules(["egg_free"])).ok).toBe(true);
  });
});
