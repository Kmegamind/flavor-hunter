// Issue #246, AC-12-21: the taste-model regression checks, run in `npm test` on the synthetic fixture
// (tests/taste/regression-fixtures.ts; hand arithmetic in its header, re-checked in regression-fixture.test.ts).
//
// Interface these tests expect from ./regression (pure; no I/O):
//   REGRESSION_TOP_N                    30 (AC-12-21: "top 30 of the reachable pool")
//   reachablePool(input)                the unanswered meal-eligible mains that pass the shared Today filters
//                                       (dietary floor via input.isEligible, AC-12-12 filters), one shown version per
//                                       concept (AC-12-24), ranked by scoreDish (AC-12-13), high to low, equal scores
//                                       by version_id; [{ version_id, rank (1-based), score }]
//   benchmarkSlotValues(row)            the 8 layer-3 slot values of a row as the engine reads them (aroma = aromaOf)
//   runRegressionChecks(input)          the three checks and an overall pass
//   formatRegressionReport(result)      the text the local runner prints: pass / fail and ranks only
import { describe, expect, it } from "vitest";

import { eligible } from "../eligibility/eligibility";
import { makeRules } from "../eligibility/test-fixtures";
import type { DietaryRule } from "../types";
import {
  BENCHMARK_EXPECTED,
  BENCHMARK_ROWS,
  CR_1,
  CR_2,
  CR_3,
  EGG_CONTAINS,
  EGG_UNKNOWN,
  EVENTS,
  EXPECTED_POOL,
  HIGH,
  HOMES,
  LABELS,
  SIDE,
  WN_1,
  WN_2,
  WN_3,
  WO_1,
  WO_2,
  WO_3,
  extraHigh,
  regressionCatalog,
  type RegressionLabel,
} from "../../../tests/taste/regression-fixtures";
import { toTodayEligibilityDish, type TodaySynthetic } from "../../../tests/taste/today-fixtures";
import {
  REGRESSION_TOP_N,
  benchmarkSlotValues,
  formatRegressionReport,
  reachablePool,
  runRegressionChecks,
  type RegressionInput,
} from "./regression";

function input(
  opts: {
    extra?: readonly TodaySynthetic[];
    rules?: readonly DietaryRule[];
    labels?: Readonly<Record<string, RegressionLabel>>;
    benchmarks?: RegressionInput["benchmarks"];
  } = {},
): RegressionInput {
  const rules = makeRules(opts.rules ?? []);
  return {
    catalog: regressionCatalog(opts.extra ?? []),
    isEligible: (row) => eligible(toTodayEligibilityDish(row as TodaySynthetic), rules).ok,
    homes: HOMES,
    events: EVENTS,
    labels: opts.labels ?? LABELS,
    benchmarks: opts.benchmarks ?? BENCHMARK_EXPECTED,
  };
}

const ids = (pool: ReturnType<typeof reachablePool>) => pool.map((r) => r.version_id);

describe("AC-12-21 reachable pool", () => {
  it("REGRESSION_TOP_N is 30", () => {
    expect(REGRESSION_TOP_N).toBe(30);
  });

  it("ranks the unanswered mains by score, high to low, equal scores by version_id (43 rows, hand-computed)", () => {
    const pool = reachablePool(input());
    expect(ids(pool)).toEqual(EXPECTED_POOL);
    expect(pool.map((r) => r.rank)).toEqual(EXPECTED_POOL.map((_, i) => i + 1));
    expect(pool[0].score).toBeCloseTo(0.838667, 5);
    expect(pool[pool.length - 1].score).toBeCloseTo(0.114, 5);
  });

  it("leaves out the answered dishes, a side dish and the benchmark versions that are not shown", () => {
    const pool = ids(reachablePool(input()));
    for (const gone of ["rg_love/common", "rg_no/common", SIDE.version_id, "bm_paella/valencian", "bm_guo_bao_rou/ketchup", "bm_guo_bao_rou/dip"]) {
      expect(pool, gone).not.toContain(gone);
    }
  });

  it("[safety] never ranks a dish that breaks the user's rule or has unknown composition for it", () => {
    const withRule = ids(reachablePool(input({ extra: [EGG_UNKNOWN, EGG_CONTAINS], rules: ["egg_free"] })));
    expect(withRule).not.toContain(EGG_UNKNOWN.version_id);
    expect(withRule).not.toContain(EGG_CONTAINS.version_id);
    // The base fixture is all compatible, so the pool is exactly the base pool.
    expect(withRule).toEqual(EXPECTED_POOL);
  });

  it("control: with no rule the same two rows do enter the pool (CR_1's twins, score 0.838667)", () => {
    const noRule = ids(reachablePool(input({ extra: [EGG_UNKNOWN, EGG_CONTAINS] })));
    expect(noRule.slice(0, 3).sort()).toEqual([CR_1.version_id, EGG_CONTAINS.version_id, EGG_UNKNOWN.version_id].sort());
  });
});

