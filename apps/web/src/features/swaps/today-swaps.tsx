"use client";

import type { TodayPickView } from "../../server/today/picks";
import { SwapsStub } from "../dish-card/slots";

/**
 * STUB (issue #66) for the swap chips on a Today card (issue #84, AC-02-20 to AC-02-22). The Today card passes this
 * as the dish card's `swaps` slot; #84 replaces the body without touching the card. Until then it is the lead-in only.
 */
export function TodaySwaps(props: { pick: TodayPickView }) {
  void props;
  return <SwapsStub />;
}
