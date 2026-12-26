// Issue #280, AC-12-21: the #246 review follow-ups on the regression checks (src/engine/eval/regression.ts) and the
// local runner (scripts/taste-regression.ts, `npm run eval:regression`).
//
// 1. Check (c) needs the 7 benchmark dishes (AC-12-21: "the 7 benchmark dishes keep their slots"). Fewer than 7
//    recorded benchmarks fails (c); today an empty benchmark set passes, so a catalog file without benchmarks would
//    report PASS without checking anything.
// 2. A label on a version that is not the shown version of its dish (coordinator default 2026-12-25,
//    .agent-handoff/280/owner-answers.md answers 1 and 2):
//    - it counts for the concept's shown version: it takes that version's rank, so it is not "not in pool" and does
//      not fail check (a), and it enters the medians of check (b) at that rank;
//    - the shown version is the common version, or the profile's version_choice for the concept when there is one
//      (AC-12-24, the same rule as shownVersions);
//    - two labels that map to one shown version count once: the label on the shown version wins, else the first in
//      file order; the dropped one is listed as "duplicate, not counted";
//    - the report always prints the count of remapped labels (a line containing "not the shown version"). The
//      per-label lines "<labelled version id> -> <shown version id>" (catalog dish ids only, never a label value)
//      print only with the local-only option `showRemapped` (runner flag `--show-remapped`).
//
// Interface these tests expect from ./regression, on top of #246:
//   RegressionResult.remappedLabels:  readonly { labelled: string; shown: string }[]   counted labels moved to the
//                                     shown version
//   RegressionResult.duplicateLabels: readonly { labelled: string; shown: string }[]   labels dropped as duplicates
//   formatRegressionReport(result, benchmarkOrder?, { showRemapped?: boolean })
//
// Every row, id and label is synthetic (tests/taste/regression-fixtures.ts). Ranks are the hand-computed ranks of that
// fixture's header: CR_1 rank 1, CR_2 2, CR_3 23, WO_1..3 24..26, bm_guo_bao_rou/classic 37, WN_1..3 41..43.
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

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

/** A second and a third version of CR_1's concept, identical to CR_1 except that they are not the common version. */
const CR_1_ALT: TodaySynthetic = tdish({ ...LOVE_ARGS, id: "rg_cr_1/alt", family: "rg_cr_1", format: "plate", is_common_version: false });
const CR_1_ALT2: TodaySynthetic = tdish({ ...LOVE_ARGS, id: "rg_cr_1/alt2", family: "rg_cr_1", format: "plate", is_common_version: false });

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

const LABEL_VALUE = /crave|would.?order|wouldn.?t.?order/i;
const ORDER = Object.keys(BENCHMARK_EXPECTED);

/** The report lines from the count line of the remapped labels on. */
function remapSection(text: string): string[] {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => /not the shown version/.test(l));
  return i < 0 ? [] : lines.slice(i);
}

/** CR_1's Crave moved to rg_cr_1/alt, plus a Would order on bm_guo_bao_rou/ketchup: 2 remapped labels. */
const TWO_REMAPPED: Readonly<Record<string, RegressionLabel>> = {
  ...withoutKey(LABELS, CR_1.version_id),
  [CR_1_ALT.version_id]: "crave",
  "bm_guo_bao_rou/ketchup": "would_order",
};

