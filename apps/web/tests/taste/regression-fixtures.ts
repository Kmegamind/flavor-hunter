// Synthetic regression fixture (issue #246, docs/features/12-taste-model.md AC-12-21). CI runs the three AC-12-21
// checks on this fixture; the coordinator runs the same checks locally on the owner's private labels. Every row, id
// and label here is invented: no real user's answers and no owner label is in this file.
//
// The three checks (AC-12-21):
//   (a) every Crave label ranks in the top 30 of the reachable pool;
//   (b) median rank among unanswered mains: Crave < Would order < Wouldn't order;
//   (c) the 7 benchmark dishes keep their layer-3 slot values.
//
// The user: one Crave on LOVE and one Wouldn't order on NO (the "training" answers). The labels are on other,
// unanswered dishes (held out), as the owner's round-2 labels are.
//
// Scoring arithmetic (AC-12-13), checked at run time with the real scoreDish in regression-fixture.test.ts.
// Every row has the same layer-1 vector (BASE_DIMS), so closeness is 1 between any two rows and
// sim(x, a) = SIM_L1_SHARE x 1 + (1 - SIM_L1_SHARE) x ov(x, a) = 0.5 + 0.5 x ov(x, a).
// Slot weights (SLOT_WEIGHTS) sum to 5.0: pattern x carrier 1.0, main x plain 1.0, pattern 0.6, carrier 0.6,
// main 0.6, aroma 0.6, texture 0.3, format 0.3.
//   C[s, LOVE's value] = V_CRAVE / (1 + SHRINK_K) = 1/3;  C[s, NO's value] = V_NO / (1 + SHRINK_K) = -0.1;
//   any other value: 0. LOVE's aroma is {citrusy, herbal}, NO's {nutty, caramel}: no value is shared, so each C cell
//   holds one answer only.
//   ovL = ov(x, LOVE), ovN = ov(x, NO)
//   nearest_loved = W_CRAVE x sim(x, LOVE) = 0.5 + 0.5 ovL
//   combination   = (ovL x 5 x 1/3 + ovN x 5 x -0.1) / 5 = ovL / 3 - 0.1 ovN
//   penalty       = NO_PENALTY x sim(x, NO) when sim(x, NO) >= TWIN_SIM, else 0
//   score = SCORE_KNN_SHARE x nearest_loved + (1 - SCORE_KNN_SHARE) x combination - penalty
//         = 0.4 + 0.466667 ovL - 0.02 ovN - penalty
//
// Expected scores and ranks in the reachable pool (score high to low; equal scores by version_id):
//   rank  1      CR_1     ovL 4.7/5 = 0.94 (differs in format)                   0.838667   Crave
//   rank  2      CR_2     ovL 4.0/5 = 0.80 (differs in main x plain)             0.773333   Crave
//   ranks 3-22   HIGH x20 ovL 3.7/5 = 0.74 (main x plain and format)             0.745333
//   rank 23      CR_3     ovL 3.4/5 = 0.68 (pattern, pattern x carrier)          0.717333   Crave
//   rank 24      WO_1     ovL 2.5/5 = 0.50 (main x plain, main, aroma, texture)  0.633333   Would order
//   rank 25      WO_2     ovL 1.8/5 = 0.36 (carrier, aroma, texture, format)     0.568000   Would order
//   rank 26      WO_3     ovL 1.2/5 = 0.24 (aroma, texture, format)              0.512000   Would order
//   ranks 27-36  LOW x10  ovL 0.3/5 = 0.06 (texture)                             0.428000
//   ranks 37-40  the 4 benchmark rows that are the common version, ov 0 with LOVE and NO: 0.400000
//   rank 41      WN_3     ovN 3.4/5 = 0.68, sim(NO) 0.84, penalty 0.252          0.134400   Wouldn't order
//   rank 42      WN_1     ovN 4.7/5 = 0.94, ovL 0.06, sim(NO) 0.97, pen 0.291    0.118200   Wouldn't order
//   rank 43      WN_2     ovN 4.0/5 = 0.80, sim(NO) 0.90, penalty 0.270          0.114000   Wouldn't order
// So the pool has 43 dishes; Crave ranks 1, 2, 23 (all within 30; median 2); Would order 24, 25, 26 (median 25);
// Wouldn't order 41, 42, 43 (median 42). LOVE and NO are answered, SIDE is not a main and the 3 benchmark rows that
// are not the common version are not shown (AC-12-24), so none of those 6 is in the pool.
import type { SlotName } from "../../src/engine/config/taste-constants";
import type { TasteEvent } from "../../src/engine/taste";
import { tdish, todayCatalog, withStatus, type TodayArgs, type TodaySynthetic } from "./today-fixtures";

