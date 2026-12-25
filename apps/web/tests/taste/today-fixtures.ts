// Synthetic Today fixture (issue #244: Today's 6 slots on the taste engine). Spec: docs/features/12-taste-model.md
// AC-12-12, AC-12-13, AC-12-15 to AC-12-18, AC-12-23, AC-12-24, AC-12-27; docs/features/02-today.md AC-02-04,
// AC-02-05, AC-02-11 to AC-02-13, AC-02-18, AC-02-40.
//
// Every row is built with `dish()` from ./fixtures (the frozen field list of 11-data-model, popularity fields as on
// the #258 branch) plus the three Today fields the card stack does not read: `meal_role` (the catalog meal role, for
// Peckish and the never-on-Today roles of AC-02-05), `region` (the cuisine region, for the home fallback of AC-12-27 /
// AC-02-11) and `name` (the shared English name, for the template reason of AC-12-18). All values are invented.
//
// Scoring arithmetic (worked by hand in .agent-handoff/244/tests.md and re-checked at run time with the real
// scoreDish in today-fixture.test.ts). Every row below has the same layer-1 vector (BASE_DIMS, closeness 1 between any
// two rows) unless it says otherwise, and the same flavour sources (`AROMA`), so it matches every other row on aroma
// under any aroma rule. The slot weights sum to 5.0 (pattern x carrier 1.0, main x plain 1.0, pattern 0.6,
// carrier 0.6, main 0.6, aroma 0.6, texture 0.3, format 0.3). For the "loved" user (one Crave on LOVE):
//   ov  = share of slot weight on which x matches LOVE
//   sim = 0.5 x 1 + 0.5 x ov
//   C[s, LOVE's value] = 1 / (1 + 2) = 1/3, every other value 0, so combination = ov / 3
//   score = 0.8 x sim + 0.2 x ov / 3 = 0.4 + 0.4667 x ov
// which gives: LOVE itself 0.8667, TWIN_A 0.8387, TWIN_B 0.7733, TWIN_C 0.7453, EXP_1 0.7173, CN_WELL 0.6893,
// EXP_2 0.6613, HOME_1 0.6333, HOME_2 / CN_REG / CN_RARE / fillers 0.4840.
import type { Dish, MealRole } from "../../src/engine/types";
import { dish, toEligibilityDish, type SyntheticDish } from "./fixtures";

type DishArgs = Parameters<typeof dish>[0];

/** A Today row: the synthetic catalog row plus meal role, cuisine region and name. */
export interface TodaySynthetic extends SyntheticDish {
  readonly meal_role: MealRole;
  readonly region: string;
  readonly name: string;
  readonly make_time_min: number;
}

export interface TodayArgs extends DishArgs {
  meal_role?: MealRole;
  region?: string;
  name?: string;
  make_time_min?: number;
}

/** Cuisine region by country for the rows below (the catalog's `region`; invented grouping, places table stand-in). */
export const REGION_OF: Readonly<Record<string, string>> = {
  CN: "China",
  TW: "China",
  HK: "China",
  MO: "China",
  JP: "East Asia",
  KR: "East Asia",
  SG: "Southeast Asia",
  MY: "Southeast Asia",
  TH: "Southeast Asia",
  VN: "Southeast Asia",
};

/** The same two aroma-family sources on every row (citrusy 0.8, herbal 0.6). */
export const AROMA: [string, string] = ["citrusy", "herbal"];

export function tdish(a: TodayArgs): TodaySynthetic {
  const { meal_role, region, name, make_time_min, ...rest } = a;
  const base = dish(rest);
  return {
    ...base,
    meal_role: meal_role ?? "main",
    region: region ?? REGION_OF[a.country] ?? `${a.country} region`,
    name: name ?? base.concept_id.replace(/_/g, " "),
    make_time_min: make_time_min ?? base.make_time_min,
  };
}

/** A copy of `d` with other Today fields (and, when given, other dietary statuses). */
export function withFields(d: TodaySynthetic, f: Partial<TodaySynthetic>): TodaySynthetic {
  return { ...d, ...f };
}

