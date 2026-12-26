// Taste-model regression checks (issue 246, docs/features/12-taste-model.md AC-12-21). Pure: no I/O.
//
// Before a change to a constant, a rule or catalog data merges:
//   (a) every Crave label ranks in the top REGRESSION_TOP_N of the reachable pool;
//   (b) median rank among unanswered mains: Crave < Would order < Wouldn't order (strict);
//   (c) the REGRESSION_BENCHMARK_COUNT benchmark dishes keep their layer-3 slot values (fewer recorded fails, issue 280).
// CI runs these on the synthetic fixture (tests/taste/regression-fixtures.ts); the coordinator runs them locally on
// the owner's private labels with `npm run eval:regression` (scripts/taste-regression.ts).
//
// Defaults the coordinator accepted (.agent-handoff/246/tests.md):
//   - the reachable pool is the unanswered meal-eligible mains that pass Today's filters (dietary floor via
//     isEligible, AC-12-12), one shown version per concept (AC-12-24), with no P(eaten) floor;
//   - a Crave label outside the pool fails check (a) (rank null); labels outside the pool are left out of the medians;
//   - the benchmark slots are the 8 layer-3 slot values as the engine reads them (aroma strongest first).
// Coordinator default 2026-12-25 (issue 280, AC-12-31):
//   - a label on a version that is not its concept's shown version (version_choice, else the shown common version,
//     AC-12-24) counts for the shown version (remappedLabels);
//   - two labels that map to one shown version count once: the label on the shown version wins, else the first in
//     file order; the others are duplicates, not counted (duplicateLabels).
// Every model constant comes from ../config/taste-constants through the engine; REGRESSION_TOP_N is a check
// threshold, not a model constant.
import { SLOT_NAMES, type SlotName } from "../config/taste-constants";
import { createProfile, filterCandidate, replay, scoreDish, type TasteDish, type TasteEvent } from "../taste";
import { slotValues } from "../taste/aroma";
import { shownVersions, type TodayRow } from "../today/slots";

/** AC-12-21: "the owner's round-2 craves rank in the top 30 of the reachable pool". */
export const REGRESSION_TOP_N = 30;
/** AC-12-21 (c): "the 7 benchmark dishes keep their slots"; fewer recorded benchmarks fail the check (AC-12-31). */
export const REGRESSION_BENCHMARK_COUNT = 7;

export type RegressionLabel = "crave" | "would_order" | "wouldnt_order";
export type BenchmarkSlots = Readonly<Record<SlotName, readonly string[]>>;

export interface RegressionInput {
  readonly catalog: ReadonlyMap<string, TodayRow>;
  /** The shared server-side eligibility function (07) with the user's rules. */
  readonly isEligible: (row: TodayRow) => boolean;
  /** The user's home countries. */
  readonly homes: readonly string[];
  /** The user's answers and other taste events, oldest first (the "training" signals). */
  readonly events: readonly TasteEvent[];
  /** Held-out labels by version_id. */
  readonly labels: Readonly<Record<string, RegressionLabel>>;
  /** The recorded slot values of the benchmark dishes by version_id. */
  readonly benchmarks: Readonly<Record<string, BenchmarkSlots>>;
}

export interface PoolEntry {
  readonly version_id: string;
  /** 1-based. */
  readonly rank: number;
  readonly score: number;
}

export interface RegressionResult {
  readonly pass: boolean;
  readonly poolSize: number;
  readonly topCraves: { readonly pass: boolean; readonly topN: number; readonly ranks: readonly (number | null)[] };
  readonly medianOrder: {
    readonly pass: boolean;
    readonly medians: Readonly<Record<RegressionLabel, number | null>>;
  };
  readonly benchmarkSlots: {
    readonly pass: boolean;
    readonly checked: number;
    readonly changed: readonly {
      readonly version_id: string;
      readonly slot: SlotName;
      readonly expected: readonly string[];
      readonly actual: readonly string[];
    }[];
    readonly missing: readonly string[];
  };
  /** Counted labels that sat on a version that is not shown, moved to the shown version (file order). */
  readonly remappedLabels: readonly LabelMove[];
  /** Labels dropped because another label already counts for the same shown version (file order). */
  readonly duplicateLabels: readonly LabelMove[];
}

/** A label's version id and the shown version id it maps to. Dish ids only, never the label value. */
export interface LabelMove {
  readonly labelled: string;
  readonly shown: string;
}

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The reachable pool, ranked by scoreDish high to low; equal scores by version_id. */
export function reachablePool(input: RegressionInput): PoolEntry[] {
  return poolFor(input, profileOf(input));
}

