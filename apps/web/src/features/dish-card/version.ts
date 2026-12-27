import type { Dish } from "../../engine/types";

/**
 * The card's version line (issue 300, AC-02-14, AC-03-06): a version's `variant_label` and `version_note`
 * (AC-11-44). A null part draws no element on the card.
 */
export interface DishVersionLine {
  readonly label: string | null;
  readonly note: string | null;
}

/**
 * The version line of a dish, shared by the Today and Swipe cards: null for a single-version concept (count 1 or
 * absent: only shown catalog rows count, see src/server/catalog/snapshot.ts) or when neither a label nor a note is known.
 */
export function versionLine(d: Pick<Dish, "variantLabel" | "versionNote" | "conceptVersionCount">): DishVersionLine | null {
  if ((d.conceptVersionCount ?? 1) <= 1) return null;
  const label = d.variantLabel ?? null;
  const note = d.versionNote ?? null;
  return label === null && note === null ? null : { label, note };
}
