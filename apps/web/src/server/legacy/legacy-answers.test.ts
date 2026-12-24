/**
 * Issue #247: the legacy reader (docs/features/11-data-model.md AC-11-48; AC-03-36, 04 data dependencies, AC-05-30).
 *
 * Rows written before the shared answer scale stay stored as they were (`nope`, `want`, `loved`, `fine`, old reasons,
 * `positive` / `negative` signals, `version_id` null). Every reader interprets them at read time through the one
 * table in AC-11-48; this module is that table, as a pure function over one user's rows. It is not wired into
 * eligibility or the engine in #247 (separate eligibility-core PR).
 *
 * Interface these tests define (src/server/legacy/legacy-answers.ts):
 *
 *   resolveVersionId(row: { dish_id; version_id: string | null }, catalog: CatalogVersionRow[]): string
 *     a null version_id resolves to the common version (`is_common_version`, AC-11-44) of the row's dish concept;
 *     an unsplit dish resolves to itself; a non-null version_id is kept.
 *
 *   readLegacyAnswers({ swipeActions, feedback, signals, current, catalog }): LegacyReading[]
 *     one reading per resolved version that reads as something; versions that read as nothing are left out.
 *     LegacyReading = { versionId, answer: "crave" | "wouldnt_order" | null, chips: shared chip ids,
 *                       list: "liked" | "want_to_eat" | "not_for_me" | null, eatThis: boolean,
 *                       from: { table, id }[] (every old row the reading was read from) }
 *     ★ on Liked is `answer: "crave"`; "no taste weight" is `answer: null`.
 *
 *   legacyRemovalUpdates(reading): { table, id, column: "undone_at" }[]
 *     what removing the dish from a list writes (rule e): undone_at on each old row it was read from, nothing else.
 *
 * Row shapes are the database columns (snake_case), so query results can be passed in unchanged.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import {
  legacyRemovalUpdates,
  readLegacyAnswers,
  resolveVersionId,
  type CatalogVersionRow,
  type LegacyFeedbackRow,
  type LegacyReading,
  type LegacySignalRow,
  type LegacySwipeRow,
} from "./legacy-answers";

const T0 = "2026-12-20T10:00:00.000Z";
const UNDONE = "2026-12-20T11:00:00.000Z";

// Synthetic catalog: one split concept (three versions, the common one is not the old `/ref` row) and unsplit dishes.
const SPLIT_REF = "FHT-CN-001/ref";
const SPLIT_COMMON = "FHT-CN-001/sichuan";
const SPLIT_OTHER = "FHT-CN-001/cantonese";
const DISHES = ["FHT-JP-001/ref", "FHT-JP-002/ref", "FHT-JP-003/ref", "FHT-JP-004/ref", "FHT-JP-005/ref"];
const [D1, D2, D3, D4, D5] = DISHES;
const CATALOG: CatalogVersionRow[] = [
  { dish_id: SPLIT_REF, concept_id: "FHT-CN-001", is_common_version: false },
  { dish_id: SPLIT_COMMON, concept_id: "FHT-CN-001", is_common_version: true },
  { dish_id: SPLIT_OTHER, concept_id: "FHT-CN-001", is_common_version: false },
  ...DISHES.map((dish_id) => ({ dish_id, concept_id: dish_id.split("/")[0], is_common_version: true })),
];

let seq = 0;
const nextId = (p: string) => `${p}-${++seq}`;

function swipe(dish_id: string, action: string, extra: Partial<LegacySwipeRow> = {}): LegacySwipeRow {
  return { id: nextId("sw"), dish_id, version_id: null, action, undone_at: null, created_at: T0, ...extra };
}
function feedback(dish_id: string, rating: string, extra: Partial<LegacyFeedbackRow> = {}): LegacyFeedbackRow {
  return {
    id: nextId("fb"),
    dish_id,
    version_id: null,
    rating,
    answer: null,
    reasons: [],
    signal_ids: [],
    undone_at: null,
    answered_at: T0,
    ...extra,
  };
}
function signal(dish_id: string, kind: string, source: string, extra: Partial<LegacySignalRow> = {}): LegacySignalRow {
  return {
    id: nextId("sg"),
    kind,
    dish_id,
    version_id: null,
    dimension: null,
    chip: null,
    source,
    undone_at: null,
    created_at: T0,
    ...extra,
  };
}

interface Rows {
  swipeActions?: LegacySwipeRow[];
  feedback?: LegacyFeedbackRow[];
  signals?: LegacySignalRow[];
  current?: { version_id: string }[];
}
function read(rows: Rows): LegacyReading[] {
  return readLegacyAnswers({
    swipeActions: rows.swipeActions ?? [],
    feedback: rows.feedback ?? [],
    signals: rows.signals ?? [],
    current: rows.current ?? [],
    catalog: CATALOG,
  });
}
/** The readings without their row references, chips sorted, for comparing with the AC-11-48 "Read as" column. */
function readAs(rows: Rows) {
  return read(rows)
    .map(({ versionId, answer, chips, list, eatThis }) => ({ versionId, answer, chips: [...chips].sort(), list, eatThis }))
    .sort((a, b) => (a.versionId < b.versionId ? -1 : 1));
}
const reading = (versionId: string, r: Partial<{ answer: string | null; chips: string[]; list: string | null; eatThis: boolean }>) => ({
  versionId,
  answer: null,
  chips: [],
  list: null,
  eatThis: false,
  ...r,
});

