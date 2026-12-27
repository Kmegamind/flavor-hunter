import type { FavouriteAnswer } from "../flow/answers";

/**
 * A favourites row as the step shows it (issue #56, AC-01-11; DESIGN 6.2 step 2): image tile, name, place and up to
 * 3 flavour words. Built on the server (src/server/favourites/) and shared with the step, so no server-only code here.
 */

/** A place: flag emoji (null when the `places` table gives none) then the `places` display name. */
export interface FavouritePlace {
  readonly iso2: string;
  readonly displayName: string;
  readonly flag: string | null;
}

export interface FavouriteCard {
  readonly favourite: FavouriteAnswer;
  readonly name: string;
  readonly variantLabel: string | null;
  readonly place: FavouritePlace | null;
  /** 0-359, the image tile's hue (DESIGN 4.6). */
  readonly tileHue: number;
  /** Up to 3 plain flavour words, strongest first. */
  readonly words: readonly string[];
}

/** One key per favourite: the same dish twice is one favourite. */
export function favouriteKey(favourite: FavouriteAnswer): string {
  return "dishId" in favourite ? `dish:${favourite.dishId}` : `custom:${favourite.customDishId}`;
}

/** What colours a tile: the dish's place when known (so a suggestion and its chosen row match), else its name. */
export function tileSeed(countryCode: string | null | undefined, name: string): string {
  return countryCode || name;
}

/** A stable hue in 0-359 for a seed (until real photos exist, a tile is tinted from data: DESIGN 4.6). */
export function tileHue(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return hash % 360;
}

/**
 * The hue of a dish's tile (AC-11-41, serving AC-02-38): the catalog dish's region hue (`dishes.region_tile_hue`),
 * so dishes of one cuisine region share a colour; without one (a custom dish, an AI lookup, a row published before
 * the column) the per-place hash, else the name hash. Saturation and lightness stay the tile tokens (DESIGN 4.6).
 */
export function dishTileHue(
  regionTileHue: number | null | undefined,
  countryCode: string | null | undefined,
  name: string,
): number {
  return regionTileHue ?? tileHue(tileSeed(countryCode, name));
}
