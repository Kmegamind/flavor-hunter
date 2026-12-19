/**
 * Issue #73 (AC-03-06): the Swipe deck's card models, built on the server from the batch, the catalog snapshot and
 * the places table.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { makeDish } from "../../engine/eligibility/test-fixtures";
import { placeIndex } from "../places/places";
import { swipeDeck, swipeView } from "./cards";
import type { SwipeCard } from "./swipe";

const TESTLAND = { iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] };
const FLAGGED = { iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] };
const places = placeIndex([TESTLAND, FLAGGED]);

const flavour = (over: Record<string, number>) => ({ ...makeDish().flavour, ...over });

const dishes = new Map(
  [
    makeDish({
      dishId: "D-1",
      canonicalName: "Test rice",
      countryCode: "XT",
      flavour: flavour({ umami: 0.9, salty: 0.7, sweet: 0.55 }),
      flavourGrammar: {
        base: [{ ingredient: "soy sauce", prominence: 1, drives: [] }],
        body: [
          { ingredient: "chicken", prominence: 1, drives: [] },
          { ingredient: "egg", prominence: 1, drives: [] },
        ],
        accent: [{ ingredient: "scallion", prominence: 0.3, drives: [], optional: true }],
      },
    }),
    makeDish({ dishId: "D-2", canonicalName: "Test cake", mealRole: "dessert", countryCode: "JP" }),
    makeDish({ dishId: "D-3", canonicalName: "Placeless stew", countryCode: null }),
  ].map((d) => [d.dishId, d]),
);

const card = (position: number, dishId: string, action: SwipeCard["action"] = null): SwipeCard => ({
  position,
  dishId,
  mealRole: "main",
  action,
});

describe("swipeDeck", () => {
  it("keeps batch order and builds each card from the catalog and the places table", () => {
    const deck = swipeDeck([card(1, "D-1"), card(2, "D-2")], dishes, places);
    expect(deck.map((c) => c.position)).toEqual([1, 2]);
    const first = deck[0].card;
    expect(first.name).toBe("Test rice");
    expect(first.place).toEqual({ name: "Testland", flag: null });
    expect(deck[1].card.place).toEqual({ name: "Japan", flag: "\u{1F1EF}\u{1F1F5}" });
    expect(first.description).toBe("A main dish from Testland.");
    expect(deck[1].card.description).toBe("A dessert from Japan.");
  });

  it("shows an ingredients line (base, then main, then finish) and up to 3 flavour words, strongest first", () => {
    const [{ card: c }] = swipeDeck([card(1, "D-1")], dishes, places);
    expect(c.meta).toEqual({ icon: "basket", text: "Soy sauce, chicken, egg, scallion" });
    expect(c.flavourRows.map((r) => r.label)).toEqual(["Savory", "Salty", "Sweet"]);
    expect(c.flavourRows.map((r) => r.level)).toEqual([5, 4, 3]);
    expect(c.flavourRows.every((r) => r.note === null)).toBe(true);
  });

  it("has no context tag, no reason and no native name until enrichment exists (AC-03-22)", () => {
    const [{ card: c }] = swipeDeck([card(1, "D-1")], dishes, places);
    expect(c.tag).toBeNull();
    expect(c.reason).toBe("");
    expect(c.nativeName).toBeNull();
  });

  it("falls back to the cuisine region (no flag) for a dish with no country, and leaves out a dish no longer in the catalog", () => {
    const deck = swipeDeck([card(1, "D-3"), card(2, "GONE")], dishes, places);
    expect(deck).toHaveLength(1);
    expect(deck[0].card.description).toBe("A main dish.");
    expect(deck[0].card.place).toEqual({ name: "Test", flag: null });
  });

  it("carries each card's live action, so the client knows which cards are left", () => {
    const deck = swipeDeck([card(1, "D-1", "nope"), card(2, "D-2")], dishes, places);
    expect(deck.map((c) => c.action)).toEqual(["nope", null]);
  });
});

describe("swipeView", () => {
  it("turns a batch state into the screen's view with card models", () => {
    const view = swipeView(
      {
        kind: "batch",
        batchId: "b",
        cards: [card(1, "D-1", "want"), card(2, "D-2")],
        total: 2,
        swiped: 1,
        canUndo: true,
      },
      dishes,
      places,
    );
    expect(view).toMatchObject({ kind: "batch", batchId: "b", total: 2, swiped: 1, canUndo: true });
    expect(view.kind === "batch" && view.cards.map((c) => c.card.name)).toEqual(["Test rice", "Test cake"]);
  });

  it("passes the end states through", () => {
    expect(swipeView({ kind: "out_of_cards" }, dishes, places)).toEqual({ kind: "out_of_cards" });
    expect(
      swipeView(
        { kind: "applied", batchId: "b", refresh: { snapshotId: "s", steady: true, changedDims: [] } },
        dishes,
        places,
      ),
    ).toEqual({ kind: "applied", steady: true });
  });
});
