/**
 * Issue #253: the My dishes lists (docs/features/05-my-taste.md AC-05-17, AC-05-18, AC-05-30; 04 data dependencies;
 * 11 AC-11-48; DESIGN 6.9 "List").
 *
 * My Taste, the ledger and eligibility end with one reader of old and new answers (AC-11-48, coordinator must-fix on
 * #253): the lists are read from the same rows the taste model replays (`TasteRows`, src/server/taste/taste-input.ts),
 * shared-scale rows directly and old rows through the legacy reader. Liked holds Crave and Would order answers from
 * every surface (Crave marked with the star and listed first), Want to eat holds saves, and Not for me holds only
 * Don't show again. Moving a dish between lists replaces its answer, so a dish is on at most one list.
 *
 * Interface these tests pin (src/server/ledger/my-dishes.ts):
 *
 *   myDishes(rows: TasteRows, snapshot: CatalogSnapshot): Record<LedgerList, MyDishEntry[]>
 *     LedgerList keys stay "loved" (shown as Liked), "want_to_try" (shown as Want to eat) and "not_for_me"
 *     (housekeeping default: internal keys unchanged, the copy changes; see .agent-handoff/253/tests.md).
 *     MyDishEntry = { dishId: string (the catalog row the answer is about), at: ISO string (when it went on the list),
 *                     source: where it came from (AC-05-18), crave: boolean (the star; only ever true on Liked) }
 *     Each list newest first; Liked: Crave entries first, then the rest, each part newest first.
 *
 * Synthetic dishes and rows only (tests/taste/route-fixtures.ts); no real catalog row or user answer.
 */
import { describe, expect, it, vi } from "vitest";

// `server-only` throws when imported outside a React Server environment; Vitest is plain Node.
vi.mock("server-only", () => ({}));

import {
  NO_ROWS,
  feedbackRow,
  mains,
  rowId,
  signalRow,
  snapshotFromRows,
  swipeRow,
  type DishListRow,
  type TasteRows,
} from "../../../tests/taste/route-fixtures";
import { tasteEvents } from "../taste/taste-input";
import { myDishes } from "./my-dishes";

const DISHES = mains("FHT-MD-", 14);
const SNAPSHOT = snapshotFromRows(DISHES);
const D = DISHES.map((r) => r.dish_id);

const T = (day: number) => `2026-11-${String(day).padStart(2, "0")}T12:00:00.000Z`;

function listRow(dish_id: string, list: DishListRow["list"], at: string, extra: Partial<DishListRow> = {}): DishListRow {
  return {
    id: rowId("dl"),
    list,
    dish_id,
    version_id: dish_id,
    crave: false,
    source: "my_taste",
    created_at: at,
    removed_at: null,
    ...extra,
  };
}

/** A "How was it?" answer as issue 252 writes it: the feedback row and, for Crave / Would order / Don't show again, its list row. */
function howWasIt(dish: string, answer: "crave" | "would_order" | "wouldnt_order", at: string, reasons: string[] = []) {
  const fb = feedbackRow(dish, { version_id: dish, answer, reasons, answered_at: at });
  const lists: DishListRow[] = [];
  if (answer !== "wouldnt_order") lists.push(listRow(dish, "liked", at, { crave: answer === "crave", source: "feedback" }));
  else if (reasons.includes("dont_show")) lists.push(listRow(dish, "not_for_me", at, { source: "feedback" }));
  return { feedback: [fb], lists };
}

const rows = (r: Partial<TasteRows>): TasteRows => ({ ...NO_ROWS, ...r });
const ids = (entries: readonly { dishId: string }[]) => entries.map((e) => e.dishId);
const all = (l: ReturnType<typeof myDishes>) => [...l.loved, ...l.want_to_try, ...l.not_for_me];

