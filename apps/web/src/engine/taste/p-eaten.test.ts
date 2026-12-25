// Issue #243: P(eaten), the familiarity channel. Spec: docs/features/12-taste-model.md AC-12-09 (rewritten
// 2026-12-24, spec-gap sweep and follow-up), with the personal adjustment of AC-12-06 / AC-12-07 (eaten = Crave or
// favourite, Would order, Wouldn't order, Eat this, cooked; Want to eat and No impression are not eaten) and P_CAP.
//
// Home score: for a China home (CN, HK, TW, MO) a China-region dish with a pop_home_CN value is a home dish scored
// by pop_home_CN; a China-region dish with no pop_home_CN takes the non-home path (P_GLOBAL_WEIGHT x pop_global, never
// 0.05). Other homes use pop_global as the home score (P_HOME_WEIGHT x pop_global). home_tier is not a score.
// Popularity field names and the no-data value 0.05: docs/features/11-data-model.md (first at commit 8519445).
// Expected values are hand-computed in .agent-handoff/243/tests.md (to 1e-9). Synthetic fixture only.
import { describe, expect, it } from "vitest";

import {
  FAMILIARITY_DISHES,
  FAM_CN_BRAISE,
  FAM_CN_BRAISE_ANSWER_1,
  FAM_CN_BRAISE_ANSWER_2,
  FAM_CN_EVERYDAY,
  FAM_CN_NO_HOME_SCORE,
  FAM_CN_RARE_AT_HOME,
  FAM_JP_EVERYDAY,
  FAM_TH_CURRY,
  FAM_TH_CURRY_ANSWER_1,
  FAM_TH_CURRY_ANSWER_2,
  FAM_TH_CURRY_TOP,
  FAM_TH_GRILL,
  FAM_TH_NODATA,
  FAM_TW_NOODLE,
  FAM_VN_SOUP,
  catalogOf,
  deepFreeze,
} from "../../../tests/taste/fixtures";
import { createProfile, pEaten, replay, type TasteEvent, type TasteProfile } from "./index";

const catalog = catalogOf(FAMILIARITY_DISHES);
const PRECISION = 9;

function profile(homes: readonly string[], events: readonly TasteEvent[] = []): TasteProfile {
  return replay(createProfile({ home_countries: homes }), events, catalog);
}

const crave = (version_id: string): TasteEvent => ({ kind: "answer", version_id, answer: "crave" });

describe("P(eaten) for dishes outside the user's homes (AC-12-09)", () => {
  it("is P_GLOBAL_WEIGHT x pop_global: 0.7 x 0.50 = 0.35", () => {
    expect(pEaten(FAM_TH_CURRY, profile(["JP"]))).toBeCloseTo(0.35, PRECISION);
  });

  it("counts a dish with no popularity data as obscure: pop_source none, pop_global 0.05 -> 0.7 x 0.05 = 0.035", () => {
    expect(FAM_TH_NODATA.pop_source).toBe("none");
    expect(pEaten(FAM_TH_NODATA, profile(["JP"]))).toBeCloseTo(0.035, PRECISION);
  });

  it("does not read pop_home_CN for a user with no China home: CN dish -> 0.7 x 0.90 = 0.63", () => {
    expect(pEaten(FAM_CN_EVERYDAY, profile(["JP"]))).toBeCloseTo(0.63, PRECISION);
  });

  it("uses the global formula for a non-Chinese dish of a China-home user: 0.7 x 0.50 = 0.35", () => {
    expect(pEaten(FAM_TH_CURRY, profile(["CN"]))).toBeCloseTo(0.35, PRECISION);
  });

  it("a user with no home: every dish takes the global formula", () => {
    expect(pEaten(FAM_JP_EVERYDAY, profile([]))).toBeCloseTo(0.56, PRECISION); // 0.7 x 0.80
    expect(pEaten(FAM_CN_EVERYDAY, profile([]))).toBeCloseTo(0.63, PRECISION); // 0.7 x 0.90
  });
});

