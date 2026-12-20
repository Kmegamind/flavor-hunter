import type { DietDisplayInput } from "../../diet-tags/model";
import type { DishCardModel } from "../../dish-card/dish-card";
import type { PicksRefreshedView } from "../refreshed/model";

/**
 * What the Swipe screen gets from the server (issue #73): the batch in progress with a ready card model per dish
 * (built in src/server/swipe/cards.ts from eligible batch dishes and the places table), or the batch's end states.
 * No server-only code here, so client components can import it.
 */

/** The actions a swipe card records (AC-03-07, -08, -16). "eat" comes from the detail sheet (issue #81). */
export type SwipeActionKind = "nope" | "curious" | "want" | "eat";
export type SwipeInputKind = "gesture" | "button" | "keyboard" | "sheet";

export interface SwipeDeckCard {
  /** 1-based position in the batch. */
  readonly position: number;
  readonly dishId: string;
  /** The live action on this card, or null when it is still to swipe. */
  readonly action: SwipeActionKind | null;
  readonly card: DishCardModel;
  /**
   * The card's diet tags and safety notes input (AC-07-14, AC-07-15), from the eligibility result: the user's dietary
   * rules, the dish's notes from `eligible()` and its hidden-ingredient risks.
   */
  readonly diet: DietDisplayInput;
  /** "What goes in" for the detail sheet (AC-03-15), from the dish's flavour grammar; a group may be empty. */
  readonly whatGoesIn: WhatGoesIn;
}

/** One ingredient in "What goes in"; `optional` when the dish is commonly made without it. */
export interface WhatGoesInItem {
  readonly name: string;
  readonly optional: boolean;
}

/** Ingredients grouped as base (sauce, broth), main (the main components) and finish (garnish, finishing touches). */
export interface WhatGoesIn {
  readonly base: readonly WhatGoesInItem[];
  readonly main: readonly WhatGoesInItem[];
  readonly finish: readonly WhatGoesInItem[];
}

export interface SwipeBatchView {
  readonly batchId: string;
  readonly cards: readonly SwipeDeckCard[];
  readonly total: number;
  /** Cards with a live action; the next card is `swiped + 1`. */
  readonly swiped: number;
  readonly canUndo: boolean;
  /** The user's first ever batch, nothing swiped yet: the one-time tip may show (AC-03-21). */
  readonly firstVisit: boolean;
}

export type SwipeView =
  | ({ readonly kind: "batch" } & SwipeBatchView)
  /** The batch was just applied: the Picks Refreshed sheet (issue #82). */
  | { readonly kind: "applied"; readonly refresh: PicksRefreshedView }
  | { readonly kind: "out_of_cards" }
  /** The user's rules leave no eligible dish (AC-07-16): the rules empty state, never a dish. */
  | { readonly kind: "rules_empty" }
  /** The server could not load Swipe (no Supabase settings, or a failed read). */
  | { readonly kind: "unavailable" };