describe("Liked (AC-05-17, AC-04-16, AC-03-36)", () => {
  it("holds Crave and Would order answers from Swipe and from How was it?, Crave first with the star, each part newest first", () => {
    const fbCrave = howWasIt(D[2]!, "crave", T(3));
    const fbWould = howWasIt(D[3]!, "would_order", T(5));
    const lists = myDishes(
      rows({
        swipeActions: [swipeRow(D[0]!, "crave", T(1)), swipeRow(D[1]!, "would_order", T(4))],
        feedback: [...fbCrave.feedback, ...fbWould.feedback],
        lists: [...fbCrave.lists, ...fbWould.lists],
      }),
      SNAPSHOT,
    );
    expect(ids(lists.loved)).toEqual([D[2], D[0], D[3], D[1]]);
    expect(lists.loved.map((e) => e.crave)).toEqual([true, true, false, false]);
  });

  it("an old Loved it answer is on Liked with the star, read at read time with no list row (04 data dependencies, AC-11-48)", () => {
    const s = signalRow(D[4]!, "positive", "feedback", { created_at: T(2) });
    const lists = myDishes(
      rows({ feedback: [feedbackRow(D[4]!, { rating: "loved", signal_ids: [s.id], answered_at: T(2) })], signals: [s] }),
      SNAPSHOT,
    );
    expect(lists.loved).toEqual([expect.objectContaining({ dishId: D[4], crave: true })]);
  });

  it("one How was it? answer is one Liked entry, however many rows store it (AC-12-08)", () => {
    const a = howWasIt(D[5]!, "would_order", T(6));
    const sig = signalRow(D[5]!, "would_order", "feedback", { version_id: D[5]!, created_at: T(6) });
    const fb = { ...a.feedback[0]!, signal_ids: [sig.id] };
    const lists = myDishes(rows({ feedback: [fb], signals: [sig], lists: a.lists }), SNAPSHOT);
    expect(ids(lists.loved)).toEqual([D[5]]);
  });

  it("the star is never set on Want to eat or Not for me entries", () => {
    const nfm = howWasIt(D[6]!, "wouldnt_order", T(2), ["dont_show"]);
    const lists = myDishes(
      rows({ swipeActions: [swipeRow(D[7]!, "want", T(1), { version_id: D[7]! })], feedback: nfm.feedback, lists: nfm.lists }),
      SNAPSHOT,
    );
    for (const e of [...lists.want_to_try, ...lists.not_for_me]) expect(e.crave).toBe(false);
  });
});

describe("Want to eat (AC-05-17, AC-05-20, AC-11-48; #253 re-enables the Swipe Want to try rows)", () => {
  it("holds new and old Swipe Want to try answers and saved list rows, newest first", () => {
    const lists = myDishes(
      rows({
        swipeActions: [
          swipeRow(D[0]!, "want", T(1), { version_id: D[0]! }), // since #266: carries a version_id
          swipeRow(D[1]!, "want", T(2)), // before the shared scale: version_id null
        ],
        signals: [signalRow(D[1]!, "positive", "swipe", { created_at: T(2) })],
        lists: [listRow(D[2]!, "want_to_eat", T(3), { source: "card" })],
      }),
      SNAPSHOT,
    );
    expect(ids(lists.want_to_try)).toEqual([D[2], D[1], D[0]]);
    expect(lists.loved).toEqual([]);
  });

  it("a Swipe Want to try adds nothing to Liked (no taste weight, AC-03-36)", () => {
    const lists = myDishes(rows({ swipeActions: [swipeRow(D[3]!, "want", T(1), { version_id: D[3]! })] }), SNAPSHOT);
    expect(lists.loved).toEqual([]);
    expect(ids(lists.want_to_try)).toEqual([D[3]]);
  });
});

describe("Not for me holds only Don't show again (AC-05-30, AC-04-08, AC-11-48)", () => {
  it("an old Swipe Nope, a new Swipe Wouldn't order + Don't show again and a How was it? Don't show again are on it", () => {
    const fb = howWasIt(D[2]!, "wouldnt_order", T(3), ["dont_show"]);
    const lists = myDishes(
      rows({
        swipeActions: [swipeRow(D[0]!, "nope", T(1)), swipeRow(D[1]!, "wouldnt_order", T(2), { reasons: ["dont_show"] })],
        signals: [signalRow(D[0]!, "negative", "swipe", { created_at: T(1) })],
        feedback: fb.feedback,
        lists: fb.lists,
      }),
      SNAPSHOT,
    );
    expect(ids(lists.not_for_me)).toEqual([D[2], D[1], D[0]]);
  });

  it("a plain Wouldn't order (Swipe, How was it?, or an old Not for me feedback) is on no list", () => {
    const fb = howWasIt(D[4]!, "wouldnt_order", T(2), ["too_spicy"]);
    const old = signalRow(D[5]!, "negative", "feedback", { created_at: T(3) });
    const lists = myDishes(
      rows({
        swipeActions: [swipeRow(D[3]!, "wouldnt_order", T(1))],
        feedback: [...fb.feedback, feedbackRow(D[5]!, { rating: "not_for_me", signal_ids: [old.id], answered_at: T(3) })],
        signals: [old],
        lists: fb.lists,
      }),
      SNAPSHOT,
    );
    expect(all(lists)).toEqual([]);
  });

  it("an undone Nope and a removed Not for me row are on no list (AC-05-21, PRD rule 4)", () => {
    const fb = howWasIt(D[7]!, "wouldnt_order", T(2), ["dont_show"]);
    const lists = myDishes(
      rows({
        swipeActions: [swipeRow(D[6]!, "nope", T(1))],
        signals: [signalRow(D[6]!, "negative", "swipe", { created_at: T(1), undone_at: T(4) })],
        feedback: fb.feedback,
        lists: fb.lists.map((l) => ({ ...l, removed_at: T(5) })),
      }),
      SNAPSHOT,
    );
    expect(lists.not_for_me).toEqual([]);
  });
});

