import "server-only";

import { homeMatcher, type Segment } from "../../engine/today/rank-today";
import type { EligibleDishes } from "../eligibility/service";
import { dishView, type TodayPickView, type TodayUserContext } from "./picks";
import { fromStoredTag, type StoredTag } from "./sessions";

/**
 * One Today card built on the server for a dish placed in a slot after the board was first shown: a Not for me or
 * has_avoided replacement, an Undo's restored dish, a version pick (issue 251; AC-02-27, AC-02-36, AC-07-17).
 *
 * Null unless the dish is in `eligible`, which must be getEligibleDishes(userId, "today") read for this request
 * [safety]. Its notes ("Ask for it without the pork.", "Skip the cilantro."; AC-07-04, AC-07-12), hidden-ingredient
 * risks and the rules behind the diet tags (AC-07-14, AC-07-15) are the dish's own, from that same read. Without a user
 * context the Taste of home flag is false.
 */
export function eligiblePickView(
  placed: { readonly slot: number; readonly segment: Segment; readonly dishId: string; readonly tag: StoredTag | null },
  eligible: EligibleDishes,
  context: TodayUserContext | null,
): TodayPickView | null {
  const entry = eligible.dishById.get(placed.dishId);
  if (!entry) return null;
  const isHome =
    context !== null &&
    context.homes.length > 0 &&
    homeMatcher(
      context.homes,
      eligible.dishes.map((d) => d.dish),
    )(entry.dish);
  return {
    slot: placed.slot,
    segment: placed.segment,
    tag: fromStoredTag(placed.tag),
    isHomePick: isHome,
    dietaryRules: eligible.rules.dietary,
    notes: entry.notes,
    dish: dishView(entry.dish),
  };
}
