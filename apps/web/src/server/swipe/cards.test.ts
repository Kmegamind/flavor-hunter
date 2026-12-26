/**
 * Issue #73 (AC-03-06): the Swipe deck's card models, built on the server from the batch, the catalog snapshot and
 * the places table.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { withTaste } from "../../../tests/taste/route-fixtures";
import { eligible } from "../../engine/eligibility/eligibility";
import { makeDish, makeRules } from "../../engine/eligibility/test-fixtures";
import type { Dish, UserRules } from "../../engine/types";
import type { EligibleDish } from "../eligibility/service";
import { placeIndex } from "../places/places";
import { swipeDeck, swipeView, type SwipeEligibility } from "./cards";
import type { SwipeCard } from "./swipe";

const TESTLAND = { iso2: "XT", display_name: "Testland", flag_emoji: null, alt_names: [] };
const FLAGGED = { iso2: "JP", display_name: "Japan", flag_emoji: "\u{1F1EF}\u{1F1F5}", alt_names: [] };
const places = placeIndex([TESTLAND, FLAGGED]);

const flavour = (over: Record<string, number>) => ({ ...makeDish().flavour, ...over });

/** What getEligibleDishes hands out for `list` under `rules`: only the dishes `eligible()` passes, with its notes. */
function eligibilityOf(list: readonly Dish[], rules: UserRules = makeRules()): SwipeEligibility {
  const passed = list.flatMap((dish): EligibleDish[] => {
    const result = eligible(dish, rules);
    return result.ok ? [{ dish, notes: result.notes }] : [];
  });
  return { rules, dishById: new Map(passed.map((e) => [e.dish.dishId, e])) };
}

const dishes = eligibilityOf(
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
  ],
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

  it("has no origin until the catalog labels one (option B, null defaults)", () => {
    const [{ card: c }] = swipeDeck([card(1, "D-1")], dishes, places);
    expect(c.originKind).toBeNull();
    expect(c.inspiredBy).toEqual([]);
    expect(c.originStory).toBeNull();
    expect(c.originBlurb).toBeNull();
  });

  it("carries a labelled origin, naming the inspiring places from the places table", () => {
    const origin = { kind: "shared" as const, inspiredBy: ["JP", "QQ", "XT"], story: null, blurb: "Eaten all over." };
    const labelled = eligibilityOf([makeDish({ dishId: "D-9", canonicalName: "Shared soup", countryCode: null, origin })]);
    const [{ card: c }] = swipeDeck([card(1, "D-9")], labelled, places);
    expect(c.originKind).toBe("shared");
    expect(c.inspiredBy).toEqual([
      { name: "Japan", flag: "\u{1F1EF}\u{1F1F5}" },
      { name: "Testland", flag: null },
    ]);
    expect(c.originStory).toBeNull();
    expect(c.originBlurb).toBe("Eaten all over.");
  });

  it("shows an ingredients line (base, then main, then finish) and up to 3 flavour words, strongest first", () => {
    const [{ card: c }] = swipeDeck([card(1, "D-1")], dishes, places);
    expect(c.meta).toEqual({ icon: "basket", text: "Soy sauce, chicken, egg, scallion" });
    expect(c.flavourRows.map((r) => r.label)).toEqual(["Savory", "Salty", "Sweet"]);
    expect(c.flavourRows.map((r) => r.level)).toEqual([5, 4, 3]);
    expect(c.flavourRows.every((r) => r.note === null)).toBe(true);
  });

  it("groups What goes in as base / main / finish for the detail sheet, optional ones marked (AC-03-15)", () => {
    const [{ whatGoesIn }] = swipeDeck([card(1, "D-1")], dishes, places);
    expect(whatGoesIn).toEqual({
      base: [{ name: "Soy sauce", optional: false }],
      main: [
        { name: "Chicken", optional: false },
        { name: "Egg", optional: false },
      ],
      finish: [{ name: "Scallion", optional: true }],
    });
    const [cake] = swipeDeck([card(1, "D-2")], dishes, places);
    expect(cake.whatGoesIn).toEqual({ base: [], main: [{ name: "Rice", optional: false }], finish: [] });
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

describe("swipeDeck: dish-form icon (#285, AC-02-38, DESIGN 4.6)", () => {
  it("carries each dish's eat_format for the tile, and null for a dish without the taste fields", () => {
    const withFormat = eligibilityOf([
      withTaste(makeDish({ dishId: "F-1", canonicalName: "Test skewer" }), { eatFormat: "skewer_handheld" }),
      makeDish({ dishId: "F-2", canonicalName: "Test untasted" }),
    ]);
    const deck = swipeDeck([card(1, "F-1"), card(2, "F-2")], withFormat, places);
    expect(deck.map((c) => c.card.eatFormat)).toEqual(["skewer_handheld", null]);
  });
});

describe("swipeDeck: diet tags and safety notes (AC-07-14, AC-07-15)", () => {
  const porkOnRequest = makeDish({
    dishId: "ASK-1",
    canonicalName: "Pork-topped noodles",
    dietary: { pork_free: "omit_on_request" },
    hiddenIngredientRisks: "Broth may be made with pork bones",
  });
  const porkInside = makeDish({ dishId: "PORK-1", canonicalName: "Pork stew", dietary: { pork_free: "not_compatible" } });

  it("carries the user's dietary rules, the omit-on-request note and the risk text from the eligibility result", () => {
    const rules = makeRules(["pork_free", "dairy_free"]);
    const [c] = swipeDeck([card(1, "ASK-1")], eligibilityOf([porkOnRequest], rules), places);
    expect(c.diet).toEqual({
      rules: ["pork_free", "dairy_free"],
      notes: [{ rule: "pork_free", text: "Ask for it without the pork." }],
      hiddenIngredientRisks: "Broth may be made with pork bones",
    });
  });

  it("leaves out a batch dish the eligibility result no longer hands out (it now breaks a rule)", () => {
    const rules = makeRules(["pork_free"]);
    const deck = swipeDeck([card(1, "PORK-1"), card(2, "ASK-1")], eligibilityOf([porkInside, porkOnRequest], rules), places);
    expect(deck.map((c) => c.dishId)).toEqual(["ASK-1"]);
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
        firstVisit: true,
      },
      dishes,
      places,
    );
    expect(view).toMatchObject({ kind: "batch", batchId: "b", total: 2, swiped: 1, canUndo: true, firstVisit: true });
    expect(view.kind === "batch" && view.cards.map((c) => c.card.name)).toEqual(["Test rice", "Test cake"]);
  });

  it("passes the end states through", () => {
    expect(swipeView({ kind: "out_of_cards" }, dishes, places)).toEqual({ kind: "out_of_cards" });
    expect(swipeView({ kind: "rules_empty" }, dishes, places)).toEqual({ kind: "rules_empty" });
    expect(
      swipeView(
        {
          kind: "applied",
          batchId: "b",
          refresh: {
            snapshotId: "s",
            steady: true,
            lines: ["Your taste is steady. Your picks are still a good fit."],
            band: null,
            changedDims: [],
          },
        },
        dishes,
        places,
      ),
    ).toEqual({
      kind: "applied",
      refresh: { steady: true, lines: ["Your taste is steady. Your picks are still a good fit."], band: null },
    });
  });
});