describe("AC-12-21 regression checks on the synthetic fixture", () => {
  it("all three checks pass on the fixture", () => {
    const r = runRegressionChecks(input());
    expect(r.topCraves.pass).toBe(true);
    expect(r.medianOrder.pass).toBe(true);
    expect(r.benchmarkSlots.pass).toBe(true);
    expect(r.pass).toBe(true);
  });

  it("(a) the Crave labels rank 1, 2 and 23: all within the top 30", () => {
    const r = runRegressionChecks(input());
    expect(r.topCraves.topN).toBe(30);
    expect(r.topCraves.ranks).toEqual([1, 2, 23]);
  });

  it("(b) median ranks: Crave 2 < Would order 25 < Wouldn't order 42", () => {
    const r = runRegressionChecks(input());
    expect(r.medianOrder.medians).toEqual({ crave: 2, would_order: 25, wouldnt_order: 42 });
  });

  it("(b) an even count takes the mean of the two middle ranks (Crave 1, 2, 3, 23: median 2.5)", () => {
    const r = runRegressionChecks(input({ labels: { ...LABELS, [HIGH[0].version_id]: "crave" } }));
    expect(r.topCraves.ranks).toEqual([1, 2, 3, 23]);
    expect(r.medianOrder.medians.crave).toBe(2.5);
    expect(r.medianOrder.pass).toBe(true);
  });

  it("(c) the 7 benchmark rows keep their slot values", () => {
    const r = runRegressionChecks(input());
    expect(r.benchmarkSlots.checked).toBe(7);
    expect(r.benchmarkSlots.changed).toEqual([]);
    expect(r.benchmarkSlots.missing).toEqual([]);
  });

  it("benchmarkSlotValues reads the stored slots and derives aroma with aromaOf", () => {
    for (const row of BENCHMARK_ROWS) {
      expect(benchmarkSlotValues(row), row.version_id).toEqual(BENCHMARK_EXPECTED[row.version_id]);
    }
  });
});

