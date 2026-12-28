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

/** A version note this long (in words), or ending with a period, reads as a sentence (AC-03-06). */
export const SENTENCE_NOTE_MIN_WORDS = 8;

/**
 * Whether a version note reads as a sentence (8 or more words, or ending with a period) rather than a short qualifier
 * such as "with pork" (AC-03-06, coordinator default 2026-12-28).
 */
export function isSentenceNote(note: string | null | undefined): boolean {
  const text = note?.trim() ?? "";
  if (text === "") return false;
  return text.endsWith(".") || text.split(/\s+/).length >= SENTENCE_NOTE_MIN_WORDS;
}

/** What a card draws as its one description and as the small line under the variant label. */
export interface CardText {
  /** The card's one description. */
  readonly description: string;
  /** True when the description is the version's note (drawn in full: never clamped). */
  readonly fromVersionNote: boolean;
  /** The version line to draw under the name, without a note that became the description. */
  readonly version: DishVersionLine | null;
}

/**
 * The one shared description chooser (AC-03-06, coordinator default 2026-12-28), used by every surface that draws
 * the dish card (Swipe card, detail sheet, Today card). A version note that reads as a sentence is the description,
 * and is not repeated under the variant label; otherwise the note stays as the small line and the catalog blurb, AI
 * or catalog description shows. Kept in this one function so the rule can change in one place.
 */
export function chooseCardText(card: {
  readonly description: string;
  readonly originBlurb?: string | null;
  readonly version?: DishVersionLine | null;
}): CardText {
  const version = card.version ?? null;
  if (version && isSentenceNote(version.note)) {
    const rest = version.label === null ? null : { label: version.label, note: null };
    return { description: version.note!.trim(), fromVersionNote: true, version: rest };
  }
  return { description: card.originBlurb ?? card.description, fromVersionNote: false, version };
}

/** Whether a card's version line already gives its description, so no AI description is asked for (AC-03-06). */
export function versionGivesDescription(version: DishVersionLine | null | undefined): boolean {
  return isSentenceNote(version?.note);
}
