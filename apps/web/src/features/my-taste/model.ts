/**
 * What the My Taste screen receives from the server (src/server/my-taste/my-taste.ts builds it). Plain data, safe to
 * keep in the browser: no email, user id or rules (AC-09-10).
 */
export interface MyTastePlace {
  readonly iso2: string;
  /** From the places table only (AC-06-12). */
  readonly displayName: string;
  /** Null when the places table gives the place no flag: PlaceMark shows its fallback. */
  readonly flag: string | null;
}

/** One example dish under a taste-profile tag: a dish the user answered, named from the catalog. */
export interface TasteTagExample {
  readonly dishId: string;
  readonly name: string;
  /** Crave (the star); false for Would order. */
  readonly crave: boolean;
}

/** One taste-profile tag (AC-05-28, AC-12-19): named after the food, with 2-3 example dishes, Crave first. */
export interface TasteTagView {
  readonly tagId: string;
  readonly name: string;
  readonly examples: readonly TasteTagExample[];
}

/** A starting dish (AC-05-28 fallback; DESIGN 6.8 row 2): an onboarding favourite or a Crave answer. */
export interface StartingDishView {
  readonly dishId: string;
  readonly name: string;
  /** From the places table (AC-06-12); a dish with no known country shows its cuisine region and no flag. */
  readonly place: { readonly name: string; readonly flag: string | null };
  /** 0-359, the image tile's hue (DESIGN 4.6). */
  readonly tileHue: number;
}

/**
 * The Taste profile section's data (issue 253; src/server/my-taste/taste-profile.ts). Tags and dish names only: no
 * layer-1 value, score, band or sweet spot (AC-05-29, AC-12-03). Every dish in it passed the shared eligibility
 * function for this user (07). `startingDishes` is always sent; the client shows it only when no
 * tag is left (also after "Not right" hides the last one).
 */
export interface TasteProfileView {
  readonly tags: readonly TasteTagView[];
  readonly startingDishes: readonly StartingDishView[];
}

export const EMPTY_TASTE_PROFILE: TasteProfileView = { tags: [], startingDishes: [] };

/** Tags on the identity card and in the share text (AC-05-01, AC-05-04): the first visible Taste profile tags. */
export const CARD_TAGS = 2;

export interface MyTasteView {
  readonly displayName: string | null;
  readonly level: { readonly level: number; readonly name: string };
  readonly next: { readonly name: string; readonly placesMissing: number } | null;
  readonly progress: number | null;
  /** Up to 2 taste-profile tag names for the identity card (AC-05-01). */
  readonly tags: readonly string[];
  /** The whole Taste profile section (AC-05-28); absent in a browser copy cached before issue 253. */
  readonly tasteProfile?: TasteProfileView;
  readonly nDishes: number;
  readonly nPlaces: number;
  readonly homes: readonly MyTastePlace[];
  /**
   * The user's favourites' names in position order, for the Favourites row (AC-05-41); absent in a browser copy cached
   * before issue 309.
   */
  readonly favourites?: readonly { readonly name: string }[];
  readonly onboarded: boolean;
}

export type MyTasteResult = { readonly ok: true; readonly data: MyTasteView } | { readonly ok: false };

export const levelCaption = (level: MyTasteView["level"]) => `Level ${level.level} · ${level.name}`;

export const countsLine = (v: Pick<MyTasteView, "nDishes" | "nPlaces">) =>
  `${v.nDishes} ${v.nDishes === 1 ? "dish" : "dishes"} · ${v.nPlaces} ${v.nPlaces === 1 ? "place" : "places"}`;

/** "{k} more places to {next level}" (AC-05-01); null at the top level. */
export const progressCaption = (next: MyTasteView["next"]) =>
  next ? `${next.placesMissing} more ${next.placesMissing === 1 ? "place" : "places"} to ${next.name}` : null;
