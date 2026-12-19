import type { ReactNode } from "react";

import { Button } from "../../ui";

/**
 * Stub slots of the dish card (issue #64). Each part below is filled by its own issue: the AI reason with its
 * cross-fade (feature 08), Eat this / Recipe / the card menu (02, 04) and swaps (02). Until then the card renders
 * these stubs, which show the part's place and words but do nothing. Diet tags and safety notes are real: callers
 * pass `dietSlots()` from src/features/diet-tags (issue #65).
 */

/** "Why this" as a run-in lead, then the reason (DESIGN 5.7 item 5). */
export function WhyThisStub({ reason }: { reason: string }) {
  return (
    <p className="text-body text-label">
      <span className="text-headline">Why this</span> {reason}
    </p>
  );
}

/** The overflow button (DESIGN 5.7 item 8); the card menu (5.10) comes with its own issue. */
export function MenuStub({ dishName }: { dishName: string }) {
  return (
    <Button variant="circle" aria-label={`More for ${dishName}`}>
      <span aria-hidden="true">⋯</span>
    </Button>
  );
}

/** Eat this (prominent, flexible width), Recipe (bordered), then the menu (DESIGN 5.7 item 8). */
export function ActionsStub({ menu }: { menu: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <Button className="flex-1">Eat this</Button>
      <Button variant="bordered">Recipe</Button>
      {menu}
    </div>
  );
}

/** The swap lead-in (DESIGN 5.7 item 9); the chips come with the swaps issue. */
export function SwapsStub() {
  return <p className="text-footnote text-label-secondary">Swap for something</p>;
}
