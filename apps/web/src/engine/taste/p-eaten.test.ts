// Issue #243: P(eaten), the familiarity channel (AC-12-09), with the personal adjustment of AC-12-06 / AC-12-07 and
// the cap P_CAP. Spec: docs/features/12-taste-model.md, plus the owner instruction of 2026-12-24 (not yet in 12):
// for a user whose home is China, a Chinese dish's home score is pop_home_CN only.
//
// Popularity field names (pop_global, pop_source, pop_home_CN, pop_home_CN_source, home_tier) and the no-data value
// 0.05 come from docs/features/11-data-model.md at commit 8519445 on the #258 branch.
//
// The home tier score for non-China homes is open question 1 of feature 12: no number is specified. `pEaten` takes
// it as a function, and these tests pass TEST_TIER_SCORE, arbitrary test inputs that are NOT spec values; they only
// show which formula is used. Expected values are hand-computed in .agent-handoff/243/tests.md (to 1e-9).
// Synthetic fixture only (tests/taste/fixtures.ts).
import { describe, expect, it } from "vitest";

import {
  FAMILIARITY_DISHES,
  FAM_CN_BRAISE,
  FAM_CN_BRAISE_ANSWER_1,
  FAM_CN_BRAISE_ANSWER_2,
  FAM_CN_EVERYDAY,
  FAM_CN_RARE_AT_HOME,
  FAM_JP_EVERYDAY,
  FAM_TH_CURRY,
  FAM_TH_CURRY_ANSWER_1,
  FAM_TH_CURRY_ANSWER_2,
  FAM_TH_CURRY_TOP,
  FAM_TH_GRILL,
  FAM_TH_NODATA,
  FAM_VN_SOUP,
  catalogOf,
  deepFreeze,
  type HomeTier,
} from "../../../tests/taste/fixtures";
import { createProfile, pEaten, replay, type TasteEvent, type TasteProfile } from "./index";

const catalog = catalogOf(FAMILIARITY_DISHES);
const PRECISION = 9;

/** Arbitrary test inputs, NOT spec values (feature 12 open question 1). Only used for non-China home dishes. */
const TEST_TIER_VALUES: Readonly<Record<HomeTier, number>> = { everyday: 0.8, well_known: 0.6, regional: 0.4, rare: 0.2 };
const TEST_TIER_SCORE = (d: { readonly home_tier: HomeTier | null }): number =>
  d.home_tier === null ? 0 : TEST_TIER_VALUES[d.home_tier];
/** A tier score that would give a different answer if it were (wrongly) used for a Chinese dish of a China home. */
const MAX_TIER_SCORE = (): number => 1;

function profile(homes: readonly string[], events: readonly TasteEvent[] = []): TasteProfile {
  return replay(createProfile({ home_countries: homes }), events, catalog);
}

const crave = (version_id: string): TasteEvent => ({ kind: "answer", version_id, answer: "crave" });

describe("P(eaten) for dishes outside the user's homes (AC-12-09)", () => {
  it("is P_GLOBAL_WEIGHT x pop_global: 0.7 x 0.50 = 0.35", () => {
    expect(pEaten(FAM_TH_CURRY, profile(["JP"]), TEST_TIER_SCORE)).toBeCloseTo(0.35, PRECISION);
  });

  it("counts a dish with no popularity data as obscure: pop_source none, pop_global 0.05 -> 0.7 x 0.05 = 0.035", () => {
    expect(FAM_TH_NODATA.pop_source).toBe("none");
    expect(pEaten(FAM_TH_NODATA, profile(["JP"]), TEST_TIER_SCORE)).toBeCloseTo(0.035, PRECISION);
  });

  it("does not read pop_home_CN for a user whose home is not China: CN dish -> 0.7 x 0.90 = 0.63", () => {
    expect(pEaten(FAM_CN_EVERYDAY, profile(["JP"]), TEST_TIER_SCORE)).toBeCloseTo(0.63, PRECISION);
  });

  it("uses the global formula for a non-Chinese dish of a China-home user: 0.7 x 0.50 = 0.35", () => {
    expect(pEaten(FAM_TH_CURRY, profile(["CN"]), TEST_TIER_SCORE)).toBeCloseTo(0.35, PRECISION);
  });
});

describe("P(eaten) for dishes of the user's homes (AC-12-09)", () => {
  it("is P_HOME_WEIGHT x the home tier score, not the global formula: 0.9 x 0.8 = 0.72 (not 0.7 x 1.0)", () => {
    expect(pEaten(FAM_JP_EVERYDAY, profile(["JP"]), TEST_TIER_SCORE)).toBeCloseTo(0.72, PRECISION);
  });

  it("applies to a dish of any of several homes; other dishes keep the global formula", () => {
    const p = profile(["US", "JP"]);
    expect(pEaten(FAM_JP_EVERYDAY, p, TEST_TIER_SCORE)).toBeCloseTo(0.72, PRECISION);
    expect(pEaten(FAM_TH_CURRY, p, TEST_TIER_SCORE)).toBeCloseTo(0.35, PRECISION);
  });
});

