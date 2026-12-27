import type { FavouriteAnswer } from "../flow/answers";
import { dishTileHue, tileHue, tileSeed, type FavouriteCard, type FavouritePlace } from "./card";
import type { Candidate } from "./rows";

/**
 * What the favourites step asks the server (issue #56), over HTTP so end-to-end tests can stand in for each route:
 *   GET  /api/search/dishes?q=     catalog suggestions (AC-01-10; not filtered by dietary rules: owner decision)
 *   POST /api/lookup               the AI dish lookup (08; logs favourite_added with source "lookup")
 *   POST /api/favourites           a catalog dish was added (logs favourite_added with source "catalog")
 *   POST /api/favourites/cards     the rows for saved favourites
 */

export type SuggestionTier = "exact" | "alias" | "fuzzy_high" | "partial";

export interface Suggestion {
  readonly dishId: string;
  readonly name: string;
  readonly variantLabel: string | null;
  readonly place: FavouritePlace | null;
  readonly tier: SuggestionTier;
  /** The catalog region's tile hue (AC-11-41); null or absent without one (the row then hashes the place). */
  readonly regionTileHue?: number | null;
}

export interface SearchAnswer {
  readonly results: readonly Suggestion[];
  /** True when a suggestion is an exact match: no "Find this dish" row then (AC-01-10). */
  readonly exact: boolean;
}

export type LookupAnswer =
  /** The user's own looked-up dish, stored on the server; `card` has no flavour words yet. */
  | { readonly kind: "found"; readonly card: FavouriteCard }
  /** The text matched catalog dishes after all. */
  | { readonly kind: "catalog"; readonly suggestions: readonly Suggestion[] }
  | { readonly kind: "choice"; readonly candidates: readonly Candidate[] }
  /** Not found, an error, or no answer: "We couldn't find this dish" (AC-01-14). */
  | { readonly kind: "failed" };

export interface FavouritesApi {
  search(query: string, signal?: AbortSignal): Promise<SearchAnswer>;
  /** Never throws: any failure is `failed`. */
  lookup(text: string, pick: { name: string; countryCode: string | null } | null): Promise<LookupAnswer>;
  /** The server's row for a catalog dish (and the favourite_added event); null when the call failed. */
  addCatalog(dishId: string): Promise<FavouriteCard | null>;
  /** Rows for saved favourites, in order, null where a dish is gone. Throws when the call fails. */
  cards(favourites: readonly FavouriteAnswer[]): Promise<(FavouriteCard | null)[]>;
}

/** A place from the server, as the places table gives it (AC-06-12). */
function place(raw: { iso2: string; displayName: string; flag: string | null } | null | undefined): FavouritePlace | null {
  if (!raw) return null;
  return { iso2: raw.iso2, displayName: raw.displayName, flag: raw.flag };
}

/** The row shown for a suggestion until the server's row (with flavour words) arrives. */
export function suggestionCard(s: Suggestion): FavouriteCard {
  return {
    favourite: { dishId: s.dishId },
    name: s.name,
    variantLabel: s.variantLabel,
    place: s.place,
    tileHue: dishTileHue(s.regionTileHue, s.place?.iso2, s.name),
    words: [],
  };
}

type RawSuggestion = Omit<Suggestion, "place"> & { place: { iso2: string; displayName: string; flag: string | null } | null };

function suggestions(raw: unknown): Suggestion[] {
  return Array.isArray(raw) ? (raw as RawSuggestion[]).map((s) => ({ ...s, place: place(s.place) })) : [];
}

async function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

export const httpFavouritesApi: FavouritesApi = {
  async search(query, signal) {
    const res = await fetch(`/api/search/dishes?q=${encodeURIComponent(query)}`, { signal });
    if (!res.ok) throw new Error(`search failed: ${res.status}`);
    const body = (await res.json()) as { results?: unknown };
    const results = suggestions(body.results);
    return { results, exact: results.some((r) => r.tier === "exact") };
  },

  async lookup(text, pick) {
    try {
      const res = await postJson("/api/lookup", pick ? { text, pick } : { text });
      if (!res.ok) return { kind: "failed" };
      const body = (await res.json()) as {
        outcome?: string;
        results?: unknown;
        candidates?: { name: string; nativeName: string | null; countryCode: string | null }[];
        customDish?: { id: string; name: string; countryCode: string | null };
      };
      switch (body.outcome) {
        case "found": {
          const dish = body.customDish;
          if (!dish) return { kind: "failed" };
          const card: FavouriteCard = {
            favourite: { customDishId: dish.id },
            name: dish.name,
            variantLabel: null,
            place: null,
            tileHue: tileHue(tileSeed(dish.countryCode, dish.name)),
            words: [],
          };
          return { kind: "found", card };
        }
        case "catalog": {
          const found = suggestions(body.results);
          return found.length ? { kind: "catalog", suggestions: found } : { kind: "failed" };
        }
        case "choice": {
          const candidates: Candidate[] = (body.candidates ?? []).map((c) => ({
            kind: "lookup",
            label: c.name,
            pick: { name: c.name, countryCode: c.countryCode },
          }));
          return candidates.length ? { kind: "choice", candidates } : { kind: "failed" };
        }
        default:
          return { kind: "failed" };
      }
    } catch {
      return { kind: "failed" };
    }
  },

  async addCatalog(dishId) {
    try {
      const res = await postJson("/api/favourites", { dishId });
      if (!res.ok) return null;
      return ((await res.json()) as { card?: FavouriteCard }).card ?? null;
    } catch {
      return null;
    }
  },

  async cards(favourites) {
    const res = await postJson("/api/favourites/cards", { favourites });
    if (!res.ok) throw new Error(`favourites failed: ${res.status}`);
    return ((await res.json()) as { cards: (FavouriteCard | null)[] }).cards;
  },
};
