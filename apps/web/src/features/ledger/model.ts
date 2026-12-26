/**
 * The My dishes lists on My Taste (issue #90, revised by issue 253; docs/features/05-my-taste.md AC-05-17, AC-05-18,
 * AC-05-22; DESIGN 6.8 row 3 and 6.9 "List"): Liked, Want to eat and Not for me. Plain data shared by the server
 * (src/server/ledger/) and the screens, so no server-only code here. There is no Curious or No impression list.
 * The internal keys stay `loved` / `want_to_try` / `not_for_me` (housekeeping default 2026-12-26); titles, URLs and
 * copy are the new ones.
 */

import type { SwipeDeckCard } from "../swipe/stack/types";

export const LEDGER_LISTS = ["loved", "want_to_try", "not_for_me"] as const;
export type LedgerList = (typeof LEDGER_LISTS)[number];

/**
 * Where a row's dish came from (AC-05-18): the surface that put it on the list. `my_taste`: moved on My Taste (the
 * star toggle); such a row shows its date (coordinator default 2026-12-26).
 */
export type LedgerSource = "swipe" | "today" | "feedback" | "my_taste";

/** The source line of a row; null where the row shows its date instead. */
export const SOURCE_LABELS: Readonly<Record<LedgerSource, string | null>> = {
  swipe: "from Swipe",
  today: "from Today",
  feedback: "from feedback",
  my_taste: null,
};

interface ListMeta {
  readonly title: string;
  /** The URL segment under /my-taste/lists/. */
  readonly slug: string;
  /** The one line an empty list shows (AC-05-22, exact copy). */
  readonly empty: string;
  /**
   * What the row's subtitle shows after the place (AC-05-18 "the date or source"): Liked shows the date (an answer
   * after eating or a star moved on My Taste); the other lists show where the dish came from, or the date for a row
   * moved on My Taste.
   */
  readonly detail: "date" | "source";
}

export const LEDGER_LIST_META: Readonly<Record<LedgerList, ListMeta>> = {
  loved: {
    title: "Liked",
    slug: "liked",
    empty: "Dishes you crave or would order show up here.",
    detail: "date",
  },
  want_to_try: {
    title: "Want to eat",
    slug: "want-to-eat",
    empty: "Save a pick or tap + Want to eat after a batch to keep it here.",
    detail: "source",
  },
  not_for_me: {
    title: "Not for me",
    slug: "not-for-me",
    empty: "Nothing here. Dishes you ask us not to show again appear here, and you can bring them back.",
    detail: "source",
  },
};

export const ledgerListHref = (list: LedgerList) => `/my-taste/lists/${LEDGER_LIST_META[list].slug}`;

/** The list a URL segment names, or null. */
export function ledgerListFromSlug(slug: string): LedgerList | null {
  return LEDGER_LISTS.find((l) => LEDGER_LIST_META[l].slug === slug) ?? null;
}

export type LedgerCounts = Readonly<Record<LedgerList, number>>;

/** One list row (AC-05-18): image tile, dish name, flag + place, and the date or source. */
export interface LedgerRowView {
  readonly dishId: string;
  readonly name: string;
  /** From the places table (AC-06-12); a dish with no known country shows its cuisine region and no flag. */
  readonly place: { readonly name: string; readonly flag: string | null };
  /** 0-359, the image tile's hue (DESIGN 4.6). */
  readonly tileHue: number;
  /** When the dish went on this list (ISO 8601). */
  readonly at: string;
  readonly source: LedgerSource;
  /** The star on Liked: true for a Crave, false for Would order; always false on the other lists (AC-05-17). */
  readonly crave: boolean;
  /**
   * An onboarding favourite on Liked (AC-05-17 revised 2026-12-26): display only, so no star and no Remove action; the
   * row shows "Favourite" in place of the date. Unset or false on every other row.
   */
  readonly favourite?: boolean;
  /**
   * The dish card for the row's actions (issue 103: Liked opens the detail sheet and offers Cook, Want to try offers
   * Eat this). Set only when getEligibleDishes hands the dish out for this user now; null on Not for me rows and for a
   * dish that no longer fits the user's rules, which stays on the list as history with Remove only.
   */
  readonly card: SwipeDeckCard | null;
}

/** "Dec 18", or "Dec 18, 2025" outside the current year, in the given time zone (undefined: the device's). */
export function formatLedgerDate(iso: string, now: Date, timeZone?: string): string {
  const date = new Date(iso);
  const year = (d: Date) => new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone }).format(d);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(year(date) === year(now) ? {} : { year: "numeric" }),
    timeZone,
  }).format(date);
}