/** `d` with one dietary status changed. */
export function withStatus(
  d: TodaySynthetic,
  rule: keyof SyntheticDish["dietary"],
  status: SyntheticDish["dietary"][keyof SyntheticDish["dietary"]],
): TodaySynthetic {
  return { ...d, dietary: { ...d.dietary, [rule]: status } };
}

export function todayCatalog(dishes: readonly TodaySynthetic[]): ReadonlyMap<string, TodaySynthetic> {
  const m = new Map<string, TodaySynthetic>();
  for (const d of dishes) {
    if (m.has(d.version_id)) throw new Error(`fixture: duplicate ${d.version_id}`);
    m.set(d.version_id, d);
  }
  return m;
}

/** The row as the shared eligibility function (07) reads it, with its own meal role, region and make time. */
export function toTodayEligibilityDish(d: TodaySynthetic): Dish {
  return { ...toEligibilityDish(d), mealRole: d.meal_role, region: d.region, makeTimeMin: d.make_time_min };
}

// ---- The loved dish and its neighbours ----

export const LOVE_ARGS: TodayArgs = {
  id: "love/common",
  country: "AU",
  family: "au_love",
  pattern: "sweet_savoury",
  carrier: "braise_sauce",
  main: "pork",
  aroma: AROMA,
  format: "rice_plate",
  pop_global: 0.8,
  name: "Sticky pork rice",
};

/** The user's Crave (rested 30 days in the base events). AU, P(eaten) 0.7 x 0.8 = 0.56. */
export const LOVE = tdish(LOVE_ARGS);

/** Differs from LOVE in format only: ov 0.94, sim 0.97, score 0.8387. KR, P 0.63. */
export const TWIN_A = tdish({ ...LOVE_ARGS, id: "twin_a/common", country: "KR", family: "kr_twin", format: "plate", pop_global: 0.9, name: "Pork plate" });
/** Differs in main x plain: ov 0.80, sim 0.90, score 0.7733. TH, P 0.63. */
export const TWIN_B = tdish({ ...LOVE_ARGS, id: "twin_b/common", country: "TH", family: "th_twin", seasoned: "plain", pop_global: 0.9 });
/** Differs in main x plain and format: ov 0.74, sim 0.87, score 0.7453. Pattern answered, so never explore. VN. */
export const TWIN_C = tdish({ ...LOVE_ARGS, id: "twin_c/common", country: "VN", family: "vn_twin", seasoned: "plain", format: "plate", pop_global: 0.9 });
/** New pattern (pattern, pattern x carrier differ): ov 0.68, sim 0.84, score 0.7173. MX. */
export const EXP_1 = tdish({ ...LOVE_ARGS, id: "exp_1/common", country: "MX", family: "mx_exp", pattern: "smoky_chili", pop_global: 0.9 });
/** New pattern and carrier: ov 0.56, sim 0.78, score 0.6613. PE. */
export const EXP_2 = tdish({ ...LOVE_ARGS, id: "exp_2/common", country: "PE", family: "pe_exp", pattern: "sour_herbal", carrier: "broth", pop_global: 0.9 });

// ---- China home rows (home CN, HK, TW or MO; china_tier = home_tier) ----

/** Everyday. Shares main, main x plain, aroma, texture with LOVE: ov 0.50, score 0.6333. P 0.9 x 0.9 = 0.81. */
export const HOME_1 = tdish({
  id: "home_1/common",
  country: "CN",
  family: "cn_home_1",
  pattern: "cn_pat_1",
  carrier: "broth",
  main: "pork",
  aroma: AROMA,
  format: "noodle_soup",
  home_tier: "everyday",
  pop_home_CN: 0.9,
  name: "Pork noodle soup",
});
/** Everyday. Shares aroma and texture only: ov 0.18, score 0.4840. */
export const HOME_2 = tdish({
  id: "home_2/common",
  country: "CN",
  family: "cn_home_2",
  pattern: "cn_pat_2",
  carrier: "broth",
  main: "noodle",
  aroma: AROMA,
  format: "noodle_soup",
  home_tier: "everyday",
  pop_home_CN: 0.9,
});
/** Well known, scores above both everyday rows: differs from LOVE in carrier and format, ov 0.62, score 0.6893. */
export const CN_WELL = tdish({
  ...LOVE_ARGS,
  id: "cn_well/common",
  country: "CN",
  family: "cn_well",
  carrier: "broth",
  format: "noodle_soup",
  home_tier: "well_known",
  pop_home_CN: 0.9,
  name: "Braised pork noodle",
});
/** Regional, ov 0.18. */
export const CN_REG = tdish({
  id: "cn_reg/common",
  country: "CN",
  family: "cn_reg",
  pattern: "cn_pat_reg",
  carrier: "dressed",
  main: "fish",
  aroma: AROMA,
  format: "plate",
  home_tier: "regional",
  pop_home_CN: 0.6,
});
/** Rare, low home popularity (P 0.9 x 0.3 = 0.27): the China tier rule has no P(eaten) floor. ov 0.18. */
export const CN_RARE = tdish({
  id: "cn_rare/common",
  country: "CN",
  family: "cn_rare",
  pattern: "cn_pat_rare",
  carrier: "wrap",
  main: "lamb",
  aroma: AROMA,
  format: "wrap_bread",
  home_tier: "rare",
  pop_home_CN: 0.3,
});

