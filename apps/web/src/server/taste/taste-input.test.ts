/**
 * Issue #266 round 2, coordinator ruling B1 (spec audit 2026-12-25): the one adapter from a `public.dishes` row to
 * the taste engine's row (`engineRowOf`, src/server/taste/taste-input.ts), reached through the real `dishFromRow`.
 *
 * Specs: docs/features/11-data-model.md (field table, AC-11-42, AC-11-44); docs/features/12-taste-model.md AC-12-09
 * (P(eaten)), AC-12-13 (layer-3 slots), AC-12-23 (family), AC-12-27 (home tier); owner answer 3 (2026-12-25): a row
 * missing a taste-model field has no engine row, so it is hidden on Swipe and Today. Constants from
 * src/engine/config/taste-constants.ts. Synthetic rows only.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import {
  NO_ROWS,
  dishRow,
  feedbackRow,
  signalRow,
  snapshotFromRows,
  swipeRow,
  type DishListRow,
  type TasteRows,
} from "../../../tests/taste/route-fixtures";
import { TASTE_CONSTANTS as K } from "../../engine/config/taste-constants";
import { createProfile, pEaten, replay } from "../../engine/taste";
import { dishFromRow, type DishRow } from "../catalog/snapshot";
import { feedbackSignals, listMoveFor, type FeedbackAnswerKind, type FeedbackReason } from "../feedback/answer";
import { engineCatalog, engineRowOf, tasteEvents } from "./taste-input";

const china = dishRow({
  id: "cnrow/common",
  country: "CN",
  format: "noodle_soup",
  main: "beef",
  pattern: "mala",
  carrier: "broth",
  sources: { spicy_warm: 0.9, roasted_smoky: 0.5, numbing: 0.8 },
  popGlobal: 0.4,
  popHomeCn: 0.6,
  chinaTier: "well_known",
  gated: true,
  makeTimeMin: 40,
});

describe("engineRowOf: catalog row -> engine row (coordinator ruling B1)", () => {
  it("renames the database columns to the engine's field names", () => {
    const row = engineRowOf(dishFromRow(china));
    expect(row).not.toBeNull();
    expect(row).toMatchObject({
      version_id: "cnrow/common", // dish_id
      concept_id: "cnrow",
      country: "CN", // country_code
      pop_global: 0.4,
      pop_home_CN: 0.6, // pop_home_cn
      home_tier: "well_known", // china_tier
      gated: true, // is_gated
      name: "Synthetic cnrow/common", // canonical_name
      meal_eligible: true,
      is_common_version: true,
      make_time_min: 40,
    });
  });

  it("derives family as eat_format·main_ingredient, or eat_format alone when the main is varies (AC-12-23)", () => {
    expect(engineRowOf(dishFromRow(china))?.family).toBe("noodle_soup·beef");
    const varies = { ...china, dish_id: "varies/common", concept_id: "varies", main_ingredient: "varies" } as DishRow;
    expect(engineRowOf(dishFromRow(varies))?.family).toBe("noodle_soup");
  });

  it("derives the layer-3 slots from the columns (AC-12-13)", () => {
    const slots = engineRowOf(dishFromRow(china))?.slots;
    expect(slots).toMatchObject({
      pattern: "mala",
      carrier: "broth",
      main: "beef",
      texture: "none",
      format: "noodle_soup",
    });
    // Aroma: the top AROMA_SOURCES_MAX aroma families at or above AROMA_SOURCE_MIN; `numbing` is never an aroma family.
    expect(slots?.aroma).toContain("spicy_warm");
    expect(slots?.aroma).toContain("roasted_smoky");
    expect(slots?.aroma).not.toContain("numbing");
  });

  it("a null country_code becomes an empty country, never a home", () => {
    const row = engineRowOf(dishFromRow({ ...china, country_code: null, pop_home_cn: null, pop_home_cn_source: null, china_tier: null } as DishRow));
    expect(row?.country).toBe("");
  });

  it("a China-home user gets a finite P(eaten) = P_HOME_WEIGHT x pop_home_CN for a China dish (AC-12-09; audit NaN case)", () => {
    const row = engineRowOf(dishFromRow(china))!;
    const p = pEaten(row, createProfile({ home_countries: ["CN"] }));
    expect(Number.isFinite(p)).toBe(true);
    // 0.9 x 0.6 = 0.54
    expect(p).toBeCloseTo(K.P_HOME_WEIGHT * 0.6, 9);
  });

  it("a non-China home reads pop_global for the same dish: P_GLOBAL_WEIGHT x pop_global (AC-12-09)", () => {
    const row = engineRowOf(dishFromRow(china))!;
    // 0.7 x 0.4 = 0.28
    expect(pEaten(row, createProfile({ home_countries: ["JP"] }))).toBeCloseTo(K.P_GLOBAL_WEIGHT * 0.4, 9);
  });

  const REQUIRED = [
    "pattern",
    "carrier",
    "main_ingredient",
    "main_seasoned",
    "eat_format",
    "crisp_element",
    "flavour_sources",
    "meal_eligible",
  ] as const;

  it.each(REQUIRED)("a row with %s null has no engine row (owner answer 3)", (column) => {
    const row = { ...china, [column]: null } as DishRow;
    expect(engineRowOf(dishFromRow(row))).toBeNull();
  });

  it.each(REQUIRED)("a row without the %s column has no engine row (owner answer 3)", (column) => {
    const row = { ...china } as Record<string, unknown>;
    delete row[column];
    expect(engineRowOf(dishFromRow(row as DishRow))).toBeNull();
  });
});

/**
 * #266 round 5, review-correctness.md finding 1: one "How was it?" answer counts once (AC-12-07 one eaten signal per
 * answer, AC-12-08 the profile is the replay of the answers, AC-11-48 rule (b) each answer counts once). The rows are
 * built with #252's own writer helpers (src/server/feedback/answer.ts): one feedback row, its signals (the answer's
 * kind, plus one per chip with Wouldn't order) and the list move. The meal log of the answer is left out on purpose:
 * Eat this is its own eaten signal (AC-12-06), so the test isolates the answer.
 */