describe("moves replace answers; a dish is on one list at most (AC-05-30, AC-12-08, AC-04-16)", () => {
  it("a Want to eat dish answered Crave later is on Liked only", () => {
    const fb = howWasIt(D[8]!, "crave", T(5));
    const lists = myDishes(
      rows({ swipeActions: [swipeRow(D[8]!, "want", T(1), { version_id: D[8]! })], feedback: fb.feedback, lists: fb.lists }),
      SNAPSHOT,
    );
    expect(ids(lists.loved)).toEqual([D[8]]);
    expect(lists.want_to_try).toEqual([]);
  });

  it("the star toggle on Liked (a my_taste list row replacing the old one) gives one entry with the new answer", () => {
    const fb = howWasIt(D[9]!, "would_order", T(2));
    const old = { ...fb.lists[0]!, removed_at: T(6) };
    const lists = myDishes(
      rows({ feedback: fb.feedback, lists: [old, listRow(D[9]!, "liked", T(6), { crave: true })] }),
      SNAPSHOT,
    );
    expect(lists.loved).toEqual([expect.objectContaining({ dishId: D[9], crave: true })]);
  });

  it("a Crave dish toggled back to Would order loses the star", () => {
    const lists = myDishes(
      rows({
        swipeActions: [swipeRow(D[10]!, "crave", T(1))],
        lists: [listRow(D[10]!, "liked", T(7), { crave: false })],
      }),
      SNAPSHOT,
    );
    expect(lists.loved).toEqual([expect.objectContaining({ dishId: D[10], crave: false })]);
  });

  it("an old Loved it dish moved onto Not for me is on Not for me only (rule d: the new record replaces the old reading)", () => {
    const lists = myDishes(
      rows({
        feedback: [feedbackRow(D[11]!, { rating: "loved", answered_at: T(1) })],
        lists: [listRow(D[11]!, "not_for_me", T(8))],
      }),
      SNAPSHOT,
    );
    expect(ids(lists.not_for_me)).toEqual([D[11]]);
    expect(lists.loved).toEqual([]);
  });

  it("No impression puts a dish on no list (there is no No impression list)", () => {
    const lists = myDishes(rows({ swipeActions: [swipeRow(D[12]!, "no_impression", T(1))] }), SNAPSHOT);
    expect(all(lists)).toEqual([]);
  });

  it("over a mixed history every dish is on at most one list, and every entry has a dish id and a date", () => {
    const fb = howWasIt(D[2]!, "crave", T(9));
    const lists = myDishes(
      rows({
        swipeActions: [
          swipeRow(D[0]!, "nope", T(1)),
          swipeRow(D[1]!, "want", T(2), { version_id: D[1]! }),
          swipeRow(D[2]!, "want", T(3), { version_id: D[2]! }),
          swipeRow(D[3]!, "would_order", T(4)),
        ],
        signals: [signalRow(D[0]!, "negative", "swipe", { created_at: T(1) })],
        feedback: fb.feedback,
        lists: [...fb.lists, listRow(D[3]!, "not_for_me", T(10))],
      }),
      SNAPSHOT,
    );
    const seen = ids(all(lists));
    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual([D[0], D[1], D[2], D[3]].sort());
    // Data-source rule (CLAUDE.md spec rule 4): the fields the list screen reads are never null.
    for (const e of all(lists)) {
      expect(e.dishId).toBeTruthy();
      expect(Number.isNaN(Date.parse(e.at))).toBe(false);
      expect(e.source).toBeTruthy();
    }
  });
});

