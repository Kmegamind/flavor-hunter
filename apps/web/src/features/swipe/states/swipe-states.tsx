"use client";

import { ContentUnavailable } from "../../../ui";

/**
 * The Swipe screen's states (issue #74; docs/features/03-swipe.md AC-03-20; docs/features/07-dietary-safety.md
 * AC-07-16; DESIGN 5.8, 6.5). The server decides which state applies (src/server/swipe/swipe.ts): out of cards when
 * every eligible dish is already seen, rules empty when the rules leave no eligible dish at all. Neither shows a dish.
 * The one-time tip (AC-03-21) is retired; the first batch shows edge labels on the cards instead (AC-03-35, issue 248).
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
