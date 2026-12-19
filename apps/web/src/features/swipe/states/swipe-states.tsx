"use client";

import { Button, ContentUnavailable } from "../../../ui";

/**
 * The Swipe screen's states (issue #74; docs/features/03-swipe.md AC-03-20, AC-03-21; docs/features/07-dietary-safety.md
 * AC-07-16; DESIGN 5.8, 6.5). The server decides which state applies (src/server/swipe/swipe.ts): out of cards when
 * every eligible dish is already seen, rules empty when the rules leave no eligible dish at all. Neither shows a dish.
 */

/** No eligible unseen dish left (AC-03-20). */
export function SwipeOutOfCards({ onBack }: { onBack: () => void }) {
  return (
    <ContentUnavailable
      title="You've seen everything for now."
      message="New dishes arrive tomorrow."
      action={{ label: "Back to Today", onClick: onBack }}
    />
  );
}

/** The user's rules leave no eligible dish (AC-07-16): never a dish that breaks a rule to fill the space. */
export function SwipeRulesEmpty({ onReview }: { onReview: () => void }) {
  return (
    <ContentUnavailable
      title="Nothing fits all your rules right now"
      action={{ label: "Review my rules", onClick: onReview }}
    />
  );
}

const DIRECTIONS = [
  { arrow: "←", spoken: "Swipe left:", label: "Nope", className: "text-chili-text" },
  { arrow: "↑", spoken: "Swipe up:", label: "Curious", className: "text-pea-text" },
  { arrow: "→", spoken: "Swipe right:", label: "Want to try", className: "text-matcha-text" },
] as const;

/**
 * The one-time tip (AC-03-21; DESIGN 5.8 Tip): a floating callout above the action row with the three directions in
 * their actions' text colours and a plain "Got it". The screen hides it after the first action or Got it.
 */
export function SwipeTip({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div
      role="note"
      aria-label="How to swipe"
      className="flex items-center justify-between gap-4 rounded-card bg-surface px-4 py-3 shadow-float"
    >
      <ul className="flex flex-col gap-1 text-subheadline font-semibold">
        {DIRECTIONS.map((d) => (
          <li key={d.label} className={d.className}>
            <span aria-hidden="true">{d.arrow}</span> <span className="sr-only">{d.spoken}</span> {d.label}
          </li>
        ))}
      </ul>
      <Button variant="plain" onClick={onDismiss}>
        Got it
      </Button>
    </div>
  );
}