/** Low-scoring non-home rows (ov 0.18, score 0.4840, P 0.63), each its own country, family and pattern. */
export const FILLERS: readonly TodaySynthetic[] = [
  ["IT", "beef", "fried_dry", "skewer_handheld"],
  ["FR", "fish", "dressed", "salad"],
  ["ES", "chicken", "wrap", "wrap_bread"],
  ["GR", "lamb", "dry_stirfry", "pancake"],
].map(([country, main, carrier, format], i) =>
  tdish({
    id: `filler_${i}/common`,
    country,
    family: `filler_fam_${i}`,
    pattern: `filler_pat_${i}`,
    carrier,
    main,
    aroma: AROMA,
    format,
    pop_global: 0.9,
  }),
);

/** The base world: home CN, one rested Crave (LOVE). */
export const BASE: readonly TodaySynthetic[] = [
  LOVE,
  TWIN_A,
  TWIN_B,
  TWIN_C,
  EXP_1,
  EXP_2,
  HOME_1,
  HOME_2,
  CN_WELL,
  CN_REG,
  CN_RARE,
  ...FILLERS,
];

/** A filler-shaped row (ov 0.18 with LOVE, score 0.4840 for the loved user) with its own pattern and family. */
function farRow(id: string, country: string, extra: Partial<TodayArgs> = {}): TodaySynthetic {
  return tdish({
    id: `${id}/common`,
    country,
    family: `${id}_fam`,
    pattern: `${id}_pat`,
    carrier: "thick_stew",
    main: "lentil",
    aroma: AROMA,
    format: "soup_stew_bowl",
    pop_global: 0.9,
    ...extra,
  });
}

/** A second Liked dish, far from LOVE (ov 0.18). Answered Would order in the tests that use it. IN, P 0.63. */
export const LIKE2 = farRow("like2", "IN");

// ---- Other homes (AC-12-27): P(eaten) = 0.9 x pop_global for the home country ----

/** Scores 0.6893 (differs from LOVE in carrier, format) but P 0.9 x 0.40 = 0.36 < P_FAMILIAR_MIN. */
export const JP_LOW_P = tdish({ ...LOVE_ARGS, id: "jp_low_p/common", country: "JP", family: "jp_low_p", carrier: "broth", format: "plate", pop_global: 0.4 });
/** HOME_1 shape (ov 0.50, score 0.6333); P 0.9 x 0.45 = 0.405. */
export const JP_MID = tdish({
  id: "jp_mid/common",
  country: "JP",
  family: "jp_mid",
  pattern: "jp_mid_pat",
  carrier: "broth",
  main: "pork",
  aroma: AROMA,
  format: "noodle_soup",
  pop_global: 0.45,
});
/** Far row (score 0.4840); P 0.9 x 0.5 = 0.45. */
export const JP_OK = farRow("jp_ok", "JP", { pop_global: 0.5 });
/** Score 0.6893 (differs from LOVE in carrier and format); P 0.9 x 0.6 = 0.54: beats HOME_1 (0.6333) for CN + JP. */
export const JP_TOP = tdish({ ...LOVE_ARGS, id: "jp_top/common", country: "JP", family: "jp_top", carrier: "broth", format: "noodle_soup", pop_global: 0.6 });