/**
 * AC-05-17 (revised 2026-12-26, coordinator default, commit f714d71): the onboarding favourites (AC-01) are listed in
 * Liked, display only. Interface pinned here: `MyDishEntry.favourite: boolean`, true only for a Liked entry that comes
 * from an onboarding favourite (no answer on that dish since); `crave` is false on it (no star); `at` is the
 * favourite's onboarding date, and it sorts by that date among the non-Crave rows. Favourites stay non-answers in the
 * replay and scoring (AC-12): tasteEvents is unchanged by this list.
 */
describe("onboarding favourites on Liked, display only (AC-05-17 revised 2026-12-26)", () => {
  const fav = (dish_id: string, created_at: string) => ({ dish_id, created_at });
  // Read through a cast so the suite type-checks before the field exists (the build must stay green for e2e).
  const isFav = (e: object) => Boolean((e as { favourite?: boolean }).favourite);

  it("lists each onboarding favourite on Liked with favourite: true, no star, dated by its onboarding date", () => {
    const lists = myDishes(rows({ favourites: [fav(D[10]!, T(1)), fav(D[11]!, T(1))] }), SNAPSHOT);
    expect([...ids(lists.loved)].sort()).toEqual([D[10], D[11]].sort());
    for (const e of lists.loved) expect(e).toMatchObject({ favourite: true, crave: false, at: T(1) });
    expect(lists.want_to_try).toEqual([]);
    expect(lists.not_for_me).toEqual([]);
  });

  it("sorts favourites by their onboarding date with the other non-Crave rows, after every Crave row", () => {
    const lists = myDishes(
      rows({
        favourites: [fav(D[10]!, T(3))],
        swipeActions: [swipeRow(D[0]!, "would_order", T(2)), swipeRow(D[1]!, "would_order", T(4)), swipeRow(D[2]!, "crave", T(1))],
      }),
      SNAPSHOT,
    );
    expect(ids(lists.loved)).toEqual([D[2], D[1], D[10], D[0]]);
    expect(lists.loved.map((e) => e.crave)).toEqual([true, false, false, false]);
    expect(lists.loved.map(isFav)).toEqual([false, false, true, false]);
  });

  it("answered rows are never marked favourite", () => {
    const fb = howWasIt(D[3]!, "would_order", T(5));
    const lists = myDishes(
      rows({ swipeActions: [swipeRow(D[0]!, "crave", T(1))], feedback: fb.feedback, lists: fb.lists }),
      SNAPSHOT,
    );
    for (const e of all(lists)) expect(isFav(e)).toBe(false);
  });

  it("a later Crave answer on a favourite dish gives one Liked entry, the answer (star), not the favourite (AC-12-08)", () => {
    const lists = myDishes(rows({ favourites: [fav(D[10]!, T(1))], swipeActions: [swipeRow(D[10]!, "crave", T(5))] }), SNAPSHOT);
    expect(lists.loved).toEqual([expect.objectContaining({ dishId: D[10], crave: true, at: T(5) })]);
    expect(isFav(lists.loved[0]!)).toBe(false);
  });

  it("a later Wouldn't order + Don't show again on a favourite dish puts it on Not for me only", () => {
    const fb = howWasIt(D[11]!, "wouldnt_order", T(6), ["dont_show"]);
    const lists = myDishes(rows({ favourites: [fav(D[11]!, T(1))], feedback: fb.feedback, lists: fb.lists }), SNAPSHOT);
    expect(ids(lists.loved)).toEqual([]);
    expect(ids(lists.not_for_me)).toEqual([D[11]]);
  });

  it("listing favourites adds no answer to the replay: tasteEvents yields only a favourite event for them (AC-12-04, AC-12-08)", () => {
    const events = tasteEvents(rows({ favourites: [fav(D[10]!, T(1))] }), SNAPSHOT);
    expect(events.map((e) => e.event.kind)).toEqual(["favourite"]);
  });

  it("data-source rule (CLAUDE.md spec rule 4): a favourite entry has a dish id, a date and a source", () => {
    const [e] = myDishes(rows({ favourites: [fav(D[12]!, T(2))] }), SNAPSHOT).loved;
    expect(e!.dishId).toBe(D[12]);
    expect(Number.isNaN(Date.parse(e!.at))).toBe(false);
    expect(e!.source).toBeTruthy();
  });
});

/**
 * Round 3, correctness review blocking 1 (AC-12-08, AC-04-09, PRD rule 4): only a list row the user removed with
 * Remove withdraws earlier answers and saves. A row removed by the "How was it?" Undo (syncList from undoFeedback)
 * withdraws only the undone answer itself: the user gets back exactly the state before that answer.
 */
