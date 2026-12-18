/**
 * The home picker's place search (issue #55, AC-01-05): GET /api/search/places, which filters the single `places`
 * table by display name and alternative names on the server. Each place comes back with the table's display name
 * and flag (AC-06-12); the screen shows them as they are and never builds a name of its own.
 */

/** One place as the server sends it (src/server/search/places.ts PlaceHit). */
export interface PlaceOption {
  readonly iso2: string;
  readonly displayName: string;
  readonly flag: string | null;
}

/** Places matching `text`, best first; every place for empty text. Throws when the server cannot answer. */
export type PlaceSearch = (text: string, signal?: AbortSignal) => Promise<readonly PlaceOption[]>;

function isPlace(value: unknown): value is PlaceOption {
  const v = value as Record<string, unknown> | null;
  return (
    typeof v === "object" &&
    v !== null &&
    typeof v.iso2 === "string" &&
    typeof v.displayName === "string" &&
    (typeof v.flag === "string" || v.flag === null)
  );
}

export const fetchPlaces: PlaceSearch = async (text, signal) => {
  const res = await fetch(`/api/search/places?q=${encodeURIComponent(text)}`, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`place search failed (${res.status})`);
  const body = (await res.json()) as { results?: unknown };
  if (!Array.isArray(body.results)) throw new Error("place search sent no results");
  return body.results.filter(isPlace);
};
