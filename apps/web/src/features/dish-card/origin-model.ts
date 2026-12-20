import type { DishOrigin, OriginKind } from "../../engine/types";

/**
 * The dish card's origin fields (owner decision 2026-12-20, option B) and how a view model gets them from a dish's
 * catalog origin. Pure, no React, so server code (src/server/swipe/cards.ts) and client models share it.
 */

/** A place as the places table names it: display name and flag (null when the table gives none). */
export interface PlaceRef {
  readonly name: string;
  readonly flag: string | null;
}

/** The origin part of a card model. Null and empty mean "not labelled": the card looks as it did before. */
export interface CardOrigin {
  readonly originKind: OriginKind | null;
  readonly inspiredBy: readonly PlaceRef[];
  readonly originStory: string | null;
  readonly originBlurb: string | null;
}

export const NO_ORIGIN: CardOrigin = { originKind: null, inspiredBy: [], originStory: null, originBlurb: null };

/**
 * The card's origin fields from the catalog's, each inspiring place named by `placeOf` (the places table). A code the
 * table does not know is left out, never guessed.
 */
export function cardOrigin(
  origin: DishOrigin | null | undefined,
  placeOf: (iso2: string) => PlaceRef | null,
): CardOrigin {
  if (!origin) return NO_ORIGIN;
  return {
    originKind: origin.kind,
    inspiredBy: origin.inspiredBy.flatMap((code) => {
      const place = placeOf(code);
      return place ? [place] : [];
    }),
    originStory: origin.story,
    originBlurb: origin.blurb,
  };
}
