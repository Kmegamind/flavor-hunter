"use client";

import type { ReactNode } from "react";

import type { TodayPickView } from "../../server/today/picks";
import { Button } from "../../ui";
import { isSwappedPick } from "../swaps/today-swaps";

import { EatThisButton } from "./eat-this-button";

/**
 * The Today card's actions row (issue #70; AC-02-14, AC-02-23 to AC-02-25): Eat this (prominent, flexible width),
 * Recipe (bordered) and the ⋯ menu (DESIGN 5.7 item 8). Eat this is the real button; the Today screen provides the
 * Eat this state and the toasts. Recipe stays inert until the Recipe screen is built (AC-02-29).
 */
export function TodayEatThis({ pick, menu }: { pick: TodayPickView; menu: ReactNode }) {
  return (
    <div data-dish-id={pick.dish.dishId} className="flex items-center gap-2">
      <EatThisButton
        className="flex-1"
        dish={{ dishId: pick.dish.dishId, name: pick.dish.name }}
        source="today"
        // `swapped`: the card shows a swapped-in dish (issue #84).
        today={{ segment: pick.segment, slot: pick.slot, isHomePick: pick.isHomePick, tag: pick.tag, swapped: isSwappedPick(pick) }}
      />
      <Button variant="bordered">Recipe</Button>
      {menu}
    </div>
  );
}