describe("the How was it? Undo withdraws only its own answer (round 3, correctness blocking 1)", () => {
  /** A "How was it?" Would order at `at`, undone at `undoneAt`: the feedback row undone and its Liked row removed. */
  function undoneWouldOrder(dish: string, at: string, undoneAt: string) {
    return {
      feedback: [feedbackRow(dish, { version_id: dish, answer: "would_order", answered_at: at, undone_at: undoneAt })],
      lists: [listRow(dish, "liked", at, { source: "feedback", removed_at: undoneAt })],
    };
  }

  it("a Swipe Want to try, then How was it? Would order, then Undo: the dish is back on Want to eat (AC-04-09)", () => {
    const base = rows({ swipeActions: [swipeRow(D[0]!, "want", T(1), { version_id: D[0]! })] });
    expect(ids(myDishes(base, SNAPSHOT).want_to_try)).toEqual([D[0]]);
    const after = myDishes(rows({ ...base, ...undoneWouldOrder(D[0]!, T(2), T(3)) }), SNAPSHOT);
    expect(ids(after.want_to_try)).toEqual([D[0]]);
    expect(after.loved).toEqual([]);
  });

  it("a Swipe Crave, then How was it? Would order, then Undo: the Crave is still replayed and still on Liked (AC-12-08)", () => {
    const base = rows({ swipeActions: [swipeRow(D[1]!, "crave", T(1))] });
    const kinds = (r: TasteRows) =>
      tasteEvents(r, SNAPSHOT)
        .filter((e) => e.event.kind === "answer")
        .map((e) => (e.event as { answer?: string }).answer);
    expect(kinds(base)).toEqual(["crave"]);
    const undone = rows({ ...base, ...undoneWouldOrder(D[1]!, T(2), T(3)) });
    expect(kinds(undone)).toEqual(["crave"]);
    expect(myDishes(undone, SNAPSHOT).loved).toEqual([expect.objectContaining({ dishId: D[1], crave: true })]);
  });
});

/**
 * Round 4, correctness review 2 (AC-12-08, PRD rule 4): an older Swipe Crave, then two "How was it?" answers on the
 * same dish (Would order, then Crave, which moves the row), then both undone. Undoing them must give the profile of a
 * user who never gave them: the Swipe Crave is still replayed and the dish is on Liked with the star.
 * The rows are the ones syncList writes: today the row it re-inserts on the first Undo is dated at the Undo time (T4);
 * dated at the deciding answer's answered_at (T2) is the other form. Both must keep the Crave, because rows already
 * stored in the first form stay in the database.
 */
describe("two How was it? answers on a dish, both undone, keep an older Swipe Crave (round 4, correctness 2)", () => {
  const fb = (answer: "would_order" | "crave", at: string, undoneAt: string) =>
    feedbackRow(D[13]!, { version_id: D[13]!, answer, answered_at: at, undone_at: undoneAt });
  const answersOf = (r: TasteRows) =>
    tasteEvents(r, SNAPSHOT)
      .filter((e) => e.event.kind === "answer" || e.event.kind === "list_move")
      .map((e) => (e.event as { answer?: string; to?: string }).answer ?? (e.event as { to?: string }).to);

  it.each([
    ["re-inserted row dated at the Undo time (as syncList writes it today)", T(4)],
    ["re-inserted row dated at the deciding answer's answered_at", T(2)],
  ])("%s", (_name, reinsertedAt) => {
    const r = rows({
      swipeActions: [swipeRow(D[13]!, "crave", T(1))],
      feedback: [fb("would_order", T(2), T(5)), fb("crave", T(3), T(4))],
      lists: [
        listRow(D[13]!, "liked", T(2), { source: "feedback", removed_at: T(3) }),
        listRow(D[13]!, "liked", T(3), { source: "feedback", crave: true, removed_at: T(4) }),
        listRow(D[13]!, "liked", reinsertedAt, { source: "feedback", removed_at: T(5) }),
      ],
    });
    expect(answersOf(r)).toEqual(["crave"]);
    expect(myDishes(r, SNAPSHOT).loved).toEqual([expect.objectContaining({ dishId: D[13], crave: true })]);
  });
});

