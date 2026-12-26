import "server-only";

import type { FlavourRowModel } from "../../features/dish-card/dish-card";
import { cardOrigin, type PlaceRef } from "../../features/dish-card/origin-model";
import { versionLine } from "../../features/dish-card/version";
import type { SwipeDeckCard, SwipeView, WhatGoesIn, WhatGoesInItem } from "../../features/swipe/stack/types";
import { TAG_DIMENSIONS, type TagDimension } from "../../engine/templates/identity-tags";
import type { Dish, FlavourGrammar, GrammarIngredient, MealRole } from "../../engine/types";
import type { EligibleDishes } from "../eligibility/service";
import { FLAVOUR_WORDS, flavourWords } from "../favourites/flavour-words";
import { placeName, type PlaceIndex } from "../places/places";
import { placeHitOf } from "../search/places";
import type { SwipeAnswerKind, SwipeCard, SwipeState } from "./swipe";

/**
 * A stored answer as the current card UI shows it. The UI still has the old buttons until issue 248; a shared-scale answer
 * shows as the button that maps onto it (owner answer 4, issue 266; the inverse of storedKindOf in ./swipe.ts).
 */
const BUTTON_OF_ANSWER: Readonly<Record<SwipeAnswerKind, SwipeDeckCard["action"]>> = {
  nope: "nope",
  curious: "curious",
  want: "want",
  eat: "eat",
  wouldnt_order: "nope",
  no_impression: "curious",
  would_order: "want",
  crave: "eat",
};

/**
 * The Swipe deck's card models (issue #73; docs/features/03-swipe.md AC-03-06; DESIGN 5.8): for each batch card, in
 * batch order, the shared dish card's model. Batch dishes come only from getEligibleDishes (src/server/swipe/swipe.ts);
 * this file only dresses them. Place name and flag come from the places table (AC-06-12); a dish with no country shows
 * its cuisine region with the PlaceMark fallback.
 *
 * Diet tags and safety notes (AC-07-14, AC-07-15): each card carries the user's dietary rules, the dish's notes from
 * `eligible()` and its hidden-ingredient risks, all read from the eligibility result (`getEligibleDishes(userId,
 * "swipe")`), never decided here. A batch dish that result no longer hands out (it now breaks a rule) is left out.
 *
 * A card starts with catalog text only (AC-03-22): no native name and a plain one-line description from the dish's
 * course and place. AI enrichment (issue #98, src/server/ai/enrich/) then fills in the native name and a better
 * description in place on the client. Swipe cards have no context tag and no "Why this".
 */

/** Course words for the plain description ("A main dish from ..."). */
const COURSE_WORDS: Readonly<Record<MealRole, string>> = {
  main: "main dish",
  snack: "snack",
  dessert: "dessert",
  side: "side dish",
  "small plate": "small plate",
  seasonal: "seasonal dish",
};

/** The most ingredients the one-line ingredients list names. */
export const MAX_INGREDIENTS = 6;

const WORD_DIMENSION = new Map<string, TagDimension>(TAG_DIMENSIONS.map((d) => [FLAVOUR_WORDS[d], d]));