/** HOME_1 shape (ov 0.50, score 0.6333) with its own pattern and family; P 0.9 x 0.30 = 0.27 < P_FAMILIAR_MIN. */
export const JP_LOW_MID = tdish({
  id: "jp_low_mid/common",
  country: "JP",
  family: "jp_low_mid",
  pattern: "jp_low_mid_pat",
  carrier: "broth",
  main: "pork",
  aroma: AROMA,
  format: "noodle_soup",
  pop_global: 0.3,
});
/** Far row (score 0.4840); P 0.9 x 0.2 = 0.18 < P_FAMILIAR_MIN (still above P_FLOOR). */
export const JP_LOW_FAR = farRow("jp_low_far", "JP", { pop_global: 0.2 });

/** A Taiwanese row of the China region, everyday, ov 0.56 (score 0.6613 > HOME_1 0.6333). */
export const TW_HOME = tdish({
  ...LOVE_ARGS,
  id: "tw_home/common",
  country: "TW",
  family: "tw_home",
  pattern: "tw_pat",
  carrier: "broth",
  home_tier: "everyday",
  pop_home_CN: 0.9,
});

/** Singapore rows (far) and a Malaysian row of the same cuisine region (HOME_1 shape, score 0.6333, P 0.63). */
export const SG_1 = farRow("sg_1", "SG");
export const SG_2 = farRow("sg_2", "SG");
export const SG_3 = farRow("sg_3", "SG");
export const MY_SEA = tdish({
  id: "my_sea/common",
  country: "MY",
  family: "my_sea",
  pattern: "my_pat",
  carrier: "broth",
  main: "pork",
  aroma: AROMA,
  format: "noodle_soup",
  pop_global: 0.9,
});

// ---- Floors and explore order (AC-12-16) ----

/** Differs from LOVE in texture only (ov 0.94, score 0.8387) but has no popularity data: P 0.7 x 0.05 = 0.035. */
export const NODATA_TWIN = tdish({ ...LOVE_ARGS, id: "nodata_twin/common", country: "NZ", family: "nz_nodata", crisp: "fried_coating", pop_global: undefined, pop_source: "none" });
/** New pattern (ov 0.68, score 0.7173), no popularity data. */
export const NODATA_EXP = tdish({ ...LOVE_ARGS, id: "nodata_exp/common", country: "CL", family: "cl_nodata", pattern: "nd_pat", pop_global: undefined, pop_source: "none" });

/** Three explore rows with the same score (ov 0.68, 0.7173) and P 0.63 / 0.42 / 0.21, and one lower (0.6613, P 0.63). */
export const EXP_SAME_HI = tdish({ ...LOVE_ARGS, id: "exp_same_hi/common", country: "CO", family: "co_exp", pattern: "es_hi", pop_global: 0.9 });
export const EXP_SAME_MID = tdish({ ...LOVE_ARGS, id: "exp_same_mid/common", country: "EC", family: "ec_exp", pattern: "es_mid", pop_global: 0.6 });
export const EXP_SAME_LO = tdish({ ...LOVE_ARGS, id: "exp_same_lo/common", country: "BO", family: "bo_exp", pattern: "es_lo", pop_global: 0.3 });
export const EXP_LOWER = tdish({ ...LOVE_ARGS, id: "exp_lower/common", country: "UY", family: "uy_exp", pattern: "es_lower", carrier: "broth", pop_global: 0.9 });

// ---- Filters (AC-12-12, AC-12-15) ----

/** Same slots as TWIN_A (score 0.8387; bitter is not in closeness) but bitter-led (0.8 >= BITTER_LED_MIN). */
export const BITTER_TWIN = tdish({ ...LOVE_ARGS, id: "bitter_twin/common", country: "NG", family: "ng_bitter", format: "plate", pop_global: 0.9, dims: { bitter: 0.8 } });
/** A far bitter-led row the control user answers. */
export const BITTER_ANSWERED = farRow("bitter_answered", "ET", { dims: { bitter: 0.8 } });
/** A far hot row (chili 0.80) that carries the Too spicy chip. */
export const HOT_SRC = farRow("hot_src", "BR", { dims: { chili_heat: 0.8 } });
/** TWIN_A slots with chili 0.80: closeness 0.8571, sim 0.8986, score 0.7815 (> TWIN_B 0.7733). */
export const HOT_TWIN = tdish({ ...LOVE_ARGS, id: "hot_twin/common", country: "AR", family: "ar_hot", format: "plate", pop_global: 0.9, dims: { chili_heat: 0.8 } });

