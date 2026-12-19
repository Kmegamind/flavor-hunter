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

export interface MyTasteView {
  readonly displayName: string | null;
  readonly level: { readonly level: number; readonly name: string };
  readonly next: { readonly name: string; readonly placesMissing: number } | null;
  readonly progress: number | null;
  readonly tags: readonly string[];
  readonly nDishes: number;
  readonly nPlaces: number;
  readonly homes: readonly MyTastePlace[];
  readonly onboarded: boolean;
}

export type MyTasteResult = { readonly ok: true; readonly data: MyTasteView } | { readonly ok: false };

export const levelCaption = (level: MyTasteView["level"]) => `Level ${level.level} · ${level.name}`;

export const countsLine = (v: Pick<MyTasteView, "nDishes" | "nPlaces">) =>
  `${v.nDishes} ${v.nDishes === 1 ? "dish" : "dishes"} · ${v.nPlaces} ${v.nPlaces === 1 ? "place" : "places"}`;

/** "{k} more places to {next level}" (AC-05-01); null at the top level. */
export const progressCaption = (next: MyTasteView["next"]) =>
  next ? `${next.placesMissing} more ${next.placesMissing === 1 ? "place" : "places"} to ${next.name}` : null;
