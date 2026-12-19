"use client";

import type { TodayPickView } from "../../server/today/picks";
import { MenuStub } from "../dish-card/slots";

/**
 * STUB (issue #66) for the Today card's ⋯ menu (issue #71, AC-02-26 to AC-02-28). The Today card passes this as the
 * dish card's `menu` slot; #71 replaces the body without touching the card. Until then it is the inert ⋯ button.
 */
export function TodayCardMenu({ pick }: { pick: TodayPickView }) {
  return <MenuStub dishName={pick.dish.name} />;
}