/**
 * Round 5, correctness review 3 (AC-04-09, AC-12-08, PRD rule 4). Dish D[12]: a Swipe Crave (T1), "How was it?"
 * Would order A1 (T2, Liked row T2), Crave A2 (T3: the move removes row T2 at T3 and inserts a Crave row T3), then
 * Undo of A2 (T4: row T3 removed; syncList puts a Liked row back, dated T2 now and at the Undo time T4 in rows
 * stored before the fix). The result must be the state before A2: the Swipe Crave and A1 replayed, the dish on Liked
 * as Would order. A user Remove on the put-back row (A1 still live) withdraws everything up to it.
 */
describe("Undo of the second of two answers, and Remove on the put-back row (round 5, correctness 3)", () => {
  const fb = (answer: "would_order" | "crave", at: string, undoneAt: string | null) =>
    feedbackRow(D[12]!, { version_id: D[12]!, answer, answered_at: at, undone_at: undoneAt });
  const answersOf = (r: TasteRows) =>
    tasteEvents(r, SNAPSHOT)
      .filter((e) => e.event.kind === "answer" || e.event.kind === "list_move")
      .map((e) => (e.event as { answer?: string; to?: string }).answer ?? (e.event as { to?: string }).to);
  const history = (putBackAt: string, putBackRemovedAt: string | null): TasteRows =>
    rows({
      swipeActions: [swipeRow(D[12]!, "crave", T(1))],
      feedback: [fb("would_order", T(2), null), fb("crave", T(3), T(4))],
      lists: [
        listRow(D[12]!, "liked", T(2), { source: "feedback", removed_at: T(3) }),
        listRow(D[12]!, "liked", T(3), { source: "feedback", crave: true, removed_at: T(4) }),
        listRow(D[12]!, "liked", putBackAt, { source: "feedback", removed_at: putBackRemovedAt }),
      ],
    });

  it("reference (R4-base): before A2 the replay is Crave then Would order, and the dish is on Liked as Would order", () => {
    const base = rows({
      swipeActions: [swipeRow(D[12]!, "crave", T(1))],
      feedback: [fb("would_order", T(2), null)],
      lists: [listRow(D[12]!, "liked", T(2), { source: "feedback" })],
    });
    expect(answersOf(base)).toEqual(["crave", "would_order"]);
    expect(myDishes(base, SNAPSHOT).loved).toEqual([expect.objectContaining({ dishId: D[12], crave: false })]);
  });

  it.each([
    ["put-back row dated at A1's answered_at (T2)", T(2)],
    ["put-back row dated at the Undo time (T4, rows stored before the fix)", T(4)],
  ])("R4-mid, %s: the state before A2 comes back", (_name, putBackAt) => {
    const r = history(putBackAt, null);
    expect(answersOf(r)).toEqual(["crave", "would_order"]);
    expect(myDishes(r, SNAPSHOT).loved).toEqual([expect.objectContaining({ dishId: D[12], crave: false })]);
  });

  it.each([
    ["R4-remove: put-back row dated T2", T(2)],
    ["R4-remove-legacy: put-back row dated at the Undo time T4", T(4)],
  ])("%s, removed by the user at T5 with A1 live: everything up to it is withdrawn", (_name, putBackAt) => {
    const r = history(putBackAt, T(5));
    expect(answersOf(r)).toEqual([]);
    expect(all(myDishes(r, SNAPSHOT))).toEqual([]);
  });

  /**
   * Known issue (review-correctness-3 minor 2; to be listed in docs/known-issues.md): the user Removes an answered dish,
   * then undoes that same answer from its toast (a second tab, or a toast still open). The Remove row then reads as
   * an Undo row, so older saves come back: the dish is on Want to eat again. Defensible as "Undo restores the state
   * before the answer". This test documents today's behaviour; change it only with an owner decision.
   */
  it("R4-edge (known issue, documented behaviour): Remove, then Undo of that same answer brings an older save back", () => {
    const save = [swipeRow(D[12]!, "want", T(1), { version_id: D[12]! })];
    const removedRow = listRow(D[12]!, "liked", T(2), { source: "feedback", removed_at: T(3) });
    const afterRemove = rows({ swipeActions: save, feedback: [fb("would_order", T(2), null)], lists: [removedRow] });
    expect(all(myDishes(afterRemove, SNAPSHOT))).toEqual([]);
    const afterUndo = rows({ swipeActions: save, feedback: [fb("would_order", T(2), T(4))], lists: [removedRow] });
    expect(ids(myDishes(afterUndo, SNAPSHOT).want_to_try)).toEqual([D[12]]);
  });
});
