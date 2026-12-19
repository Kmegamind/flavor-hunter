"use client";

import type { TodayPickView } from "../../server/today/picks";

/**
 * STUB (issue #66) for "Why this" on a Today card (issue #83, AC-02-18, AC-02-19): the template reason at once, the
 * AI reason cross-faded in later. The Today card passes this as the dish card's `reason` slot; #83 replaces the body
 * without touching the card. Until then no reason is shown: the screen never makes one up.
 */
export function TodayReason(props: { pick: TodayPickView }): null {
  void props;
  return null;
}