export type RegressionLabel = "crave" | "would_order" | "wouldnt_order";

const LOVE_AROMA: [string, string] = ["citrusy", "herbal"];
const NO_AROMA: [string, string] = ["nutty", "caramel"];

// ---- The two answered dishes ----

export const LOVE_ARGS: TodayArgs = {
  id: "rg_love/common",
  country: "AU",
  family: "rg_love",
  pattern: "sweet_savoury",
  carrier: "braise_sauce",
  main: "duck",
  aroma: LOVE_AROMA,
  crisp: "crispy_edges",
  format: "rice_plate",
};
/** The user's Crave (the only anchor). */
export const LOVE = tdish(LOVE_ARGS);

export const NO_ARGS: TodayArgs = {
  id: "rg_no/common",
  country: "FR",
  family: "rg_no",
  pattern: "sour_brine",
  carrier: "cold_dressing",
  main: "offal",
  seasoned: "plain",
  aroma: NO_AROMA,
  crisp: "crackling",
  format: "cold_plate",
};
/** The user's Wouldn't order (downranked; its twins take the penalty). */
export const NO = tdish(NO_ARGS);

export const EVENTS: readonly TasteEvent[] = [
  { kind: "answer", version_id: LOVE.version_id, answer: "crave" },
  { kind: "answer", version_id: NO.version_id, answer: "wouldnt_order" },
];
export const HOMES: readonly string[] = ["AU"];

// ---- Labelled dishes (held out: unanswered) ----

/** LOVE but format "plate": ovL 0.94, score 0.838667, rank 1. */
export const CR_1 = tdish({ ...LOVE_ARGS, id: "rg_cr_1/common", family: "rg_cr_1", format: "plate" });
/** LOVE but main served plain: main x plain differs, ovL 0.80, score 0.773333, rank 2. */
export const CR_2 = tdish({ ...LOVE_ARGS, id: "rg_cr_2/common", family: "rg_cr_2", seasoned: "plain" });
/** LOVE but a new pattern: pattern and pattern x carrier differ, ovL 0.68, score 0.717333, rank 23. */
export const CR_3 = tdish({ ...LOVE_ARGS, id: "rg_cr_3/common", family: "rg_cr_3", pattern: "smoky_chili" });

/** Shares main x plain (1.0), main (0.6), aroma (0.6), texture (0.3) with LOVE: ovL 0.50, score 0.633333, rank 24. */
export const WO_1 = tdish({
  id: "rg_wo_1/common",
  country: "KR",
  family: "rg_wo_1",
  pattern: "wo1_pattern",
  carrier: "broth",
  main: "duck",
  aroma: LOVE_AROMA,
  crisp: "crispy_edges",
  format: "noodle_soup",
});
/** Shares carrier (0.6), aroma (0.6), texture (0.3), format (0.3): ovL 0.36, score 0.568, rank 25. */
export const WO_2 = tdish({
  id: "rg_wo_2/common",
  country: "TH",
  family: "rg_wo_2",
  pattern: "wo2_pattern",
  carrier: "braise_sauce",
  main: "beef",
  aroma: LOVE_AROMA,
  crisp: "crispy_edges",
  format: "rice_plate",
});
/** Shares aroma (0.6), texture (0.3), format (0.3): ovL 0.24, score 0.512, rank 26. */
export const WO_3 = tdish({
  id: "rg_wo_3/common",
  country: "VN",
  family: "rg_wo_3",
  pattern: "wo3_pattern",
  carrier: "wrap",
  main: "chicken",
  aroma: LOVE_AROMA,
  crisp: "crispy_edges",
  format: "rice_plate",
});

