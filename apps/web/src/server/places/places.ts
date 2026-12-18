import "server-only";

import { cached, CATALOG_TTL_MS, readAll, type CatalogReader } from "../search/catalog";
import type { PlaceRow } from "../search/places";

/**
 * The single source of place names (AC-06-12): every screen shows `places.display_name`, read here and nowhere
 * else. No code builds a place name from a code, a flag or another table.
 */

export interface PlaceIndex {
  readonly rows: readonly PlaceRow[];
  readonly byCode: ReadonlyMap<string, PlaceRow>;
}

export function placeIndex(rows: readonly PlaceRow[]): PlaceIndex {
  return { rows, byCode: new Map(rows.map((r) => [r.iso2, r])) };
}

/** The display name of an ISO 3166-1 alpha-2 code, or null when the `places` table has no such row. */
export function placeName(index: PlaceIndex, iso2: string | null | undefined): string | null {
  return (iso2 && index.byCode.get(iso2)?.display_name) || null;
}

let reader: CatalogReader | null = null;
const loadPlaces = cached(
  async () =>
    placeIndex(await readAll<PlaceRow>(reader!, "places", "iso2, display_name, flag_emoji, alt_names", ["iso2"])),
  CATALOG_TTL_MS,
);

/** The `places` table, read with `client` (a signed-in user's client) when no fresh copy is cached. */
export function getPlaces(client: CatalogReader): Promise<PlaceIndex> {
  reader = client;
  return loadPlaces();
}
