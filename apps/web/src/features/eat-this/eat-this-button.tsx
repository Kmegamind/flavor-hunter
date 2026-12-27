"use client";

import { Button } from "../../ui";

import type { EatThisSource, TodayCardContext } from "./api";
import { useEatThis, type EatThisDish } from "./eat-this-state";

/**
 * The Eat this button (issue #70, AC-02-23): prominent "Eat this"; a disabled "Eating this" while saving; once the
 * meal is saved, and for the rest of the local day, the done state: Matcha fill, a checkmark and "Eating this"
 * (DESIGN 5.2, audit C15; issue 219); the checkmark draws on when the done state follows a tap (DESIGN 7 motion 9). Reusable on every surface that offers Eat this (Today card, Recipe toolbar,
 * Swipe detail sheet, Want to try row); it needs an `EatThisProvider` and a `ToastProvider` above it.
 */
export function EatThisButton({
  dish,
  source,
  today,
  className = "",
}: {
  dish: EatThisDish;
  source: EatThisSource;
  /** On a Today card: where the pick sits, for the `eat_this` event. */
  today?: TodayCardContext;
  className?: string;
}) {
  const { eating, done, justSaved, eat } = useEatThis(dish, source, today);
  return (
    <Button className={className} disabled={eating} done={done} drawCheck={justSaved} onClick={eat}>
      {eating ? "Eating this" : "Eat this"}
    </Button>
  );
}