describe("AC-12-21 check (c) needs all 7 benchmark dishes", () => {
  it("precondition: the fixture records exactly 7 benchmarks, and (c) passes with all 7", () => {
    expect(ORDER).toHaveLength(7);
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
    expect(r.duplicateLabels).toEqual([]);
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
    expect(r.duplicateLabels).toEqual([]);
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
});

describe("AC-12-21 two labels that map to one shown version count once (coordinator default 2026-12-25, answer 2)", () => {
  it("the label on the shown version wins; the other is a duplicate, not counted", () => {
    // CR_1 (shown) keeps its Crave; a Would order on rg_cr_1/alt maps to CR_1 too and is dropped.
    // Counted: Crave 1, 2, 23; Would order 24, 25, 26 (median 25), as on the base fixture.
    const labels = { [CR_1_ALT.version_id]: "would_order" as const, ...LABELS };
    const r = runRegressionChecks(input({ extra: [CR_1_ALT], labels }));
    expect(r.topCraves.ranks).toEqual([1, 2, 23]);
    expect(r.medianOrder.medians).toEqual({ crave: 2, would_order: 25, wouldnt_order: 42 });
    expect(r.remappedLabels).toEqual([]);
    expect(r.duplicateLabels).toEqual([{ labelled: CR_1_ALT.version_id, shown: CR_1.version_id }]);
  });

  it("with no label on the shown version, the first in file order wins", () => {
    // No label on CR_1. File order: rg_cr_1/alt2 (Would order) before rg_cr_1/alt (Crave); both map to CR_1 (rank 1).
    // Counted: alt2 as Would order at rank 1; alt dropped. Crave ranks 2, 23 (median 12.5);
    // Would order 1, 24, 25, 26 (median 24.5); Wouldn't order 42.
    const labels: Record<string, RegressionLabel> = {
      [CR_1_ALT2.version_id]: "would_order",
      [CR_1_ALT.version_id]: "crave",
      ...withoutKey(LABELS, CR_1.version_id),
    };
    const r = runRegressionChecks(input({ extra: [CR_1_ALT, CR_1_ALT2], labels }));
    expect(r.topCraves.ranks).toEqual([2, 23]);
    expect(r.medianOrder.medians).toEqual({ crave: 12.5, would_order: 24.5, wouldnt_order: 42 });
    expect(r.remappedLabels).toEqual([{ labelled: CR_1_ALT2.version_id, shown: CR_1.version_id }]);
    expect(r.duplicateLabels).toEqual([{ labelled: CR_1_ALT.version_id, shown: CR_1.version_id }]);
  });
});

describe("AC-12-21 the report: count always, dish-id lines only with the local-only option (answer 1)", () => {
  it("without showRemapped: the count line only, no 'labelled -> shown' line", () => {
    const r = runRegressionChecks(input({ extra: [CR_1_ALT], labels: TWO_REMAPPED }));
    const text = formatRegressionReport(r, ORDER);
    const section = remapSection(text);
    expect(section.length).toBeGreaterThan(0);
    expect(section[0]).toMatch(/\b2\b/);
    expect(text).not.toContain(" -> ");
    expect(text).not.toContain(CR_1_ALT.version_id);
    expect(text).not.toContain("bm_guo_bao_rou/ketchup");
  });

  it("with showRemapped: the count, then one line per label 'labelled -> shown'", () => {
    const r = runRegressionChecks(input({ extra: [CR_1_ALT], labels: TWO_REMAPPED }));
    const section = remapSection(formatRegressionReport(r, ORDER, { showRemapped: true }));
    expect(section[0]).toMatch(/\b2\b/);
    const mapLines = section.filter((l) => l.includes(" -> "));
    expect(mapLines).toHaveLength(2);
    expect(mapLines.some((l) => l.includes("bm_guo_bao_rou/ketchup -> bm_guo_bao_rou/classic"))).toBe(true);
    expect(mapLines.some((l) => l.includes(`${CR_1_ALT.version_id} -> ${CR_1.version_id}`))).toBe(true);
  });

  it("with showRemapped: a dropped duplicate is listed as 'duplicate, not counted'", () => {
    const labels = { [CR_1_ALT.version_id]: "would_order" as const, ...LABELS };
    const r = runRegressionChecks(input({ extra: [CR_1_ALT], labels }));
    const lines = formatRegressionReport(r, ORDER, { showRemapped: true }).split("\n");
    const dup = lines.filter((l) => l.includes(`${CR_1_ALT.version_id} -> ${CR_1.version_id}`));
    expect(dup).toHaveLength(1);
    expect(dup[0]).toMatch(/duplicate, not counted/);
    // without the option the duplicate's id does not print
    expect(formatRegressionReport(r, ORDER)).not.toContain(CR_1_ALT.version_id);
  });

  it("no label value is printed next to a dish id in either mode", () => {
    const labels = { ...TWO_REMAPPED, [CR_1_ALT2.version_id]: "wouldnt_order" as const };
    const r = runRegressionChecks(input({ extra: [CR_1_ALT, CR_1_ALT2], labels }));
    for (const showRemapped of [false, true]) {
      const section = remapSection(formatRegressionReport(r, ORDER, { showRemapped }));
      expect(section.length, String(showRemapped)).toBeGreaterThan(0);
      for (const line of section.filter((l) => l.trim() !== "")) {
        expect(line, `${showRemapped}: ${line}`).not.toMatch(LABEL_VALUE);
      }
    }
  });

  it("no remapped-label line when every label is on its shown version", () => {
    const text = formatRegressionReport(runRegressionChecks(input()), ORDER, { showRemapped: true });
    expect(text).not.toContain(" -> ");
  });
});

// ---- The runner flag: `npm run eval:regression -- ... --show-remapped` (files outside the repo, synthetic) ----

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "../../..");
const LABELS_FILE = path.join(tmpdir(), `fh-280-labels-${process.pid}.json`);
const CATALOG_FILE = path.join(tmpdir(), `fh-280-catalog-${process.pid}.json`);

function writeRunnerFiles(): void {
  const rows = [...regressionCatalog([CR_1_ALT]).values()].map((row) => ({ ...row, eligibility: toTodayEligibilityDish(row) }));
  writeFileSync(
    LABELS_FILE,
    JSON.stringify({ format: "flavor-hunter-regression-labels/1", homes: HOMES, rules: makeRules([]), events: EVENTS, labels: TWO_REMAPPED }),
  );
  writeFileSync(CATALOG_FILE, JSON.stringify({ format: "flavor-hunter-regression-catalog/1", rows, benchmarks: BENCHMARK_EXPECTED }));
}

function runRunner(extra: readonly string[]) {
  const r = spawnSync("npm", ["run", "-s", "eval:regression", "--", "--labels", LABELS_FILE, "--catalog", CATALOG_FILE, ...extra], {
    cwd: WEB,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, INIT_CWD: WEB },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

afterAll(() => {
  rmSync(LABELS_FILE, { force: true });
  rmSync(CATALOG_FILE, { force: true });
});

describe("AC-12-21 local runner: --show-remapped", () => {
  it("without the flag: PASS, the count, and no remapped dish id", () => {
    writeRunnerFiles();
    const r = runRunner([]);
    expect(r.status, r.stderr).toBe(0);
    expect(remapSection(r.stdout)[0]).toMatch(/\b2\b/);
    expect(r.stdout).not.toContain(" -> ");
    expect(r.stdout).not.toContain(CR_1_ALT.version_id);
  });

  it("with the flag: the two 'labelled -> shown' lines, no label value on them", () => {
    writeRunnerFiles();
    const r = runRunner(["--show-remapped"]);
    expect(r.status, r.stderr).toBe(0);
    const mapLines = r.stdout.split("\n").filter((l) => l.includes(" -> "));
    expect(mapLines).toHaveLength(2);
    expect(mapLines.some((l) => l.includes(`${CR_1_ALT.version_id} -> ${CR_1.version_id}`))).toBe(true);
    for (const l of mapLines) expect(l).not.toMatch(LABEL_VALUE);
  });
});
