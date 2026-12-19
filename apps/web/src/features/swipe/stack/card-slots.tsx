import { dietSlots } from "../../diet-tags/diet-tags";
import type { DishCardSlots } from "../../dish-card/dish-card";
import type { SwipeDeckCard } from "./types";

/**
 * The dish card slots of a Swipe card (top, peeking and detail sheet): no "Why this", actions or swaps (AC-03-22), and
 * the diet tags and safety notes drawn from the card's `diet`, which the server built from the eligibility result
 * (AC-07-14, AC-07-15). Nothing about rules is decided here.
 */
export function swipeCardSlots(card: SwipeDeckCard): Partial<DishCardSlots> {
  return { reason: false, actions: false, swaps: false, ...dietSlots(card.diet) };
}
