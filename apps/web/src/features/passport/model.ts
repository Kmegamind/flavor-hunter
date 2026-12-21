import type { SwipeDeckCard } from "../swipe/stack/types";

/**
 * What the Passport screens receive from the server (src/server/passport/passport-view.ts builds it; issue #91,
 * docs/features/06-passport.md AC-06-07 to AC-06-11). Plain data: no user id, email or rules.
 */

/** One stamp: a dish the user ate, with its place (or cuisine region) and the number of meals. */
export interface StampView {
  readonly dishId: string;
  /** The catalog's shared English name. */
  readonly name: string;
  /** From the places table (AC-06-12); for a dish with no known country, its cuisine region and no flag (AC-06-11). */
  readonly place: { readonly name: string; readonly flag: string | null };
  /** Meals not undone; the "×n" badge shows from 2 (AC-06-02). */
  readonly count: number;
  /**
   * First earned since the user's last My Taste visit: it fades in there (AC-06-05, DESIGN 5.14, audit A16). Set
   * only on My Taste; absent elsewhere.
   */
  readonly isNew?: boolean;
}

/** One section of the full Passport: a place, or a cuisine region for dishes with no known country (AC-06-11). */
export interface StampGroupView {
  readonly key: string;
  /** The place's display name, or the region name. */
  readonly title: string;
  /** The place's flag; null for a place without one and for a region (PlaceMark shows its fallback). */
  readonly flag: string | null;
  readonly stamps: readonly StampView[];
}

export interface PassportStampsView {
  /** Stamped dishes (the same number as the identity card). */
  readonly nDishes: number;
  /** Stamped places (AC-06-13); regions do not count (AC-06-11). */
  readonly nPlaces: number;
  /** The most recent stamps, newest first, at most RECENT_STAMPS (AC-06-07). */
  readonly recent: readonly StampView[];
  /** One section per place, most stamps first, then by name (AC-06-09); regions are sorted with the places. */
  readonly groups: readonly StampGroupView[];
}

/**
 * The full Passport: the stamps and the Want to try dishes as outline stamps (AC-06-10). Every Want to try dish here
 * came out of getEligibleDishes(userId, "eat_this") on the server, already dressed as a dish card, so the detail sheet
 * never shows a dish that breaks the user's rules or whose composition is unknown for one of them.
 */
export interface PassportView extends PassportStampsView {
  readonly wantToTry: readonly SwipeDeckCard[];
}

export const GRID_COLUMNS = 4;
/** My Taste shows at most this many stamps; more stamps add "See all" (AC-06-07). */
export const RECENT_STAMPS = 8;

/** Faint empty slots after `n` stamps: one row with no stamps (AC-06-08), else the rest of the last row (AC-06-07). */
export function emptySlots(n: number): number {
  if (n <= 0) return GRID_COLUMNS;
  return (GRID_COLUMNS - (n % GRID_COLUMNS)) % GRID_COLUMNS;
}

/** "{d} dishes from {p} places" (AC-06-09). */
export const passportSubtitle = (v: Pick<PassportStampsView, "nDishes" | "nPlaces">) =>
  `${v.nDishes} ${v.nDishes === 1 ? "dish" : "dishes"} from ${v.nPlaces} ${v.nPlaces === 1 ? "place" : "places"}`;

/** The stamp's spoken label (DESIGN 9): "{dish}, {place}, eaten 3 times". */
export const stampLabel = (s: StampView) =>
  `${s.name}, ${s.place.name}, ${s.count === 1 ? "eaten once" : `eaten ${s.count} times`}`;

export const EMPTY_PASSPORT_LINE = "Tap Eat this on a pick to collect your first stamp.";
