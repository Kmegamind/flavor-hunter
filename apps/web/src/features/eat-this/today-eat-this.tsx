"use client";

import type { ReactNode } from "react";

import type { TodayPickView } from "../../server/today/picks";
import { ActionsStub } from "../dish-card/slots";

/**
 * STUB (issue #66) for the Today card's actions row: Eat this, Recipe and the ⋯ menu (issue #70, AC-02-23 to
 * AC-02-25). The Today card passes this as the dish card's `actions` slot; #70 replaces the body without touching
 * the card. Until then it is the dish card's inert stub row.
 */
export function TodayEatThis({ pick, menu }: { pick: TodayPickView; menu: ReactNode }) {
  return (
    <div data-dish-id={pick.dish.dishId}>
      <ActionsStub menu={menu} />
    </div>
  );
}