describe("P(eaten) for dishes of a non-China home (AC-12-09: home score = pop_global)", () => {
  it("is P_HOME_WEIGHT x pop_global: 0.9 x 0.80 = 0.72 (not 0.7 x 0.80 = 0.56)", () => {
    expect(pEaten(FAM_JP_EVERYDAY, profile(["JP"]))).toBeCloseTo(0.72, PRECISION);
  });

  it("applies to a dish of any of several homes; other dishes keep the global formula", () => {
    const p = profile(["US", "JP"]);
    expect(pEaten(FAM_JP_EVERYDAY, p)).toBeCloseTo(0.72, PRECISION);
    expect(pEaten(FAM_TH_CURRY, p)).toBeCloseTo(0.35, PRECISION);
  });
});

describe("P(eaten) for a China home (CN, HK, TW, MO; AC-12-09)", () => {
  it("a China-region dish with pop_home_CN is a home dish scored by it: 0.9 x 0.60 = 0.54", () => {
    expect(pEaten(FAM_CN_EVERYDAY, profile(["CN"]))).toBeCloseTo(0.54, PRECISION);
  });

  it("uses only pop_home_CN, not the higher global figure and not the tier: 0.9 x 0.20 = 0.18 (not 0.63)", () => {
    expect(FAM_CN_RARE_AT_HOME.home_tier).toBe("rare");
    expect(pEaten(FAM_CN_RARE_AT_HOME, profile(["CN"]))).toBeCloseTo(0.18, PRECISION);
  });

  it.each(["HK", "TW", "MO"])("a %s home is a China home: CN dish 0.54", (home) => {
    expect(pEaten(FAM_CN_EVERYDAY, profile([home]))).toBeCloseTo(0.54, PRECISION);
  });

  it("the Taiwanese rows are China-region dishes: a CN-home user scores a TW row by pop_home_CN: 0.9 x 0.70 = 0.63", () => {
    expect(pEaten(FAM_TW_NOODLE, profile(["CN"]))).toBeCloseTo(0.63, PRECISION);
    expect(pEaten(FAM_TW_NOODLE, profile(["TW"]))).toBeCloseTo(0.63, PRECISION);
  });

  it("a China-region dish with no pop_home_CN is not a home dish: 0.7 x 0.60 = 0.42 (not 0.9 x 0.60, not 0.05)", () => {
    expect(FAM_CN_NO_HOME_SCORE.pop_home_CN).toBeNull();
    const v = pEaten(FAM_CN_NO_HOME_SCORE, profile(["CN"]));
    expect(v).toBeCloseTo(0.42, PRECISION);
    expect(v).not.toBeCloseTo(0.54, PRECISION);
  });

  it("holds when China is one of several homes; the other home scores by pop_global", () => {
    const p = profile(["JP", "CN"]);
    expect(pEaten(FAM_CN_EVERYDAY, p)).toBeCloseTo(0.54, PRECISION);
    expect(pEaten(FAM_JP_EVERYDAY, p)).toBeCloseTo(0.72, PRECISION);
  });
});

