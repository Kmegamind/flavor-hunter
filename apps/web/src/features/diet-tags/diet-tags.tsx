import type { DishCardSlots } from "../dish-card/dish-card";
import { Icon } from "../../ui";

import { dietDisplay, type DietDisplayInput, type DietTag, type DietTagKind } from "./model";

/**
 * The diet tag and safety note parts of the dish card (issue #65; AC-07-14, DESIGN 5.6 and 5.7 item 7). These only
 * draw what ./model.ts built from the eligibility result; they decide nothing. Each tag is symbol + word, never
 * colour alone: a checkmark for "fits", a warning sign for "ask".
 */

const LOOK: Readonly<Record<DietTagKind, string>> = {
  fits: "bg-ok-bg text-ok-text",
  ask: "bg-warn-bg text-warn-text",
};

const SYMBOL: Readonly<Record<DietTagKind, "checkmark" | "exclamationmark.triangle">> = {
  fits: "checkmark",
  ask: "exclamationmark.triangle",
};

export function DietTags({ tags }: { tags: readonly DietTag[] }) {
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Diet">
      {tags.map((t) => (
        <li
          key={t.rule}
          className={`inline-flex h-6 items-center gap-1 rounded-capsule px-2 text-caption-1 font-semibold ${LOOK[t.kind]}`}
        >
          <Icon name={SYMBOL[t.kind]} />
          {t.label}
        </li>
      ))}
    </ul>
  );
}

export function SafetyNotes({ notes }: { notes: readonly string[] }) {
  return (
    <ul className="flex flex-col gap-1" aria-label="Notes">
      {notes.map((n) => (
        <li key={n} className="flex items-start gap-1.5 text-footnote text-label">
          <Icon name="exclamationmark.triangle" className="mt-0.5 text-warn-text" />
          {n}
        </li>
      ))}
    </ul>
  );
}

/**
 * The card's `dietTags` and `safetyNotes` slots for one eligible dish; spread into `<DishCard slots={…}>`.
 * An empty part is left out, so the card shows nothing in its place.
 */
export function dietSlots(input: DietDisplayInput): Partial<Pick<DishCardSlots, "dietTags" | "safetyNotes">> {
  const { tags, notes } = dietDisplay(input);
  return {
    ...(tags.length > 0 && { dietTags: <DietTags tags={tags} /> }),
    ...(notes.length > 0 && { safetyNotes: <SafetyNotes notes={notes} /> }),
  };
}