/** NO but format "rice_plate" (LOVE's): ovN 0.94, ovL 0.06; sim(NO) 0.97 >= TWIN_SIM, penalty 0.291; score 0.1182, rank 42. */
export const WN_1 = tdish({ ...NO_ARGS, id: "rg_wn_1/common", family: "rg_wn_1", format: "rice_plate" });
/** NO but main carried: main x plain differs, ovN 0.80; sim(NO) 0.90, penalty 0.27; score 0.114, rank 43. */
export const WN_2 = tdish({ ...NO_ARGS, id: "rg_wn_2/common", family: "rg_wn_2", seasoned: "carried" });
/** NO but a new pattern: ovN 0.68; sim(NO) 0.84, penalty 0.252; score 0.1344, rank 41. */
export const WN_3 = tdish({ ...NO_ARGS, id: "rg_wn_3/common", family: "rg_wn_3", pattern: "bitter_herb" });

// ---- Unlabelled fillers ----

const pad = (i: number) => String(i).padStart(2, "0");

/** 20 rows: LOVE with main served plain and format "plate": ovL 0.74, score 0.745333 (between CR_2 and CR_3). */
export const HIGH: readonly TodaySynthetic[] = Array.from({ length: 20 }, (_, i) =>
  tdish({ ...LOVE_ARGS, id: `rg_high_${pad(i + 1)}/common`, family: `rg_high_${pad(i + 1)}`, seasoned: "plain", format: "plate" }),
);

/** Builds `n` LOW rows: share only texture with LOVE: ovL 0.06, score 0.428. */
export function lowRows(n: number, start = 1): TodaySynthetic[] {
  return Array.from({ length: n }, (_, i) =>
    tdish({
      id: `rg_low_${pad(start + i)}/common`,
      country: "MX",
      family: `rg_low_${pad(start + i)}`,
      pattern: "low_pattern",
      carrier: "skewer",
      main: "lamb",
      aroma: ["spicy_warm", "fruity"],
      crisp: "crispy_edges",
      format: "skewer_plate",
    }),
  );
}
export const LOW: readonly TodaySynthetic[] = lowRows(10);

/** Builds `n` more HIGH-like rows (score 0.745333), to push CR_3 out of the top 30 in a failing case. */
export function extraHigh(n: number): TodaySynthetic[] {
  return Array.from({ length: n }, (_, i) =>
    tdish({ ...LOVE_ARGS, id: `rg_more_${pad(i + 1)}/common`, family: `rg_more_${pad(i + 1)}`, seasoned: "plain", format: "plate" }),
  );
}

/** CR_1 as a side dish: never a main, so never in the pool. */
export const SIDE: TodaySynthetic = {
  ...tdish({ ...LOVE_ARGS, id: "rg_side/common", family: "rg_side", format: "plate", meal_role: "side" }),
  meal_eligible: false,
};

// ---- The 7 benchmark rows (modelled on the owner's benchmark set: paella x2, mala xiang guo, tom yum goong,
// guo bao rou x3; every value invented). None shares a slot value with LOVE or NO, so each scores 0.4. ----

type BenchArgs = TodayArgs & { sources: Record<string, number>; common: boolean };

function bench(a: BenchArgs): TodaySynthetic {
  const { sources, common, ...rest } = a;
  return { ...tdish({ ...rest, is_common_version: common }), flavour_sources: sources };
}