describe("P(eaten) of a Chinese dish for a user whose home is China (owner instruction 2026-12-24)", () => {
  it("uses pop_home_CN as the home score, never the tier score: 0.9 x 0.60 = 0.54", () => {
    expect(pEaten(FAM_CN_EVERYDAY, profile(["CN"]), MAX_TIER_SCORE)).toBeCloseTo(0.54, PRECISION);
  });

  it("uses only pop_home_CN, not the higher global figure: 0.9 x 0.20 = 0.18 (not 0.7 x 0.90 = 0.63)", () => {
    expect(pEaten(FAM_CN_RARE_AT_HOME, profile(["CN"]), MAX_TIER_SCORE)).toBeCloseTo(0.18, PRECISION);
  });

  it("holds when China is one of several homes; the other home uses its tier score", () => {
    const p = profile(["JP", "CN"]);
    expect(pEaten(FAM_CN_EVERYDAY, p, TEST_TIER_SCORE)).toBeCloseTo(0.54, PRECISION);
    expect(pEaten(FAM_JP_EVERYDAY, p, TEST_TIER_SCORE)).toBeCloseTo(0.72, PRECISION);
  });
});

describe("P(eaten) times the personal adjustment (AC-12-06, AC-12-07)", () => {
  it("an eaten signal on (TH, curry) gives that family x1.3 and other TH families x1.1; other countries keep 1", () => {
    const p = profile(["JP"], [crave(FAM_TH_CURRY_ANSWER_1.version_id)]);
    expect(pEaten(FAM_TH_CURRY, p, TEST_TIER_SCORE)).toBeCloseTo(0.455, PRECISION); // 0.35 x 1.3
    expect(pEaten(FAM_TH_GRILL, p, TEST_TIER_SCORE)).toBeCloseTo(0.385, PRECISION); // 0.35 x 1.1
    expect(pEaten(FAM_VN_SOUP, p, TEST_TIER_SCORE)).toBeCloseTo(0.35, PRECISION); // 0.35 x 1
  });

  it("never multiplies the family and the country boost together on one dish: 0.455, not 0.35 x 1.3 x 1.1 = 0.5005", () => {
    const p = profile(["JP"], [{ kind: "eat_this", version_id: FAM_TH_CURRY_ANSWER_1.version_id }]);
    const v = pEaten(FAM_TH_CURRY, p, TEST_TIER_SCORE);
    expect(v).toBeCloseTo(0.455, PRECISION);
    expect(v).not.toBeCloseTo(0.5005, PRECISION);
  });

  it("No impression lowers the family x0.5 and other families of the country x0.8", () => {
    const p = profile(["JP"], [{ kind: "answer", version_id: FAM_TH_CURRY_ANSWER_1.version_id, answer: "no_impression" }]);
    expect(pEaten(FAM_TH_CURRY, p, TEST_TIER_SCORE)).toBeCloseTo(0.175, PRECISION); // 0.35 x 0.5
    expect(pEaten(FAM_TH_GRILL, p, TEST_TIER_SCORE)).toBeCloseTo(0.28, PRECISION); // 0.35 x 0.8
  });

  it("applies to home dishes too: China home, CN braise 0.9 x 0.80 = 0.72, x1.3 after one eaten signal = 0.936", () => {
    expect(pEaten(FAM_CN_BRAISE, profile(["CN"]), MAX_TIER_SCORE)).toBeCloseTo(0.72, PRECISION);
    const p = profile(["CN"], [crave(FAM_CN_BRAISE_ANSWER_1.version_id)]);
    expect(pEaten(FAM_CN_BRAISE, p, MAX_TIER_SCORE)).toBeCloseTo(0.936, PRECISION);
  });
});

describe("P(eaten) cap (P_CAP, AC-12-07)", () => {
  it("caps a home dish: 0.72 x 1.3 x 1.3 = 1.2168 -> 0.95", () => {
    const p = profile(["CN"], [crave(FAM_CN_BRAISE_ANSWER_1.version_id), crave(FAM_CN_BRAISE_ANSWER_2.version_id)]);
    expect(pEaten(FAM_CN_BRAISE, p, MAX_TIER_SCORE)).toBeCloseTo(0.95, PRECISION);
  });

  it("caps a non-home dish: 0.7 x 1.0 = 0.70; one signal 0.91 (under the cap); two signals 1.183 -> 0.95", () => {
    const one = profile(["JP"], [crave(FAM_TH_CURRY_ANSWER_1.version_id)]);
    expect(pEaten(FAM_TH_CURRY_TOP, one, TEST_TIER_SCORE)).toBeCloseTo(0.91, PRECISION);
    const two = profile(["JP"], [crave(FAM_TH_CURRY_ANSWER_1.version_id), crave(FAM_TH_CURRY_ANSWER_2.version_id)]);
    expect(pEaten(FAM_TH_CURRY_TOP, two, TEST_TIER_SCORE)).toBeCloseTo(0.95, PRECISION);
  });
});

describe("pEaten is pure", () => {
  it("does not change its inputs and gives the same value twice", () => {
    const p = deepFreeze(profile(["JP"], [crave(FAM_TH_CURRY_ANSWER_1.version_id)]));
    const d = deepFreeze({ ...FAM_TH_CURRY });
    const first = pEaten(d, p, TEST_TIER_SCORE);
    expect(pEaten(d, p, TEST_TIER_SCORE)).toBe(first);
  });
});