describe("AC-12-21 the checks catch a regression", () => {
  it("(a) fails when a Crave drops below rank 30 (8 more rows above CR_3 push it to 31)", () => {
    const r = runRegressionChecks(input({ extra: extraHigh(8) }));
    expect(r.topCraves.ranks).toEqual([1, 2, 31]);
    expect(r.topCraves.pass).toBe(false);
    expect(r.pass).toBe(false);
  });

  it("(a) still passes at exactly rank 30 (7 more rows above CR_3)", () => {
    const r = runRegressionChecks(input({ extra: extraHigh(7) }));
    expect(r.topCraves.ranks).toEqual([1, 2, 30]);
    expect(r.topCraves.pass).toBe(true);
  });

  it("(a) fails when a Crave label is not in the reachable pool (rank null; here hidden by the egg-free rule)", () => {
    const r = runRegressionChecks(
      input({ extra: [EGG_UNKNOWN], rules: ["egg_free"], labels: { ...LABELS, [EGG_UNKNOWN.version_id]: "crave" } }),
    );
    expect(r.topCraves.ranks).toEqual([1, 2, 23, null]);
    expect(r.topCraves.pass).toBe(false);
  });

  it("(b) fails when the order breaks (Would order and Wouldn't order labels swapped)", () => {
    const swapped: Record<string, RegressionLabel> = {
      [CR_1.version_id]: "crave",
      [CR_2.version_id]: "crave",
      [CR_3.version_id]: "crave",
      [WO_1.version_id]: "wouldnt_order",
      [WO_2.version_id]: "wouldnt_order",
      [WO_3.version_id]: "wouldnt_order",
      [WN_1.version_id]: "would_order",
      [WN_2.version_id]: "would_order",
      [WN_3.version_id]: "would_order",
    };
    const r = runRegressionChecks(input({ labels: swapped }));
    expect(r.medianOrder.medians).toEqual({ crave: 2, would_order: 42, wouldnt_order: 25 });
    expect(r.medianOrder.pass).toBe(false);
    expect(r.pass).toBe(false);
  });

  it("(b) fails on a tie: the order is strict", () => {
    // Crave on ranks 1 and 23, Would order on ranks 2 and 22 (HIGH[19] = rg_high_20, the last HIGH row).
    const tied: Record<string, RegressionLabel> = {
      [CR_1.version_id]: "crave",
      [CR_2.version_id]: "would_order",
      [CR_3.version_id]: "crave",
      [HIGH[19].version_id]: "would_order",
      [WN_1.version_id]: "wouldnt_order",
    };
    // Crave ranks 1, 23: median 12; Would order ranks 2, 22: median 12; Wouldn't order 42.
    const r = runRegressionChecks(input({ labels: tied }));
    expect(r.medianOrder.medians).toEqual({ crave: 12, would_order: 12, wouldnt_order: 42 });
    expect(r.medianOrder.pass).toBe(false);
  });

  it("(c) fails when a benchmark's recorded slot differs, and names the row and slot", () => {
    const recorded = {
      ...BENCHMARK_EXPECTED,
      "bm_tom_yum_goong/clear": { ...BENCHMARK_EXPECTED["bm_tom_yum_goong/clear"], aroma: ["spicy_warm", "mushroom"] },
    };
    const r = runRegressionChecks(input({ benchmarks: recorded }));
    expect(r.benchmarkSlots.pass).toBe(false);
    expect(r.benchmarkSlots.changed).toEqual([
      { version_id: "bm_tom_yum_goong/clear", slot: "aroma", expected: ["spicy_warm", "mushroom"], actual: ["mushroom", "spicy_warm"] },
    ]);
    expect(r.pass).toBe(false);
  });

  it("(c) fails when a benchmark row is missing from the catalog", () => {
    const recorded = { ...BENCHMARK_EXPECTED, "bm_missing/common": BENCHMARK_EXPECTED["bm_paella/seafood"] };
    const r = runRegressionChecks(input({ benchmarks: recorded }));
    expect(r.benchmarkSlots.missing).toEqual(["bm_missing/common"]);
    expect(r.benchmarkSlots.pass).toBe(false);
  });
});

describe("AC-12-21 the report prints only pass / fail and ranks", () => {
  const labelledIds = Object.keys(LABELS);
  const leaks = (text: string) =>
    labelledIds.flatMap((id) => [id, id.split("/")[0]]).filter((s) => text.includes(s));

  it("on the fixture: PASS for each check, the ranks, and no labelled dish id or concept", () => {
    const text = formatRegressionReport(runRegressionChecks(input()));
    expect(text).toMatch(/PASS/);
    expect(text).not.toMatch(/FAIL/);
    for (const n of ["1", "2", "23", "25", "42"]) expect(text).toMatch(new RegExp(`\\b${n}\\b`));
    expect(leaks(text)).toEqual([]);
  });

  it("on a failing run: FAIL, the rank 31, and still no labelled dish id or concept", () => {
    const text = formatRegressionReport(runRegressionChecks(input({ extra: extraHigh(8) })));
    expect(text).toMatch(/FAIL/);
    expect(text).toMatch(/\b31\b/);
    expect(leaks(text)).toEqual([]);
  });
});