describe("one How was it? answer, as #252 writes it, counts once (AC-12-07, AC-12-08, AC-11-48 rule b)", () => {
  const AT = "2026-11-01T12:00:00.000Z";
  // A non-home dish of FR (pop_global 0.4) and a second FR dish of another family.
  const eaten = dishRow({ id: "fra/common", country: "FR", format: "plate", main: "beef", popGlobal: 0.4 });
  const sibling = dishRow({ id: "frb/common", country: "FR", format: "salad", main: "vegetable", popGlobal: 0.5 });
  const snapshot = snapshotFromRows([eaten, sibling]);
  const catalog = engineCatalog(snapshot).rows;
  const eatenRow = engineRowOf(dishFromRow(eaten))!;
  const siblingRow = engineRowOf(dishFromRow(sibling))!;

  /** The rows #252 writes for one answer on `fra/common`. */
  function answerRows(answer: FeedbackAnswerKind, reasons: readonly FeedbackReason[]): TasteRows {
    const version = eaten.dish_id;
    const signals = feedbackSignals(version, version, answer, reasons).map((s, i) =>
      signalRow(version, s.kind, "feedback", { id: `sig-${i}`, version_id: version, chip: s.chip, created_at: AT }),
    );
    const feedback = feedbackRow(version, {
      id: "fb-1",
      version_id: version,
      answer,
      reasons: [...reasons],
      signal_ids: signals.map((s) => s.id),
      answered_at: AT,
    });
    const move = listMoveFor(answer, reasons);
    const lists: DishListRow[] = move
      ? [
          {
            id: "list-1",
            list: move.list,
            dish_id: version,
            version_id: version,
            crave: move.crave,
            source: "feedback",
            created_at: AT,
            removed_at: null,
          },
        ]
      : [];
    return { ...NO_ROWS, feedback: [feedback], signals, lists };
  }

  const profileOf = (rows: TasteRows) =>
    replay(
      createProfile({ home_countries: [] }),
      tasteEvents(rows, snapshot).map((e) => e.event),
      catalog,
    );

  it("reference: the feedback row alone is one answer event with one eaten boost (1.3 family, 1.1 other)", () => {
    for (const [answer, reasons] of [
      ["crave", []],
      ["wouldnt_order", ["too_spicy", "too_sweet", "dont_show"]],
    ] as const) {
      const single = { ...NO_ROWS, feedback: answerRows(answer, reasons).feedback };
      expect(tasteEvents(single, snapshot).filter((e) => e.event.kind === "answer")).toHaveLength(1);
      const adj = profileOf(single).p_eaten_adj.FR!;
      expect(adj.families[eatenRow.family]).toBeCloseTo(K.EATEN_FAMILY_MULT, 9);
      expect(adj.other_families).toBeCloseTo(K.EATEN_COUNTRY_MULT, 9);
    }
  });

  it.each([
    ["Crave", "crave", []],
    // The owner's case (2026-12-25): chips are attributes of the one answer, deduped by answer id.
    ["one Wouldn't order with two chips", "wouldnt_order", ["too_spicy", "too_sweet"]],
    ["Wouldn't order with 2 chips and Don't show again", "wouldnt_order", ["too_spicy", "too_sweet", "dont_show"]],
  ] as const)("%s: one taste event, one eaten boost, P(eaten) of a single answer", (_, answer, reasons) => {
    const all = answerRows(answer, reasons);
    // The rows really are #252's shape: for Wouldn't order, 1 + 3 chip signals and a Not for me row.
    if (answer === "wouldnt_order") {
      expect(all.signals).toHaveLength(1 + reasons.length);
      expect(all.lists.map((l) => l.list)).toEqual((reasons as readonly string[]).includes("dont_show") ? ["not_for_me"] : []);
    }

    const events = tasteEvents(all, snapshot).filter((e) => e.event.version_id === eaten.dish_id);
    expect(events.filter((e) => e.event.kind === "answer")).toHaveLength(1);

    // The same profile as the feedback row alone (the single answer, with its chips).
    const single = profileOf({ ...NO_ROWS, feedback: all.feedback });
    const profile = profileOf(all);
    expect(profile).toEqual(single);

    // One eaten() boost: family x EATEN_FAMILY_MULT once (1.3, not 1.3^n), other families x EATEN_COUNTRY_MULT once.
    const adj = profile.p_eaten_adj.FR!;
    expect(adj.families[eatenRow.family]).toBeCloseTo(K.EATEN_FAMILY_MULT, 9);
    expect(adj.other_families).toBeCloseTo(K.EATEN_COUNTRY_MULT, 9);
    // P(eaten) = P_GLOBAL_WEIGHT x pop_global x EATEN_FAMILY_MULT = 0.7 x 0.4 x 1.3 = 0.364 (below P_CAP 0.95).
    expect(pEaten(eatenRow, profile)).toBeCloseTo(Math.min(K.P_CAP, K.P_GLOBAL_WEIGHT * 0.4 * K.EATEN_FAMILY_MULT), 9);
    // The sibling family: 0.7 x 0.5 x 1.1 = 0.385.
    expect(pEaten(siblingRow, profile)).toBeCloseTo(Math.min(K.P_CAP, K.P_GLOBAL_WEIGHT * 0.5 * K.EATEN_COUNTRY_MULT), 9);
  });
});