describe("resolveVersionId (AC-11-48, AC-11-44)", () => {
  it("a null version_id on a split concept resolves to the common version", () => {
    expect(resolveVersionId({ dish_id: SPLIT_REF, version_id: null }, CATALOG)).toBe(SPLIT_COMMON);
    expect(resolveVersionId({ dish_id: SPLIT_OTHER, version_id: null }, CATALOG)).toBe(SPLIT_COMMON);
  });

  it("a null version_id on an unsplit dish resolves to that dish", () => {
    expect(resolveVersionId({ dish_id: D1, version_id: null }, CATALOG)).toBe(D1);
  });

  it("a non-null version_id keeps its own version", () => {
    expect(resolveVersionId({ dish_id: SPLIT_REF, version_id: SPLIT_OTHER }, CATALOG)).toBe(SPLIT_OTHER);
  });

  it("readings are keyed by the resolved version", () => {
    expect(readAs({ swipeActions: [swipe(SPLIT_REF, "want")] })).toEqual([reading(SPLIT_COMMON, { list: "want_to_eat" })]);
  });
});

describe("readLegacyAnswers: the AC-11-48 table, one test per row", () => {
  it("swipe nope with its negative swipe signal reads as Wouldn't order, never Not for me", () => {
    const rows = { swipeActions: [swipe(D1, "nope")], signals: [signal(D1, "negative", "swipe")] };
    expect(readAs(rows)).toEqual([reading(D1, { answer: "wouldnt_order" })]);
  });

  it("swipe want with its positive swipe signal reads as a Want to eat entry with no taste weight", () => {
    const rows = { swipeActions: [swipe(D2, "want")], signals: [signal(D2, "positive", "swipe")] };
    expect(readAs(rows)).toEqual([reading(D2, { list: "want_to_eat" })]);
  });

  it("swipe curious (already undone) reads as nothing", () => {
    expect(readAs({ swipeActions: [swipe(D3, "curious", { undone_at: UNDONE })] })).toEqual([]);
  });

  it("swipe eat reads as Eat this; its card positive signal is not read as Save", () => {
    const rows = { swipeActions: [swipe(D4, "eat")], signals: [signal(D4, "positive", "card")] };
    expect(readAs(rows)).toEqual([reading(D4, { eatThis: true })]);
  });

  it("feedback loved with its positive signal reads as Crave, on Liked with the star", () => {
    const s = signal(D1, "positive", "feedback");
    const rows = { feedback: [feedback(D1, "loved", { signal_ids: [s.id] })], signals: [s] };
    expect(readAs(rows)).toEqual([reading(D1, { answer: "crave", list: "liked" })]);
  });

  it("feedback fine with its neutral signal reads as nothing", () => {
    const s = signal(D2, "neutral", "feedback");
    expect(readAs({ feedback: [feedback(D2, "fine", { signal_ids: [s.id] })], signals: [s] })).toEqual([]);
  });

  it("feedback not_for_me with its negative signal reads as Wouldn't order, never Not for me", () => {
    const s = signal(D3, "negative", "feedback");
    expect(readAs({ feedback: [feedback(D3, "not_for_me", { signal_ids: [s.id] })], signals: [s] })).toEqual([
      reading(D3, { answer: "wouldnt_order" }),
    ]);
  });

  it("feedback reason too_spicy with its too_much chili_heat signal reads as the Too spicy chip", () => {
    const neg = signal(D4, "negative", "feedback");
    const hot = signal(D4, "too_much", "feedback", { dimension: "chili_heat" });
    const rows = {
      feedback: [feedback(D4, "not_for_me", { reasons: ["too_spicy"], signal_ids: [neg.id, hot.id] })],
      signals: [neg, hot],
    };
    expect(readAs(rows)).toEqual([reading(D4, { answer: "wouldnt_order", chips: ["too_spicy"] })]);
  });

  it.each([
    ["too_mild", "too_little", "chili_heat"],
    ["too_heavy", "too_much", "richness"],
    ["too_sour", "too_much", "sour_citrus"],
    ["not_my_thing", null, null],
  ])("feedback reason %s reads as no chip and no effect beyond the row's answer", (reason, kind, dimension) => {
    const neg = signal(D5, "negative", "feedback");
    const scoped = kind ? [signal(D5, kind, "feedback", { dimension })] : [];
    const rows = {
      feedback: [feedback(D5, "not_for_me", { reasons: [reason], signal_ids: [neg.id, ...scoped.map((s) => s.id)] })],
      signals: [neg, ...scoped],
    };
    expect(readAs(rows)).toEqual([reading(D5, { answer: "wouldnt_order" })]);
  });

  it("an old Today card negative signal (Not for me) reads as Wouldn't order + Don't show again, on Not for me", () => {
    expect(readAs({ signals: [signal(D1, "negative", "card")] })).toEqual([
      reading(D1, { answer: "wouldnt_order", chips: ["dont_show"], list: "not_for_me" }),
    ]);
  });

  it("an old card too_much chili_heat signal (Too spicy) reads as Wouldn't order + Too spicy", () => {
    expect(readAs({ signals: [signal(D2, "too_much", "card", { dimension: "chili_heat" })] })).toEqual([
      reading(D2, { answer: "wouldnt_order", chips: ["too_spicy"] }),
    ]);
  });

  it.each([
    ["too_sweet", "too_sweet"],
    ["has_avoided", "has_avoided"],
    ["other_version", "other_version"],
  ])("an old chip %s (synthetic: no old row carries it) reads as Wouldn't order + the %s chip", (old, chip) => {
    expect(readAs({ feedback: [feedback(D3, "not_for_me", { reasons: [old] })] })).toEqual([
      reading(D3, { answer: "wouldnt_order", chips: [chip] }),
    ]);
  });

  it("old card too_little chili_heat (Too mild) and too_much richness (Too heavy) read as nothing", () => {
    const rows = {
      signals: [
        signal(D4, "too_little", "card", { dimension: "chili_heat" }),
        signal(D5, "too_much", "card", { dimension: "richness" }),
      ],
    };
    expect(readAs(rows)).toEqual([]);
  });

  it("an old card positive signal (Save) not written by a swipe eat reads as a Want to eat entry", () => {
    expect(readAs({ signals: [signal(D5, "positive", "card")] })).toEqual([reading(D5, { list: "want_to_eat" })]);
  });
});

