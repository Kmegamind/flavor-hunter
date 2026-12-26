// Issue #284: the version Today and Swipe show without a version_choice is the concept's `shown_common_version` row
// (docs/features/12-taste-model.md AC-12-24 as rewritten 2026-12-25; docs/features/11-data-model.md AC-11-53), never a
// row picked by the delivered `is_common_version`. Answers stay concept-level (AC-12-25).
//
// The case: a concept whose delivered common version (is_common_version) is a relabel_pending row (4 live concepts on
// 2026-12-25). The pipeline derives shown_common_version on the catalog `/ref` row. The catalog snapshot drops every
// relabel_pending row (AC-11-49), so a reader of is_common_version finds no row for the concept and the dish vanishes;
// a reader of shown_common_version shows `/ref`. When the pending row is in the catalog anyway, it is never shown.
// After #264 flips the pending row to catalog, the shown flag moves to it, and an answer given on `/ref` before the
// flip still answers the concept (AC-12-25).
//
// Readers pinned here (grep of apps/web/src for is_common_version on 2026-12-25): src/engine/today/slots.ts
// `shownVersions` (Today, also used by src/engine/eval/regression.ts) and src/engine/swipe/card-stack.ts
// `shownVersions` (Swipe). src/server/legacy/legacy-answers.ts carries the field in its row type but never reads it
// (old null version_ids resolve to the row's own dish id, AC-11-48). Synthetic fixture only.
import { describe, expect, it } from "vitest";

import { eligible } from "./eligibility/eligibility";
import { makeRules } from "./eligibility/test-fixtures";
import { createProfile, type TasteEvent, type TasteProfile } from "./taste";
import { buildBatch } from "./swipe/card-stack";
import { shownVersions, type TodayRow } from "./today/slots";
import {
  STACK_NONHOME,
  STACK_VERSION_COMMON,
  STACK_VERSION_OTHER,
  catalogOf,
  toEligibilityDish,
  type SyntheticDish,
} from "../../tests/taste/fixtures";
import { LOVE_ARGS, tdish, type TodaySynthetic } from "../../tests/taste/today-fixtures";

const NOW = "2026-12-24T12:00:00.000Z";
const NO_RULES = (d: unknown): boolean => eligible(toEligibilityDish(d as SyntheticDish), makeRules()).ok;

// ---- Today (src/engine/today/slots.ts shownVersions) ----

/** The catalog `/ref` row: not the delivered common, but the shown one. */
const T_REF = tdish({ ...LOVE_ARGS, id: "pend/ref", country: "LB", family: "lb_pend", format: "plate", is_common_version: false, shown_common_version: true });
/** The delivered common: a relabel_pending row, never shown. */
const T_PENDING = tdish({ ...LOVE_ARGS, id: "pend/egg", country: "LB", family: "lb_pend", format: "plate", is_common_version: true, shown_common_version: false });
/** After #264 makes the pending row a catalog row, the next publish moves the shown flag (AC-11-53). */
const T_REF_AFTER: TodaySynthetic = { ...T_REF, shown_common_version: false };
const T_EGG_AFTER: TodaySynthetic = { ...T_PENDING, shown_common_version: true };

const todayCatalog = (rows: readonly TodaySynthetic[]): ReadonlyMap<string, TodayRow> =>
  catalogOf(rows) as unknown as ReadonlyMap<string, TodayRow>;
const profile = (): TasteProfile => createProfile({ home_countries: ["CN"] });
const shownIds = (rows: readonly TodaySynthetic[], p: TasteProfile = profile()): string[] =>
  shownVersions(todayCatalog(rows), p).map((r) => r.version_id).sort();

describe("Today shows the shown_common_version row without a version_choice (AC-12-24, AC-11-53)", () => {
  it("snapshot shape (pending row dropped): the concept still shows, as its catalog /ref row", () => {
    expect(shownIds([T_REF])).toEqual([T_REF.version_id]);
  });

  it("with the pending delivered common in the catalog: /ref is shown and the pending row never is", () => {
    expect(shownIds([T_PENDING, T_REF])).toEqual([T_REF.version_id]);
  });

  it("after the flip (#264): the formerly pending row is shown, /ref is not", () => {
    expect(shownIds([T_REF_AFTER, T_EGG_AFTER])).toEqual([T_EGG_AFTER.version_id]);
  });

  it("a stored version_choice still wins over the shown common version (AC-12-05)", () => {
    const p: TasteProfile = { ...profile(), version_choice: { pend: T_REF_AFTER.version_id } };
    expect(shownIds([T_REF_AFTER, T_EGG_AFTER], p)).toEqual([T_REF_AFTER.version_id]);
  });
});

// ---- Swipe (src/engine/swipe/card-stack.ts shownVersions, step 0) ----

/** The catalog `/ref` row of the empanada concept: not delivered as common, shown. */
const S_REF: SyntheticDish = { ...STACK_VERSION_OTHER, is_common_version: false, shown_common_version: true };
/** The delivered common: relabel_pending, not shown. */
const S_PENDING: SyntheticDish = { ...STACK_VERSION_COMMON, is_common_version: true, shown_common_version: false };
const S_REF_AFTER: SyntheticDish = { ...S_REF, shown_common_version: false };
const S_EGG_AFTER: SyntheticDish = { ...S_PENDING, shown_common_version: true };

type Dated = { readonly at: string; readonly event: TasteEvent };

function cards(dishes: readonly SyntheticDish[], kind: "onboarding" | "batch" = "onboarding", events: readonly Dated[] = []): string[] {
  return buildBatch({
    kind,
    seed: "seed",
    now: NOW,
    homes: ["CN"],
    events,
    catalog: catalogOf(dishes),
    isEligible: NO_RULES,
    inBatch: [],
  }).cards.map((c) => c.version_id);
}

describe("Swipe shows the shown_common_version row without a version_choice (AC-12-24, AC-12-10 step 0, AC-11-53)", () => {
  it("snapshot shape (pending row dropped): the concept's card is its catalog /ref row", () => {
    expect(cards([S_REF, STACK_NONHOME[0]])).toContain(S_REF.version_id);
  });

  it("with the pending delivered common in the catalog: /ref is the card and the pending row never is", () => {
    const shown = cards([S_PENDING, S_REF, STACK_NONHOME[0]]);
    expect(shown).toContain(S_REF.version_id);
    expect(shown).not.toContain(S_PENDING.version_id);
  });

  it("after the flip (#264): the formerly pending row is the card, /ref is not", () => {
    const shown = cards([S_REF_AFTER, S_EGG_AFTER, STACK_NONHOME[0]]);
    expect(shown).toContain(S_EGG_AFTER.version_id);
    expect(shown).not.toContain(S_REF_AFTER.version_id);
  });
});

describe("answers stay concept-level across the flip (AC-12-25, AC-11-53)", () => {
  it("a Would order given on /ref before the flip still answers the concept after it: no card for either version", () => {
    const events: Dated[] = [
      { at: "2026-12-01T12:00:00.000Z", event: { kind: "answer", version_id: S_REF.version_id, answer: "would_order" } },
    ];
    expect(cards([S_REF_AFTER, S_EGG_AFTER, STACK_NONHOME[0]], "batch", events)).toEqual([STACK_NONHOME[0].version_id]);
  });
});