/** Base, then main, then finish ingredients, as one line ("Soy sauce, chicken, egg"). Null when none are known. */
function ingredientsLine(grammar: FlavourGrammar): string | null {
  const names = [...grammar.base, ...grammar.body, ...grammar.accent].map((i) => i.ingredient.trim()).filter(Boolean);
  const unique = [...new Set(names)].slice(0, MAX_INGREDIENTS);
  if (unique.length === 0) return null;
  const line = unique.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One "What goes in" group: named ingredients in catalog order, each named once. */
function group(items: readonly GrammarIngredient[]): WhatGoesInItem[] {
  const seen = new Set<string>();
  return items.flatMap((i) => {
    const name = i.ingredient.trim();
    if (!name || seen.has(name.toLowerCase())) return [];
    seen.add(name.toLowerCase());
    return [{ name: capitalised(name), optional: i.optional === true }];
  });
}

/** "What goes in" for the detail sheet (AC-03-15): base, main (the grammar's body) and finish (its accent). */
function whatGoesIn(grammar: FlavourGrammar): WhatGoesIn {
  return { base: group(grammar.base), main: group(grammar.body), finish: group(grammar.accent) };
}

/** Up to 3 flavour words (the favourites rule, AC-01-11) as card rows, each with its 0-5 level. */
function flavourRows(dish: Dish): FlavourRowModel[] {
  return flavourWords(dish.flavour).map((label) => {
    const value = dish.flavour[WORD_DIMENSION.get(label)!];
    const level = Math.max(1, Math.min(5, Math.round(value * 5))) as FlavourRowModel["level"];
    return { label, level, note: null };
  });
}

/** A stable tile hue (0-359) from the place code or, without one, the region (DESIGN 4.6). */
function tileHue(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return hash % 360;
}

/** One place by code from the places table (name and flag), or null when the table lacks it. */
function placeRef(places: PlaceIndex, code: string): PlaceRef | null {
  const row = places.byCode.get(code);
  const name = placeName(places, code);
  return row && name ? { name, flag: placeHitOf(row).flag } : null;
}

/** What the deck needs from `getEligibleDishes(userId, "swipe")`; an `EligibleDishes` result is one. */
export interface SwipeEligibility {
  readonly rules: Pick<EligibleDishes["rules"], "dietary">;
  readonly dishById: EligibleDishes["dishById"];
}

/** For the end states, which show no cards. */
export const NO_ELIGIBLE_DISHES: SwipeEligibility = { rules: { dietary: [] }, dishById: new Map() };

export function swipeDeck(cards: readonly SwipeCard[], eligibility: SwipeEligibility, places: PlaceIndex): SwipeDeckCard[] {
  return cards.flatMap((c): SwipeDeckCard[] => {
    const entry = eligibility.dishById.get(c.dishId);
    if (!entry) return [];
    const { dish } = entry;
    const row = dish.countryCode ? places.byCode.get(dish.countryCode) : undefined;
    const hit = row ? placeHitOf(row) : null;
    const named = placeName(places, dish.countryCode);
    const place = hit && named ? { name: named, flag: hit.flag } : { name: dish.region, flag: null };
    const course = COURSE_WORDS[dish.mealRole];
    const ingredients = ingredientsLine(dish.flavourGrammar);
    return [
      {
        position: c.position,
        dishId: c.dishId,
        action: c.action === null ? null : BUTTON_OF_ANSWER[c.action],
        card: {
          // Same wording as the Today card (AC-03-06): the label lives on the version line, not in the name.
          name: dish.canonicalName,
          nativeName: null,
          description: named ? `A ${course} from ${named}.` : `A ${course}.`,
          emoji: null,
          // The tile's dish-form icon (AC-02-38); null (plate icon) for a dish without the taste fields.
          eatFormat: dish.taste?.eatFormat ?? null,
          tileHue: tileHue(dish.countryCode ?? dish.region),
          place,
          tag: null,
          meta: ingredients ? { icon: "basket", text: ingredients } : null,
          reason: "",
          flavourRows: flavourRows(dish),
          version: versionLine(dish),
          // Origin (option B): all null until the catalog labels it.
          ...cardOrigin(dish.origin, (code) => placeRef(places, code)),
        },
        diet: {
          rules: eligibility.rules.dietary,
          notes: entry.notes,
          hiddenIngredientRisks: dish.hiddenIngredientRisks,
        },
        whatGoesIn: whatGoesIn(dish.flavourGrammar),
      },
    ];
  });
}

/** The Swipe screen's first view from the service's state (src/server/swipe/swipe.ts getSwipeState). */
export function swipeView(state: SwipeState, eligibility: SwipeEligibility, places: PlaceIndex): SwipeView {
  if (state.kind === "out_of_cards") return { kind: "out_of_cards" };
  if (state.kind === "rules_empty") return { kind: "rules_empty" };
  if (state.kind === "applied") {
    const { steady, lines, band } = state.refresh;
    return { kind: "applied", refresh: { steady, lines, band } };
  }
  return {
    kind: "batch",
    batchId: state.batchId,
    cards: swipeDeck(state.cards, eligibility, places),
    total: state.total,
    swiped: state.swiped,
    canUndo: state.canUndo,
    firstVisit: state.firstVisit,
  };
}
