import type { ReactNode } from "react";

import { Button, Icon } from "../../ui";

/**
 * Stub slots of the dish card (issue #64). Each part below is filled by its own issue: the AI reason with its
 * cross-fade (feature 08), diet tags and safety notes (feature 07), Eat this / Recipe / the card menu (02, 04) and
 * swaps (02). Until then the card renders these stubs, which show the part's place and words but do nothing.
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

/** Diet tags as symbol + word (DESIGN 5.6), for fixtures until the diet tag issue fills the slot. */
export function DietTagsStub({ tags }: { tags: readonly { kind: "fits" | "contains" | "unknown"; label: string }[] }) {
  const look = { fits: "bg-ok-bg text-ok-text", contains: "bg-warn-bg text-warn-text", unknown: "bg-fill text-label" };
  const symbol = {
    fits: <Icon name="checkmark" />,
    contains: <Icon name="exclamationmark.triangle" />,
    unknown: <span aria-hidden="true">?</span>,
  };
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Diet">
      {tags.map((t) => (
        <li key={t.label} className={`inline-flex h-6 items-center gap-1 rounded-capsule px-2 text-caption-1 font-semibold ${look[t.kind]}`}>
          {symbol[t.kind]}
          {t.label}
        </li>
      ))}
    </ul>
  );
}

/** Safety notes as footnote lines (DESIGN 5.7 item 7), for fixtures until the safety issue fills the slot. */
export function SafetyNotesStub({ notes }: { notes: readonly string[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {notes.map((n) => (
        <li key={n} className="flex items-start gap-1.5 text-footnote text-label">
          <Icon name="exclamationmark.triangle" className="mt-0.5 text-warn-text" />
          {n}
        </li>
      ))}
    </ul>
  );
}