export const BENCHMARK_ROWS: readonly TodaySynthetic[] = [
  // Aroma: marine is not an aroma family (dropped); roasted_smoky 0.5, fruity 0.3 (= AROMA_SOURCE_MIN, kept).
  bench({
    id: "bm_paella/seafood",
    country: "ES",
    family: "bm_paella_1",
    pattern: "saffron_savoury",
    carrier: "rice_pan",
    main: "shellfish",
    aroma: ["roasted_smoky", "fruity"],
    crisp: "socarrat",
    format: "pan_shared",
    sources: { marine: 0.9, roasted_smoky: 0.5, fruity: 0.3 },
    common: true,
  }),
  // Aroma: mushroom 0.2 is below AROMA_SOURCE_MIN, so only roasted_smoky.
  bench({
    id: "bm_paella/valencian",
    country: "ES",
    family: "bm_paella_2",
    pattern: "saffron_savoury",
    carrier: "rice_pan",
    main: "chicken",
    aroma: ["roasted_smoky", "mushroom"],
    crisp: "socarrat",
    format: "pan_shared",
    sources: { roasted_smoky: 0.6, mushroom: 0.2 },
    common: false,
  }),
  // Aroma: numbing and fermented_bean are not aroma families; top 2 of spicy_warm 0.8, roasted_smoky 0.4.
  bench({
    id: "bm_mala_xiang_guo/common",
    country: "CN",
    family: "bm_mala",
    pattern: "mala",
    carrier: "dry_toss",
    main: "varies",
    aroma: ["spicy_warm", "roasted_smoky"],
    crisp: "charred_edges",
    format: "bowl_shared",
    sources: { numbing: 0.9, spicy_warm: 0.8, fermented_bean: 0.7, roasted_smoky: 0.4 },
    common: true,
  }),
  // Aroma: mushroom and spicy_warm tie at 0.5; the tie breaks alphabetically, so mushroom first.
  bench({
    id: "bm_tom_yum_goong/clear",
    country: "TH",
    family: "bm_tom_yum",
    pattern: "hot_sour",
    carrier: "broth",
    main: "shellfish",
    aroma: ["spicy_warm", "mushroom"],
    format: "soup_bowl",
    sources: { marine: 0.6, spicy_warm: 0.5, mushroom: 0.5 },
    common: true,
  }),
  // Aroma: fruity 0.6, roasted_smoky 0.3.
  bench({
    id: "bm_guo_bao_rou/classic",
    country: "CN",
    family: "bm_guo_bao_rou_1",
    pattern: "sweet_sour",
    carrier: "glaze",
    main: "pork",
    aroma: ["fruity", "roasted_smoky"],
    crisp: "batter_crisp",
    format: "plate_shared",
    sources: { fruity: 0.6, roasted_smoky: 0.3 },
    common: true,
  }),
  // Aroma: fruity only.
  bench({
    id: "bm_guo_bao_rou/ketchup",
    country: "CN",
    family: "bm_guo_bao_rou_2",
    pattern: "sweet_sour",
    carrier: "glaze",
    main: "pork",
    aroma: ["fruity", "roasted_smoky"],
    crisp: "batter_crisp",
    format: "plate_shared",
    sources: { fruity: 0.7 },
    common: false,
  }),
  // Aroma: no source, so the aroma slot is empty.
  bench({
    id: "bm_guo_bao_rou/dip",
    country: "CN",
    family: "bm_guo_bao_rou_3",
    pattern: "sweet_sour",
    carrier: "dip_sauce",
    main: "pork",
    seasoned: "plain",
    aroma: ["fruity", "roasted_smoky"],
    crisp: "batter_crisp",
    format: "plate_shared",
    sources: {},
    common: false,
  }),
];

export type BenchmarkSlots = Readonly<Record<SlotName, readonly string[]>>;

function slotsOf(pattern: string, carrier: string, main: string, seasoned: string, aroma: string[], texture: string, format: string): BenchmarkSlots {
  return {
    pattern_carrier: [`${pattern}|${carrier}`],
    main_plain: [`${main}|${seasoned}`],
    pattern: [pattern],
    carrier: [carrier],
    main: [main],
    aroma,
    texture: [texture],
    format: [format],
  };
}

