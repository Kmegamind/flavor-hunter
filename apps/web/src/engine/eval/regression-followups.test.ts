// Issue #280, AC-12-21: the #246 review follow-ups on the regression checks (src/engine/eval/regression.ts).
//
// 1. Check (c) needs the 7 benchmark dishes (AC-12-21: "the 7 benchmark dishes keep their slots"). Fewer than 7
//    recorded benchmarks fails (c); today an empty benchmark set passes, so a catalog file without benchmarks would
//    report PASS without checking anything.
// 2. A label on a version that is not the shown version of its dish (coordinator default 2026-12-25):
//    - it counts for the concept's shown version: it takes that version's rank, so it is not "not in pool" and does
//      not fail check (a), and it enters the medians of check (b) at that rank;
//    - the shown version is the common version, or the profile's version_choice for the concept when there is one
//      (AC-12-24, the same rule as shownVersions);
//    - the result lists those labels, and the report prints first their count, then one line per label
//      "<labelled version id> -> <shown version id>", so they are not hidden inside the pass rate.
//
// Interface these tests expect from ./regression, on top of #246:
//   RegressionResult.remappedLabels: readonly { labelled: string; shown: string }[]   (sorted by labelled id)
//   formatRegressionReport(result, benchmarkOrder?) prints a line with the count and the words "not the shown
//   version", followed by one line per remapped label containing "<labelled> -> <shown>".
//
// Every row, id and label is synthetic (tests/taste/regression-fixtures.ts). Ranks are the hand-computed ranks of that
// fixture's header: CR_1 rank 1, CR_2 2, CR_3 23, WO_1..3 24..26, bm_guo_bao_rou/classic 37.
import { describe, expect, it } from "vitest";

import { eligible } from "../eligibility/eligibility";
import { makeRules } from "../eligibility/test-fixtures";
import type { TasteEvent } from "../taste";
import {
  BENCHMARK_EXPECTED,
  CR_1,
  EVENTS,
  HOMES,
  LABELS,
  LOVE_ARGS,
  regressionCatalog,
  type RegressionLabel,
} from "../../../tests/taste/regression-fixtures";
import { tdish, toTodayEligibilityDish, type TodaySynthetic } from "../../../tests/taste/today-fixtures";
import { formatRegressionReport, reachablePool, runRegressionChecks, type RegressionInput } from "./regression";

/** A second version of CR_1's concept, identical to CR_1 except that it is not the common version. */
const CR_1_ALT: TodaySynthetic = tdish({
  ...LOVE_ARGS,
  id: "rg_cr_1/alt",
  family: "rg_cr_1",
  format: "plate",
  is_common_version: false,
});

function input(
  opts: {
    extra?: readonly TodaySynthetic[];
    events?: readonly TasteEvent[];
    labels?: Readonly<Record<string, RegressionLabel>>;
    benchmarks?: RegressionInput["benchmarks"];
  } = {},
): RegressionInput {
  const rules = makeRules([]);
  return {
    catalog: regressionCatalog(opts.extra ?? []),
    isEligible: (row) => eligible(toTodayEligibilityDish(row as TodaySynthetic), rules).ok,
    homes: HOMES,
    events: opts.events ?? EVENTS,
    labels: opts.labels ?? LABELS,
    benchmarks: opts.benchmarks ?? BENCHMARK_EXPECTED,
  };
}

const withoutKey = <T>(o: Readonly<Record<string, T>>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/** The report lines from the count line of the remapped labels on. */
function remapSection(text: string): string[] {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => /not the shown version/.test(l));
  return i < 0 ? [] : lines.slice(i);
}

describe("AC-12-21 check (c) needs all 7 benchmark dishes", () => {
  const all = Object.keys(BENCHMARK_EXPECTED);

  it("precondition: the fixture records exactly 7 benchmarks, and (c) passes with all 7", () => {
    expect(all).toHaveLength(7);
    expect(runRegressionChecks(input()).benchmarkSlots.pass).toBe(true);
  });

  it("fails when no benchmark is recorded (today an empty set passes)", () => {
    const r = runRegressionChecks(input({ benchmarks: {} }));
    expect(r.benchmarkSlots.checked).toBe(0);
    expect(r.benchmarkSlots.pass).toBe(false);
    expect(r.pass).toBe(false);
  });

  it("fails when only 6 of the 7 are recorded, even though all 6 keep their slots", () => {
    const six = withoutKey(BENCHMARK_EXPECTED, "bm_guo_bao_rou/dip");
    const r = runRegressionChecks(input({ benchmarks: six }));
    expect(r.benchmarkSlots.checked).toBe(6);
    expect(r.benchmarkSlots.changed).toEqual([]);
    expect(r.benchmarkSlots.missing).toEqual([]);
    expect(r.benchmarkSlots.pass).toBe(false);
    expect(r.pass).toBe(false);
  });

  it("the report shows (c) FAIL when fewer than 7 are recorded", () => {
    const text = formatRegressionReport(runRegressionChecks(input({ benchmarks: {} })), []);
    const line = text.split("\n").find((l) => l.startsWith("(c)"));
    expect(line).toMatch(/FAIL/);
  });
});

