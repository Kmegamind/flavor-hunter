"use client";

import { Button } from "../../../ui";

/**
 * Swipe progress and Undo (issue #74; docs/features/03-swipe.md AC-03-12, AC-03-13; DESIGN 5.8, 6.5).
 *
 * Progress: one capsule segment per batch card (10 in a full batch; fewer when a new rule removed cards, AC-03-24),
 * done in the tint, to do in the fill, with the caption "{n} of 10 · Your picks refresh at 10" under them. The bar is a
 * `progressbar` whose value text is the caption.
 */
export function SwipeProgress({ swiped, total }: { swiped: number; total: number }) {
  const caption = `${swiped} of ${total} · Your picks refresh at ${total}`;
  return (
    <div className="flex flex-col gap-2">
      <div
        role="progressbar"
        aria-label="Batch progress"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={swiped}
        aria-valuetext={caption}
        className="flex gap-1"
      >
        {Array.from({ length: total }, (_, i) => {
          const done = i < swiped;
          return (
            <span
              key={i}
              data-segment={done ? "done" : "todo"}
              className={`h-1 flex-1 rounded-capsule transition-colors duration-fast ${done ? "bg-tint" : "bg-fill"}`}
            />
          );
        })}
      </div>
      <p aria-hidden="true" className="text-center text-footnote text-label-secondary">
        {caption}
      </p>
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