/** The recorded slot values of the 7 benchmark rows (hand-written from the rows above; the aroma rule per row is in its comment). */
export const BENCHMARK_EXPECTED: Readonly<Record<string, BenchmarkSlots>> = {
  "bm_paella/seafood": slotsOf("saffron_savoury", "rice_pan", "shellfish", "carried", ["roasted_smoky", "fruity"], "socarrat", "pan_shared"),
  "bm_paella/valencian": slotsOf("saffron_savoury", "rice_pan", "chicken", "carried", ["roasted_smoky"], "socarrat", "pan_shared"),
  "bm_mala_xiang_guo/common": slotsOf("mala", "dry_toss", "varies", "carried", ["spicy_warm", "roasted_smoky"], "charred_edges", "bowl_shared"),
  "bm_tom_yum_goong/clear": slotsOf("hot_sour", "broth", "shellfish", "carried", ["mushroom", "spicy_warm"], "none", "soup_bowl"),
  "bm_guo_bao_rou/classic": slotsOf("sweet_sour", "glaze", "pork", "carried", ["fruity", "roasted_smoky"], "batter_crisp", "plate_shared"),
  "bm_guo_bao_rou/ketchup": slotsOf("sweet_sour", "glaze", "pork", "carried", ["fruity"], "batter_crisp", "plate_shared"),
  "bm_guo_bao_rou/dip": slotsOf("sweet_sour", "dip_sauce", "pork", "plain", [], "batter_crisp", "plate_shared"),
};

// ---- The labels and the catalog ----

export const LABELS: Readonly<Record<string, RegressionLabel>> = {
  [CR_1.version_id]: "crave",
  [CR_2.version_id]: "crave",
  [CR_3.version_id]: "crave",
  [WO_1.version_id]: "would_order",
  [WO_2.version_id]: "would_order",
  [WO_3.version_id]: "would_order",
  [WN_1.version_id]: "wouldnt_order",
  [WN_2.version_id]: "wouldnt_order",
  [WN_3.version_id]: "wouldnt_order",
};

export const BASE_ROWS: readonly TodaySynthetic[] = [
  LOVE,
  NO,
  CR_1,
  CR_2,
  CR_3,
  WO_1,
  WO_2,
  WO_3,
  WN_1,
  WN_2,
  WN_3,
  ...HIGH,
  ...LOW,
  SIDE,
  ...BENCHMARK_ROWS,
];

export function regressionCatalog(extra: readonly TodaySynthetic[] = []): ReadonlyMap<string, TodaySynthetic> {
  return todayCatalog([...BASE_ROWS, ...extra]);
}

/** CR_1's twin whose egg status is unknown (unknown composition): hidden from a user with the egg-free rule. */
export const EGG_UNKNOWN = withStatus(
  tdish({ ...LOVE_ARGS, id: "rg_egg_unknown/common", family: "rg_egg_unknown", format: "plate" }),
  "egg_free",
  "unknown",
);
/** CR_1's twin that contains egg: breaks the egg-free rule. */
export const EGG_CONTAINS = withStatus(
  tdish({ ...LOVE_ARGS, id: "rg_egg_contains/common", family: "rg_egg_contains", format: "plate" }),
  "egg_free",
  "not_compatible",
);

/** The expected pool (rank order) of the base fixture, for a user with no dietary rule. */
export const EXPECTED_POOL: readonly string[] = [
  CR_1.version_id,
  CR_2.version_id,
  ...HIGH.map((d) => d.version_id),
  CR_3.version_id,
  WO_1.version_id,
  WO_2.version_id,
  WO_3.version_id,
  ...LOW.map((d) => d.version_id),
  "bm_guo_bao_rou/classic",
  "bm_mala_xiang_guo/common",
  "bm_paella/seafood",
  "bm_tom_yum_goong/clear",
  WN_3.version_id,
  WN_1.version_id,
  WN_2.version_id,
];
