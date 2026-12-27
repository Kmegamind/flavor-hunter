"use client";

import { Button } from "../../../ui";

/**
 * Swipe progress and Undo (issue #74; docs/features/03-swipe.md AC-03-12, AC-03-13; DESIGN 5.8, 6.5).
 *
 * Progress: one capsule segment per card of the batch, done in the label colour, to do in the fill. `total` is the batch's
 * own size: SWIPE_BATCH_SIZE for a later batch, ONBOARDING_CARDS for the starter stack, fewer when a new rule removed
 * cards (AC-03-24). No caption or sentence shows under the bar (AC-03-12, owner decision 2026-12-25). The bar is a
 * `progressbar` whose value text reads "{n} of {N}".
 */
export function SwipeProgress({
  swiped,
  total,
  label = "Batch progress",
}: {
  swiped: number;
  total: number;
  /** The bar's accessible name; the onboarding stack's bar is "Step 5 of 5" (DESIGN 6.2 "Step 5 progress", AC-01-24). */
  label?: string;
}) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={swiped}
      aria-valuetext={`${swiped} of ${total}`}
      className="flex gap-1"
    >
      {Array.from({ length: total }, (_, i) => {
        const done = i < swiped;
        return (
          <span
            key={i}
            data-segment={done ? "done" : "todo"}
            className={`h-1 flex-1 rounded-capsule transition-colors duration-fast ${done ? "bg-label" : "bg-fill"}`}
          />
        );
      })}
    </div>
  );
}

/** The navigation bar's trailing Undo (AC-03-13): disabled (still focusable, with its name) before the first swipe. */
export function UndoButton({ canUndo, onUndo }: { canUndo: boolean; onUndo: () => void }) {
  return (
    <Button variant="plain" disabled={!canUndo} onClick={onUndo}>
      Undo
    </Button>
  );
}
