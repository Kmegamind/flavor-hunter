import type { FavouriteAnswer } from "../flow/answers";
import { favouriteKey, type FavouriteCard } from "./card";

/**
 * The rows of "Your top 3 dishes" (issue #56, AC-01-11..15) as plain data, so the rules are tested without a screen.
 *
 *   resolved  a chosen dish (catalog or the user's own looked-up dish): the only rows that count as favourites
 *   pending   "Looking it up…" while the lookup runs; never blocks adding other dishes (AC-01-12)
 *   choice    "Which one?" with one button per candidate (AC-01-13)
 *   failed    "We couldn't find this dish" with Try again and Remove (AC-01-14)
 *
 * Every row takes one of the 3 places, so the search hides once there are 3 rows; Continue needs 3 resolved rows
 * (AC-01-15). Rows are addressed by id, so a late answer for a removed row changes nothing.
 */

export const MAX_ROWS = 3;

/** A candidate the lookup offered, sent back as `pick` when tapped. */
export interface LookupPick {
  readonly name: string;
  readonly countryCode: string | null;
}

export type Candidate =
  | { readonly kind: "lookup"; readonly label: string; readonly pick: LookupPick }
  /** A catalog dish the lookup matched (outcome `catalog` with several dishes); `card` is shown until the server's. */
  | { readonly kind: "catalog"; readonly label: string; readonly card: FavouriteCard };

export type Row =
  | { readonly id: string; readonly status: "resolved"; readonly card: FavouriteCard }
  | { readonly id: string; readonly status: "pending"; readonly text: string; readonly pick: LookupPick | null }
  | { readonly id: string; readonly status: "choice"; readonly text: string; readonly candidates: readonly Candidate[] }
  | { readonly id: string; readonly status: "failed"; readonly text: string; readonly pick: LookupPick | null };

export function canAddMore(rows: readonly Row[]): boolean {
  return rows.length < MAX_ROWS;
}

/** The chosen favourites, in row order (what step 2 saves). */
export function favouritesOf(rows: readonly Row[]): FavouriteAnswer[] {
  return rows.flatMap((r) => (r.status === "resolved" ? [r.card.favourite] : []));
}

/** Continue is enabled with exactly 3 resolved dishes (AC-01-15). */
export function isComplete(rows: readonly Row[]): boolean {
  return favouritesOf(rows).length === MAX_ROWS;
}

/** Typed text and dish names compared without case or extra spaces. */
const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * The same dish: the same catalog dish or custom dish id, or two of the user's own looked-up dishes with the same
 * name (every lookup stores a new custom dish, so the id alone would let "Grandma soup" in twice).
 */
function sameDish(a: FavouriteCard, b: FavouriteCard): boolean {
  if (favouriteKey(a.favourite) === favouriteKey(b.favourite)) return true;
  return "customDishId" in a.favourite && "customDishId" in b.favourite && plain(a.name) === plain(b.name);
}

function hasDish(rows: readonly Row[], card: FavouriteCard, exceptId?: string): boolean {
  return rows.some((r) => r.id !== exceptId && r.status === "resolved" && sameDish(r.card, card));
}

/** A row already holds this typed text (a lookup for it, or a chosen dish of that name). */
function hasText(rows: readonly Row[], text: string): boolean {
  const t = plain(text);
  return rows.some((r) => plain(r.status === "resolved" ? r.card.name : r.text) === t);
}

/** Adds a chosen dish; unchanged when full or when the dish is already chosen. */
export function addResolved(rows: Row[], id: string, card: FavouriteCard): Row[] {
  if (!canAddMore(rows) || hasDish(rows, card)) return rows;
  return [...rows, { id, status: "resolved", card }];
}

/** Adds a "Looking it up…" row; unchanged when full or when a row already holds the same text. */
export function addPending(rows: Row[], id: string, text: string): Row[] {
  if (!canAddMore(rows) || hasText(rows, text)) return rows;
  return [...rows, { id, status: "pending", text, pick: null }];
}

/** Replaces row `id`; unchanged when it is gone. */
export function updateRow(rows: Row[], id: string, row: Row): Row[] {
  if (!rows.some((r) => r.id === id)) return rows;
  return rows.map((r) => (r.id === id ? row : r));
}

/** Row `id` becomes the dish `card`; a dish already chosen in another row drops this row instead. */
export function resolveRow(rows: Row[], id: string, card: FavouriteCard): Row[] {
  if (!rows.some((r) => r.id === id)) return rows;
  if (hasDish(rows, card, id)) return removeRow(rows, id);
  return updateRow(rows, id, { id, status: "resolved", card });
}

export function removeRow(rows: Row[], id: string): Row[] {
  return rows.filter((r) => r.id !== id);
}