describe("P(eaten) times the personal adjustment (AC-12-06, AC-12-07)", () => {
  it("an eaten signal on (TH, curry) gives that family x1.3 and other TH families x1.1; other countries keep 1", () => {
    const p = profile(["JP"], [crave(FAM_TH_CURRY_ANSWER_1.version_id)]);
    expect(pEaten(FAM_TH_CURRY, p)).toBeCloseTo(0.455, PRECISION); // 0.35 x 1.3
    expect(pEaten(FAM_TH_GRILL, p)).toBeCloseTo(0.385, PRECISION); // 0.35 x 1.1
    expect(pEaten(FAM_VN_SOUP, p)).toBeCloseTo(0.35, PRECISION); // 0.35 x 1
  });

  it.each([
    ["Would order", { kind: "answer", version_id: FAM_TH_CURRY_ANSWER_1.version_id, answer: "would_order" }],
    ["Wouldn't order (the user knows the dish)", { kind: "answer", version_id: FAM_TH_CURRY_ANSWER_1.version_id, answer: "wouldnt_order" }],
    ["favourite", { kind: "favourite", version_id: FAM_TH_CURRY_ANSWER_1.version_id }],
    ["Eat this", { kind: "eat_this", version_id: FAM_TH_CURRY_ANSWER_1.version_id }],
    ["cooked", { kind: "cooked", version_id: FAM_TH_CURRY_ANSWER_1.version_id }],
  ] as [string, TasteEvent][])("%s is an eaten signal: 0.35 x 1.3 = 0.455, never 0.35 x 1.3 x 1.1 = 0.5005", (_n, e) => {
    const v = pEaten(FAM_TH_CURRY, profile(["JP"], [e]));
    expect(v).toBeCloseTo(0.455, PRECISION);
    expect(v).not.toBeCloseTo(0.5005, PRECISION);
  });

  it("Want to eat (saved) is not an eaten signal: P stays 0.35 and other TH families stay 0.35", () => {
    const p = profile(["JP"], [{ kind: "saved", version_id: FAM_TH_CURRY_ANSWER_1.version_id }]);
    expect(pEaten(FAM_TH_CURRY, p)).toBeCloseTo(0.35, PRECISION);
    expect(pEaten(FAM_TH_GRILL, p)).toBeCloseTo(0.35, PRECISION);
  });

  it("No impression lowers the family x0.5 and other families of the country x0.8 (never an eaten boost)", () => {
    const p = profile(["JP"], [{ kind: "answer", version_id: FAM_TH_CURRY_ANSWER_1.version_id, answer: "no_impression" }]);
    expect(pEaten(FAM_TH_CURRY, p)).toBeCloseTo(0.175, PRECISION); // 0.35 x 0.5
    expect(pEaten(FAM_TH_GRILL, p)).toBeCloseTo(0.28, PRECISION); // 0.35 x 0.8
  });

  it("applies to home dishes too: China home, CN braise 0.9 x 0.80 = 0.72, x1.3 after one eaten signal = 0.936", () => {
    expect(pEaten(FAM_CN_BRAISE, profile(["CN"]))).toBeCloseTo(0.72, PRECISION);
    const p = profile(["CN"], [crave(FAM_CN_BRAISE_ANSWER_1.version_id)]);
    expect(pEaten(FAM_CN_BRAISE, p)).toBeCloseTo(0.936, PRECISION);
  });
});

describe("P(eaten) cap (P_CAP, AC-12-07, AC-12-09)", () => {
  it("caps a home dish: 0.72 x 1.3 x 1.3 = 1.2168 -> 0.95", () => {
    const p = profile(["CN"], [crave(FAM_CN_BRAISE_ANSWER_1.version_id), crave(FAM_CN_BRAISE_ANSWER_2.version_id)]);
    expect(pEaten(FAM_CN_BRAISE, p)).toBeCloseTo(0.95, PRECISION);
  });

  it("caps a non-home dish: 0.7 x 1.0 = 0.70; one signal 0.91 (under the cap); two signals 1.183 -> 0.95", () => {
    const one = profile(["JP"], [crave(FAM_TH_CURRY_ANSWER_1.version_id)]);
    expect(pEaten(FAM_TH_CURRY_TOP, one)).toBeCloseTo(0.91, PRECISION);
    const two = profile(["JP"], [crave(FAM_TH_CURRY_ANSWER_1.version_id), crave(FAM_TH_CURRY_ANSWER_2.version_id)]);
    expect(pEaten(FAM_TH_CURRY_TOP, two)).toBeCloseTo(0.95, PRECISION);
  });
});

describe("pEaten is pure", () => {
  it("does not change its inputs and gives the same value twice", () => {
    const p = deepFreeze(profile(["JP"], [crave(FAM_TH_CURRY_ANSWER_1.version_id)]));
    const d = deepFreeze({ ...FAM_TH_CURRY });
    const first = pEaten(d, p);
    expect(pEaten(d, p)).toBe(first);
  });
});
