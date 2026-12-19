"use client";

import { Button } from "../../ui";

import type { EatThisSource, TodayCardContext } from "./api";
import { useEatThis, type EatThisDish } from "./eat-this-state";

/**
 * The Eat this button (issue #70, AC-02-23): prominent "Eat this", or a disabled "Eating this" while saving and for
 * the rest of the local day once eaten. Reusable on every surface that offers Eat this (Today card, Recipe toolbar,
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
  const { eating, eat } = useEatThis(dish, source, today);
  return (
    <Button className={className} disabled={eating} onClick={eat}>
      {eating ? "Eating this" : "Eat this"}
    </Button>
  );
}