describe("AC-12-21 a label on a version that is not shown counts for the shown version (coordinator default 2026-12-25)", () => {
  it("precondition: the extra version is not shown, so it is not in the reachable pool and CR_1 stays rank 1", () => {
    const pool = reachablePool(input({ extra: [CR_1_ALT] })).map((e) => e.version_id);
    expect(pool).not.toContain(CR_1_ALT.version_id);
    expect(pool[0]).toBe(CR_1.version_id);
  });

  it("(a) a Crave label on the non-shown version takes the shown version's rank 1: ranks 1, 2, 23, PASS", () => {
    // CR_1's label moved to its non-shown version. Today this label is "not in pool" (rank null) and (a) fails.
    const labels = { ...withoutKey(LABELS, CR_1.version_id), [CR_1_ALT.version_id]: "crave" as const };
    const r = runRegressionChecks(input({ extra: [CR_1_ALT], labels }));
    expect(r.topCraves.ranks).toEqual([1, 2, 23]);
    expect(r.topCraves.pass).toBe(true);
    expect(r.medianOrder.medians).toEqual({ crave: 2, would_order: 25, wouldnt_order: 42 });
    expect(r.pass).toBe(true);
    expect(r.remappedLabels).toEqual([{ labelled: CR_1_ALT.version_id, shown: CR_1.version_id }]);
  });

  it("(b) a Would order label on a non-shown benchmark version enters the median at the shown version's rank 37", () => {
    // bm_guo_bao_rou/ketchup is not shown; its concept shows bm_guo_bao_rou/classic at rank 37.
    // Would order ranks 24, 25, 26, 37: median (25 + 26) / 2 = 25.5 (today the label is left out: median 25).
    const labels = { ...LABELS, "bm_guo_bao_rou/ketchup": "would_order" as const };
    const r = runRegressionChecks(input({ labels }));
    expect(r.medianOrder.medians).toEqual({ crave: 2, would_order: 25.5, wouldnt_order: 42 });
    expect(r.medianOrder.pass).toBe(true);
    expect(r.remappedLabels).toEqual([{ labelled: "bm_guo_bao_rou/ketchup", shown: "bm_guo_bao_rou/classic" }]);
  });

  it("a label on the shown version is not listed as remapped", () => {
    const r = runRegressionChecks(input({ extra: [CR_1_ALT] }));
    expect(r.remappedLabels).toEqual([]);
  });

  it("with a version_choice for the concept (AC-12-24), the chosen version is the shown version", () => {
    // "Not the version I know" on CR_1 records rg_cr_1/alt as the user's version (AC-12-05) and undoes the answer,
    // so the concept is unanswered and shows rg_cr_1/alt, which scores as CR_1 (identical slots): rank 1.
    const events: TasteEvent[] = [
      ...EVENTS,
      {
        kind: "answer",
        version_id: CR_1.version_id,
        answer: "wouldnt_order",
        chips: [{ kind: "not_my_version", other_version_id: CR_1_ALT.version_id }],
      },
    ];
    const pool = reachablePool(input({ extra: [CR_1_ALT], events })).map((e) => e.version_id);
    expect(pool[0]).toBe(CR_1_ALT.version_id);
    expect(pool).not.toContain(CR_1.version_id);

    // The base labels keep the Crave on rg_cr_1/common, which is now the version that is not shown.
    const r = runRegressionChecks(input({ extra: [CR_1_ALT], events }));
    expect(r.topCraves.ranks).toEqual([1, 2, 23]);
    expect(r.topCraves.pass).toBe(true);
    expect(r.remappedLabels).toEqual([{ labelled: CR_1.version_id, shown: CR_1_ALT.version_id }]);
  });

  it("the report lists them: first the count, then one line per label 'labelled -> shown'", () => {
    const labels = {
      ...withoutKey(LABELS, CR_1.version_id),
      [CR_1_ALT.version_id]: "crave" as const,
      "bm_guo_bao_rou/ketchup": "would_order" as const,
    };
    const r = runRegressionChecks(input({ extra: [CR_1_ALT], labels }));
    const section = remapSection(formatRegressionReport(r, Object.keys(BENCHMARK_EXPECTED)));
    expect(section.length).toBeGreaterThanOrEqual(3);
    expect(section[0]).toMatch(/\b2\b/);
    const mapLines = section.filter((l) => l.includes(" -> "));
    expect(mapLines).toHaveLength(2);
    expect(mapLines.some((l) => l.includes("bm_guo_bao_rou/ketchup -> bm_guo_bao_rou/classic"))).toBe(true);
    expect(mapLines.some((l) => l.includes(`${CR_1_ALT.version_id} -> ${CR_1.version_id}`))).toBe(true);
  });

  it("the report has no remapped-label lines when every label is on its shown version", () => {
    const text = formatRegressionReport(runRegressionChecks(input()), Object.keys(BENCHMARK_EXPECTED));
    expect(text).not.toContain(" -> ");
  });
});