describe("readLegacyAnswers: rules (a) to (f)", () => {
  it("(a) an undone old row reads as nothing", () => {
    const rows = {
      swipeActions: [swipe(D1, "nope", { undone_at: UNDONE }), swipe(D2, "want", { undone_at: UNDONE })],
      feedback: [feedback(D3, "loved", { undone_at: UNDONE })],
      signals: [signal(D4, "negative", "card", { undone_at: UNDONE }), signal(D5, "positive", "card", { undone_at: UNDONE })],
    };
    expect(readAs(rows)).toEqual([]);
  });

  it("(b) a feedback row and the signals in its signal_ids count once, and the reading lists them all", () => {
    const neg = signal(D1, "negative", "feedback");
    const hot = signal(D1, "too_much", "feedback", { dimension: "chili_heat" });
    const fb = feedback(D1, "not_for_me", { reasons: ["too_spicy"], signal_ids: [neg.id, hot.id] });
    const readings = read({ feedback: [fb], signals: [neg, hot] });
    expect(readings).toHaveLength(1);
    expect(readings[0].from).toEqual(
      expect.arrayContaining([
        { table: "feedback", id: fb.id },
        { table: "user_signals", id: neg.id },
        { table: "user_signals", id: hot.id },
      ]),
    );
    expect(readings[0].from).toHaveLength(3);
  });

  it("(b) a swipe row and the signal its batch applied for that dish count once", () => {
    const sw = swipe(D2, "nope");
    const s = signal(D2, "negative", "swipe");
    const readings = read({ swipeActions: [sw], signals: [s] });
    expect(readings).toHaveLength(1);
    expect([...readings[0].from].sort((x, y) => (x.id < y.id ? -1 : 1))).toEqual([
      { table: "user_signals", id: s.id },
      { table: "swipe_actions", id: sw.id },
    ].sort((x, y) => (x.id < y.id ? -1 : 1)));
  });

  it("(c) on one dish, Liked wins over Want to eat (loved + want reads as Liked only)", () => {
    const rows = {
      swipeActions: [swipe(D3, "want")],
      feedback: [feedback(D3, "loved")],
      signals: [signal(D3, "positive", "swipe")],
    };
    expect(readAs(rows)).toEqual([reading(D3, { answer: "crave", list: "liked" })]);
  });

  it("(d) a record on the shared scale for the same version replaces every old reading of that dish", () => {
    const rows = {
      swipeActions: [swipe(D1, "want"), swipe(SPLIT_REF, "nope")],
      feedback: [feedback(D2, "loved")],
      // a new answer on D1, and one on the version the split dish's null version_id resolves to
      current: [{ version_id: D1 }, { version_id: SPLIT_COMMON }],
    };
    expect(readAs(rows)).toEqual([reading(D2, { answer: "crave", list: "liked" })]);
  });

  it("(d) a record on another version of the same concept does not replace the old reading", () => {
    const rows = { swipeActions: [swipe(SPLIT_REF, "nope")], current: [{ version_id: SPLIT_OTHER }] };
    expect(readAs(rows)).toEqual([reading(SPLIT_COMMON, { answer: "wouldnt_order" })]);
  });

  it("(e) removing a reading sets undone_at on every old row it was read from, and deletes or rewrites nothing", () => {
    const s = signal(D4, "positive", "feedback");
    const fb = feedback(D4, "loved", { signal_ids: [s.id] });
    const [r] = read({ feedback: [fb], signals: [s] });
    const updates = legacyRemovalUpdates(r);
    expect([...updates].sort((x, y) => (x.id < y.id ? -1 : 1))).toEqual(
      [
        { table: "feedback", id: fb.id, column: "undone_at" },
        { table: "user_signals", id: s.id, column: "undone_at" },
      ].sort((x, y) => (x.id < y.id ? -1 : 1)),
    );
  });

  it("(f) the table is complete: every old value the checks allowed has a reading, and the three unused chips too", () => {
    // every old swipe action, rating and card signal reads without throwing; unknown values are not invented here
    for (const action of ["nope", "curious", "want", "eat"]) expect(() => read({ swipeActions: [swipe(D1, action)] })).not.toThrow();
    for (const rating of ["loved", "fine", "not_for_me"]) expect(() => read({ feedback: [feedback(D1, rating)] })).not.toThrow();
    for (const kind of ["positive", "neutral", "negative"]) expect(() => read({ signals: [signal(D1, kind, "card")] })).not.toThrow();
  });

  it("the reader changes none of the rows it is given", () => {
    const rows = {
      swipeActions: [swipe(D1, "nope"), swipe(D2, "want")],
      feedback: [feedback(D3, "loved", { reasons: [] }), feedback(D4, "not_for_me", { reasons: ["too_heavy"] })],
      signals: [signal(D5, "negative", "card")],
    };
    const copy = structuredClone(rows);
    read(rows);
    expect(rows).toEqual(copy);
  });
});