/** Not meal-eligible (never a Hungry candidate); its Don't show again must still hide EXCL_TWIN. Pattern pl_pat. */
export const EXCL = tdish({ ...LOVE_ARGS, id: "excl/common", country: "PL", family: "pl_excl", pattern: "pl_pat", meal_role: "snack", meal_eligible: false });
/** vs EXCL: pattern, pattern x carrier, format differ, sim 0.81 (a twin); vs LOVE ov 0.62, score 0.6893, new pattern. */
export const EXCL_TWIN = tdish({ ...LOVE_ARGS, id: "excl_twin/common", country: "CZ", family: "cz_twin", pattern: "cz_pat", format: "plate", pop_global: 0.9 });

/** TWIN_A slots, but pork is optional (rice is the required ingredient). */
export const OPT_PORK = tdish({
  ...LOVE_ARGS,
  id: "opt_pork/common",
  country: "PH",
  family: "ph_opt",
  format: "plate",
  pop_global: 0.9,
  ingredients: [
    { name: "pork", optional: true },
    { name: "rice", optional: false },
  ],
});

/** Two versions of one concept: the other version scores like TWIN_A but is not the common version (AC-12-24). */
export const VER_COMMON = farRow("ver", "LB");
export const VER_OTHER = tdish({ ...LOVE_ARGS, id: "ver/other", country: "LB", family: "lb_ver_other", format: "plate", pop_global: 0.9, is_common_version: false });

// ---- Meal roles (AC-02-05) ----

/** TWIN_A slots (score 0.8387) with other meal roles. */
function roleTwin(id: string, country: string, meal_role: MealRole, meal_eligible: boolean): TodaySynthetic {
  return tdish({ ...LOVE_ARGS, id: `${id}/common`, country, family: `${id}_fam`, format: "plate", pop_global: 0.9, meal_role, meal_eligible });
}
export const SNACK_TOP = roleTwin("snack_top", "ID", "snack", false);
export const MEAL_SNACK = roleTwin("meal_snack", "MM", "snack", true);
export const SIDE_TOP = roleTwin("side_top", "KH", "side", false);
export const DESSERT_TOP = roleTwin("dessert_top", "LA", "dessert", false);
export const SEASONAL_TOP = roleTwin("seasonal_top", "NP", "seasonal", true);
/** Peckish preference: a snack (ov 0.74, score 0.7453) and a small plate (ov 0.68, 0.7173), both below TWIN_A and TWIN_B. */
export const SNACK_1 = tdish({ ...LOVE_ARGS, id: "snack_1/common", country: "SV", family: "sv_snack", seasoned: "plain", format: "skewer_handheld", pop_global: 0.9, meal_role: "snack", meal_eligible: false });
export const SNACK_2 = tdish({ ...LOVE_ARGS, id: "snack_2/common", country: "HN", family: "hn_small", carrier: "dressed", pop_global: 0.9, meal_role: "small plate", meal_eligible: false });

// ---- New user (no answers): every score is 0, so the familiar fallback is ranked by P(eaten) ----

export const NH_90 = farRow("nh_90", "US", { pop_global: 0.9 }); // P 0.63
export const NH_70 = farRow("nh_70", "CA", { pop_global: 0.7 }); // P 0.49
export const NH_50 = farRow("nh_50", "GB", { pop_global: 0.5 }); // P 0.35 < P_FAMILIAR_MIN
/** Low-popularity rows that pass P_FLOOR (P 0.21) but never the familiar floor. */
export const LOW_FILLERS: readonly TodaySynthetic[] = ["DE", "AT", "CH", "BE", "NL"].map((c, i) =>
  farRow(`low_${i}`, c, { pop_global: 0.3 }),
);
export const NEW_WORLD: readonly TodaySynthetic[] = [HOME_1, HOME_2, CN_WELL, NH_90, NH_70, NH_50, ...LOW_FILLERS];
