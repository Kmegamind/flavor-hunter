import "server-only";

import type { PlaceIndex } from "../places/places";
import { searchDishes, type DishIndex, type DishTier, MIN_QUERY_LENGTH, type NativeName } from "./dishes";
import { searchPlaces, type PlaceHit } from "./places";
import { norm } from "./text";

/**
 * Request handling for GET /api/search/dishes and GET /api/search/places (issue #52). The route files pass in the
 * Supabase-backed dependencies; these functions hold the checks and the response shape.
 */

/** Longer text is not a dish or place name. */
export const MAX_QUERY_LENGTH = 100;

export interface SearchDeps {
  /** The signed-in user's id, or null. */
  userId(): Promise<string | null>;
  /** The user's home places (ISO 3166-1 alpha-2), for fuzzy country agreement. */
  homes(userId: string): Promise<string[]>;
  dishIndex(): Promise<DishIndex>;
  places(): Promise<PlaceIndex>;
}

export interface DishSearchItem {
  dishId: string;
  name: string;
  variantLabel: string | null;
  /** From the `places` table only (AC-06-12); null for a dish with no country. */
  place: PlaceHit | null;
  tier: DishTier;
  /**
   * The catalog region's tile hue (AC-11-41), for the suggestion row's tile; absent without one (the row then hashes
   * the place).
   */
  regionTileHue?: number | null;
  /** The native name as written, present only when the typed text matched it or a variant of it (issue 176). */
  native?: NativeName;
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

type Checked = { q: string; userId: string } | { error: Response };

async function check(url: URL, deps: SearchDeps): Promise<Checked> {
  const userId = await deps.userId();
  if (!userId) return { error: json({ error: "unauthorized" }, 401) };
  const q = url.searchParams.get("q") ?? "";
  if (q.length > MAX_QUERY_LENGTH) return { error: json({ error: "query_too_long" }, 400) };
  return { q, userId };
}

function unavailable(what: string, err: unknown): Response {
  // Server log only; the client never sees internals.
  console.error(`${what} search failed`, err instanceof Error ? err.message : err);
  return json({ error: "search_unavailable" }, 503);
}

/**
 * Up to 5 catalog dishes for typed text (AC-08-07, AC-01-10). `confident` is true when one of them is an exact,
 * alias or country-agreeing fuzzy match; otherwise the screen offers "Find this dish" (the LLM lookup, 08).
 */
export async function dishSearchResponse(url: URL, deps: SearchDeps): Promise<Response> {
  const checked = await check(url, deps);
  if ("error" in checked) return checked.error;
  const { q, userId } = checked;
  if (norm(q).replaceAll(" ", "").length < MIN_QUERY_LENGTH) return json({ query: q, confident: false, results: [] });
  try {
    const [index, places, homes] = await Promise.all([deps.dishIndex(), deps.places(), deps.homes(userId)]);
    const { results, confident } = searchDishes(index, q, { homes });
    const items: DishSearchItem[] = results.map(({ dishId, tier, native }) => {
      const dish = index.byId.get(dishId)!;
      const place = dish.country_code ? places.byCode.get(dish.country_code) : undefined;
      const item: DishSearchItem = {
        dishId,
        name: dish.canonical_name,
        variantLabel: dish.variant_label,
        place: place ? { iso2: place.iso2, displayName: place.display_name, flag: place.flag_emoji } : null,
        tier,
      };
      if (dish.region_tile_hue != null) item.regionTileHue = dish.region_tile_hue;
      if (native) item.native = native;
      return item;
    });
    return json({ query: q, confident, results: items });
  } catch (err) {
    return unavailable("dish", err);
  }
}

/** Places whose display name or alternative names match typed text; every place for empty text (AC-01-05). */
export async function placeSearchResponse(url: URL, deps: SearchDeps): Promise<Response> {
  const checked = await check(url, deps);
  if ("error" in checked) return checked.error;
  try {
    const places = await deps.places();
    return json({ query: checked.q, results: searchPlaces(places.rows, checked.q) });
  } catch (err) {
    return unavailable("place", err);
  }
}