function profileOf(input: RegressionInput) {
  return replay(createProfile({ home_countries: input.homes }), input.events, input.catalog);
}

function poolFor(input: RegressionInput, profile: ReturnType<typeof profileOf>): PoolEntry[] {
  const { catalog } = input;
  // AC-12-25: an answer on any version counts as answering the dish.
  const answered = new Set<string>();
  for (const id of Object.keys(profile.answers)) {
    const concept = catalog.get(id)?.concept_id;
    if (concept !== undefined) answered.add(concept);
  }
  const ctx = {
    catalog,
    // Every row filterCandidate sees comes from input.catalog, so it is a TodayRow.
    isEligible: (d: TasteDish) => input.isEligible(d as TodayRow),
    surface: "today" as const,
  };
  const scored: { version_id: string; score: number }[] = [];
  for (const row of shownVersions(catalog, profile)) {
    if (row.meal_role !== "main" || !row.meal_eligible) continue;
    if (answered.has(row.concept_id)) continue;
    if (!filterCandidate(row, profile, ctx).keep) continue;
    scored.push({ version_id: row.version_id, score: scoreDish(row, profile, catalog).score });
  }
  scored.sort((a, b) => b.score - a.score || byId(a.version_id, b.version_id));
  return scored.map((s, i) => ({ ...s, rank: i + 1 }));
}

/** The 8 layer-3 slot values of a row as the engine reads them (aroma = aromaOf(flavour_sources)). */
export function benchmarkSlotValues(row: TasteDish): Record<SlotName, string[]> {
  const out = {} as Record<SlotName, string[]>;
  for (const s of SLOT_NAMES) out[s] = [...slotValues(row, s)];
  return out;
}

function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const sameValues = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * The labels that count, each on its concept's shown version (AC-12-24), plus the moves and the dropped duplicates.
 * A label on a version id that is not in the catalog keeps its id (it is then not in the pool).
 */
function countedLabels(
  input: RegressionInput,
  profile: ReturnType<typeof profileOf>,
): { counted: [string, RegressionLabel][]; remapped: LabelMove[]; duplicates: LabelMove[] } {
  const shownOf = new Map(shownVersions(input.catalog, profile).map((row) => [row.concept_id, row.version_id]));
  const entries = Object.entries(input.labels).map(([labelled, label]) => {
    const concept = input.catalog.get(labelled)?.concept_id;
    const shown = (concept !== undefined ? shownOf.get(concept) : undefined) ?? labelled;
    return { labelled, shown, label };
  });
  // Per shown version: the label on the shown version itself, else the first in file order.
  const winner = new Map<string, (typeof entries)[number]>();
  for (const e of entries) if (e.labelled === e.shown) winner.set(e.shown, e);
  for (const e of entries) if (!winner.has(e.shown)) winner.set(e.shown, e);
  const counted: [string, RegressionLabel][] = [];
  const remapped: LabelMove[] = [];
  const duplicates: LabelMove[] = [];
  for (const e of entries) {
    if (winner.get(e.shown) !== e) {
      duplicates.push({ labelled: e.labelled, shown: e.shown });
      continue;
    }
    counted.push([e.shown, e.label]);
    if (e.labelled !== e.shown) remapped.push({ labelled: e.labelled, shown: e.shown });
  }
  return { counted, remapped, duplicates };
}

