// Taste-model regression checks (issue 246, docs/features/12-taste-model.md AC-12-21). Pure: no I/O.
//
// Before a change to a constant, a rule or catalog data merges:
//   (a) every Crave label ranks in the top REGRESSION_TOP_N of the reachable pool;
//   (b) median rank among unanswered mains: Crave < Would order < Wouldn't order (strict);
//   (c) the benchmark dishes keep their layer-3 slot values.
// CI runs these on the synthetic fixture (tests/taste/regression-fixtures.ts); the coordinator runs them locally on
// the owner's private labels with `npm run eval:regression` (scripts/taste-regression.ts).
//
// Defaults the coordinator accepted (.agent-handoff/246/tests.md):
//   - the reachable pool is the unanswered meal-eligible mains that pass Today's filters (dietary floor via
//     isEligible, AC-12-12), one shown version per concept (AC-12-24), with no P(eaten) floor;
//   - a Crave label outside the pool fails check (a) (rank null); labels outside the pool are left out of the medians;
//   - the benchmark slots are the 8 layer-3 slot values as the engine reads them (aroma strongest first).
// Every model constant comes from ../config/taste-constants through the engine; REGRESSION_TOP_N is a check
// threshold, not a model constant.
import { SLOT_NAMES, type SlotName } from "../config/taste-constants";
import { createProfile, filterCandidate, replay, scoreDish, type TasteDish, type TasteEvent } from "../taste";
import { slotValues } from "../taste/aroma";
import { shownVersions, type TodayRow } from "../today/slots";

/** AC-12-21: "the owner's round-2 craves rank in the top 30 of the reachable pool". */
export const REGRESSION_TOP_N = 30;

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
}

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The reachable pool, ranked by scoreDish high to low; equal scores by version_id. */
export function reachablePool(input: RegressionInput): PoolEntry[] {
  const { catalog } = input;
  const profile = replay(createProfile({ home_countries: input.homes }), input.events, catalog);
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

export function runRegressionChecks(input: RegressionInput): RegressionResult {
  const pool = reachablePool(input);
  const rankOf = new Map(pool.map((e) => [e.version_id, e.rank]));
  const labelled = Object.entries(input.labels);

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
  const benchmarkSlots = { pass: changed.length === 0 && missing.length === 0, checked, changed, missing };

  return {
    pass: topCraves.pass && medianOrder.pass && benchmarkSlots.pass,
    poolSize: pool.length,
    topCraves,
    medianOrder,
    benchmarkSlots,
  };
}

const verdict = (pass: boolean): string => (pass ? "PASS" : "FAIL");
const num = (n: number | null): string => (n === null ? "none" : String(n));

/**
 * The text the local runner prints: pass / fail and ranks only. It never names a labelled dish; a benchmark is named
 * by its position in the recorded benchmark list (a benchmark may also be labelled).
 */
export function formatRegressionReport(result: RegressionResult, benchmarkOrder?: readonly string[]): string {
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
      `${c.missing.length} missing`,
  ];
  if (benchmarkOrder) {
    for (const ch of c.changed) lines.push(`    benchmark ${position(ch.version_id)}: ${ch.slot} changed`);
    for (const id of c.missing) lines.push(`    benchmark ${position(id)}: not in the catalog`);
  }
  return `${lines.join("\n")}\n`;
}