/**
 * #266 safety review of bbe0901 (.agent-handoff/266/review-safety-delta.md, finding 1): an old pre-#266 Swipe Nope and
 * a new Swipe Nope (Wouldn't order + Don't show again, AC-11-48) on the same dish. Each answer is paired with its own
 * `negative` swipe signal: the old row with the signal the old app wrote, the new row with the signal apply wrote for it
 * (src/server/swipe/swipe.ts: created_at = the action's createdAt). Undo on My Taste's Not for me undoes that signal
 * (AC-05-21), and the dish is hidden only until the user undoes it (AC-07-13, PRD rule 4, AC-11-48 rule b). When both
 * are undone, nothing on any list can undo an exclusion, so the taste model must not exclude the dish either.
 */
describe("an old and a new Swipe Nope on one dish, each undone on its own (AC-05-21, AC-07-13, AC-11-48 rule b; #266)", () => {
  const T_OLD = "2026-11-01T12:00:00.000Z";
  const T_OLD_UNDO = "2026-11-02T12:00:00.000Z";
  const T_NEW = "2026-12-20T12:00:00.000Z";
  const T_NEW_UNDO = "2026-12-21T12:00:00.000Z";
  const dish = dishRow({ id: "nopa/common", country: "FR", format: "plate", main: "beef", popGlobal: 0.4 });
  const snapshot = snapshotFromRows([dish]);
  const catalog = engineCatalog(snapshot).rows;
  const D = dish.dish_id;

  /** The old app's Nope: a swipe row with no version_id and its `negative` swipe signal (no version_id either). */
  const oldNope = (undone: boolean) => ({
    row: swipeRow(D, "nope", T_OLD),
    signal: signalRow(D, "negative", "swipe", { created_at: T_OLD, undone_at: undone ? T_OLD_UNDO : null }),
  });
  /** A Nope since #266: Wouldn't order + Don't show again, and the signal apply wrote at the action's createdAt. */
  const newNope = (undone: boolean) => ({
    row: swipeRow(D, "wouldnt_order", T_NEW, { reasons: ["dont_show"] }),
    signal: signalRow(D, "negative", "swipe", { version_id: D, created_at: T_NEW, undone_at: undone ? T_NEW_UNDO : null }),
  });
  const rowsOf = (...nopes: { row: ReturnType<typeof swipeRow>; signal: ReturnType<typeof signalRow> }[]): TasteRows => ({
    ...NO_ROWS,
    swipeActions: nopes.map((n) => n.row),
    signals: nopes.map((n) => n.signal),
  });
  const eventsOf = (rows: TasteRows) => tasteEvents(rows, snapshot).filter((e) => e.event.version_id === D);
  const dontShows = (rows: TasteRows) =>
    eventsOf(rows).filter((e) => e.event.kind === "answer" && (e.event.chips ?? []).some((c) => c.kind === "dont_show_again"));
  const excludedOf = (rows: TasteRows) =>
    replay(
      createProfile({ home_countries: [] }),
      tasteEvents(rows, snapshot).map((e) => e.event),
      catalog,
    ).excluded;

  it("reference: the old Nope alone, undone, reads as nothing (rule b)", () => {
    const rows = rowsOf(oldNope(true));
    expect(eventsOf(rows)).toEqual([]);
    expect(excludedOf(rows)).not.toContain(D);
  });

  it("old Nope undone, then a new Nope undone: no event for the dish, so no Don't show again and the dish is not excluded", () => {
    const rows = rowsOf(oldNope(true), newNope(true));
    expect(dontShows(rows)).toEqual([]);
    expect(eventsOf(rows)).toEqual([]);
    expect(excludedOf(rows)).not.toContain(D);
  });

  it("old Nope live, new Nope undone: the old Nope still stands, so the dish stays excluded", () => {
    const rows = rowsOf(oldNope(false), newNope(true));
    expect(dontShows(rows).length).toBeGreaterThan(0);
    expect(excludedOf(rows)).toContain(D);
  });

  it("old Nope undone, new Nope live: excluded, and the new Nope counts once (one answer event)", () => {
    const rows = rowsOf(oldNope(true), newNope(false));
    const answers = eventsOf(rows).filter((e) => e.event.kind === "answer");
    expect(answers).toHaveLength(1);
    expect(dontShows(rows)).toHaveLength(1);
    expect(excludedOf(rows).filter((x) => x === D)).toHaveLength(1);
  });
});