export function runRegressionChecks(input: RegressionInput): RegressionResult {
  const profile = profileOf(input);
  const pool = poolFor(input, profile);
  const rankOf = new Map(pool.map((e) => [e.version_id, e.rank]));
  const { counted: labelled, remapped, duplicates } = countedLabels(input, profile);

  // (a) Every Crave label in the top N; a Crave outside the pool fails (rank null, listed last).
  const craveRanks = labelled.filter(([, l]) => l === "crave").map(([id]) => rankOf.get(id) ?? null);
  const inPool = craveRanks.filter((r): r is number => r !== null).sort((a, b) => a - b);
  const ranks = [...inPool, ...craveRanks.filter((r) => r === null)];
  const topCraves = {
    pass: ranks.length > 0 && ranks.every((r) => r !== null && r <= REGRESSION_TOP_N),
    topN: REGRESSION_TOP_N,
    ranks,
  };

  // (b) Median rank per label among the labelled dishes in the pool; strict order.
  const ranksFor = (label: RegressionLabel) =>
    labelled.flatMap(([id, l]) => (l === label && rankOf.has(id) ? [rankOf.get(id)!] : []));
  const medians = {
    crave: median(ranksFor("crave")),
    would_order: median(ranksFor("would_order")),
    wouldnt_order: median(ranksFor("wouldnt_order")),
  };
  const { crave, would_order, wouldnt_order } = medians;
  const medianOrder = {
    pass: crave !== null && would_order !== null && wouldnt_order !== null && crave < would_order && would_order < wouldnt_order,
    medians,
  };

  // (c) Each benchmark row keeps its recorded slot values.
  const changed: RegressionResult["benchmarkSlots"]["changed"][number][] = [];
  const missing: string[] = [];
  let checked = 0;
  for (const [id, expected] of Object.entries(input.benchmarks)) {
    const row = input.catalog.get(id);
    if (!row) {
      missing.push(id);
      continue;
    }
    checked += 1;
    const actual = benchmarkSlotValues(row);
    for (const s of SLOT_NAMES) {
      const want = expected[s] ?? [];
      if (!sameValues(want, actual[s])) changed.push({ version_id: id, slot: s, expected: want, actual: actual[s] });
    }
  }
  const benchmarkSlots = {
    pass: checked >= REGRESSION_BENCHMARK_COUNT && changed.length === 0 && missing.length === 0,
    checked,
    changed,
    missing,
  };

  return {
    pass: topCraves.pass && medianOrder.pass && benchmarkSlots.pass,
    poolSize: pool.length,
    topCraves,
    medianOrder,
    benchmarkSlots,
    remappedLabels: remapped,
    duplicateLabels: duplicates,
  };
}

export interface RegressionReportOptions {
  /**
   * Local console only (runner flag `--show-remapped`, AC-12-31): one line per remapped or duplicate label,
   * `<labelled> -> <shown>` (catalog dish ids, never a label value). Never in CI logs or a committed file.
   */
  readonly showRemapped?: boolean;
}

const verdict = (pass: boolean): string => (pass ? "PASS" : "FAIL");
const num = (n: number | null): string => (n === null ? "none" : String(n));

/**
 * The text the local runner prints: pass / fail, ranks and the count of labels not on the shown version. Without
 * `showRemapped` it never names a labelled dish; with it, the remapped and duplicate labels are listed by dish id only
 * (no label value). A benchmark is named by its position in the recorded benchmark list (a benchmark may also be
 * labelled).
 */
export function formatRegressionReport(
  result: RegressionResult,
  benchmarkOrder?: readonly string[],
  options: RegressionReportOptions = {},
): string {
  const { topCraves: a, medianOrder: b, benchmarkSlots: c } = result;
  const position = (id: string): string => {
    const i = benchmarkOrder?.indexOf(id) ?? -1;
    return i >= 0 ? `#${i + 1}` : "#?";
  };
  const lines = [
    `AC-12-21 taste-model regression: ${verdict(result.pass)} (reachable pool: ${result.poolSize} dishes)`,
    `(a) Crave labels in the top ${a.topN}: ${verdict(a.pass)}; ranks ${a.ranks.length > 0 ? a.ranks.map(num).join(", ") : "none"}` +
      (a.ranks.includes(null) ? " (none = not in the reachable pool)" : ""),
    `(b) median rank Crave < Would order < Wouldn't order: ${verdict(b.pass)}; ` +
      `${num(b.medians.crave)} / ${num(b.medians.would_order)} / ${num(b.medians.wouldnt_order)}`,
    `(c) benchmark slots unchanged: ${verdict(c.pass)}; ${c.checked} checked, ${c.changed.length} slot(s) changed, ` +
      `${c.missing.length} missing` +
      (c.checked < REGRESSION_BENCHMARK_COUNT ? ` (needs ${REGRESSION_BENCHMARK_COUNT} benchmarks)` : ""),
  ];
  if (benchmarkOrder) {
    for (const ch of c.changed) lines.push(`    benchmark ${position(ch.version_id)}: ${ch.slot} changed`);
    for (const id of c.missing) lines.push(`    benchmark ${position(id)}: not in the catalog`);
  }
  // Last section: no label value on these lines (AC-12-31).
  lines.push(
    `labels on a version that is not the shown version, counted for the shown version: ` +
      `${result.remappedLabels.length}; ` +
      `duplicates, not counted: ${result.duplicateLabels.length}`,
  );
  if (options.showRemapped) {
    for (const m of result.remappedLabels) lines.push(`    ${m.labelled} -> ${m.shown}`);
    for (const m of result.duplicateLabels) lines.push(`    ${m.labelled} -> ${m.shown} (duplicate, not counted)`);
  }
  return `${lines.join("\n")}\n`;
}
