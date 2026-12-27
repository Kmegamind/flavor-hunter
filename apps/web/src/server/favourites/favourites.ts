import "server-only";

import type { FlavourVector } from "../../engine/types";
import type { FavouriteAnswer } from "../../features/onboarding/flow/answers";
import { dishTileHue, tileHue, tileSeed, type FavouriteCard, type FavouritePlace } from "../../features/onboarding/favourites/card";
import type { PlaceIndex } from "../places/places";
import { placeHitOf } from "../search/places";
import type { CustomDish } from "../repos/onboarding";
import { flavourWords } from "./flavour-words";

/**
 * Onboarding favourites on the server (issue #56, feature 01 step 2).
 *
 *   POST /api/favourites         `{ dishId }`      a catalog suggestion was added: logs favourite_added
 *                                                  (`source: "catalog"`) and returns its row (AC-01-11).
 *   POST /api/favourites/cards   `{ favourites }`  the rows for saved favourites (resume, Back, a looked-up dish).
 *
 * Looked-up dishes log their own favourite_added in POST /api/lookup (src/server/ai/lookup/). Favourites are taste
 * signals only: they are not filtered by dietary rules here (AC-01-16; owner decision for search), and a favourite
 * that breaks a rule is never recommended because every recommending surface goes through getEligibleDishes.
 * The stores are passed in, so this is tested without a database (favourites.test.ts).
 */

/** The `dishes` columns a favourites row needs. */
export interface CatalogFavouriteDish {
  readonly dishId: string;
  readonly name: string;
  readonly variantLabel: string | null;
  readonly countryCode: string | null;
  readonly region: string;
  readonly flavour: FlavourVector;
  /** `dishes.region_tile_hue` (AC-11-41): the tile's hue; null or absent without one (the row hashes the place). */
  readonly regionTileHue?: number | null;
}

export interface FavouritesDeps {
  /** The signed-in user's id, or null. */
  userId(): Promise<string | null>;
  /** Catalog dishes with these ids (unknown ids are left out). */
  catalogDishes(ids: readonly string[]): Promise<CatalogFavouriteDish[]>;
  /** The user's own looked-up dishes with these ids (other users' dishes are left out). */
  customDishes(userId: string, ids: readonly string[]): Promise<CustomDish[]>;
  places(): Promise<PlaceIndex>;
  /** Writes one product event (logEvent). */
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

export const MAX_FAVOURITES = 3;

// Same shapes as the user_favourites checks (src/server/repos/onboarding.ts).
const DISH_ID = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$/;
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseFavourite(value: unknown): FavouriteAnswer | null {
  if (typeof value !== "object" || value === null) return null;
  const { dishId, customDishId } = value as { dishId?: unknown; customDishId?: unknown };
  if (typeof dishId === "string" && DISH_ID.test(dishId)) return { dishId };
  if (typeof customDishId === "string" && UUID.test(customDishId)) return { customDishId };
  return null;
}

function placeOf(places: PlaceIndex, code: string | null | undefined): FavouritePlace | null {
  const row = code ? places.byCode.get(code) : undefined;
  if (!row) return null;
  return placeHitOf(row);
}

/** The rows for `favourites`, in order; null where the dish cannot be found. */
export async function favouriteCards(
  deps: FavouritesDeps,
  userId: string,
  favourites: readonly FavouriteAnswer[],
): Promise<(FavouriteCard | null)[]> {
  const dishIds = favourites.flatMap((f) => ("dishId" in f ? [f.dishId] : []));
  const customIds = favourites.flatMap((f) => ("customDishId" in f ? [f.customDishId] : []));
  const [catalog, custom, places] = await Promise.all([
    dishIds.length ? deps.catalogDishes(dishIds) : Promise.resolve([]),
    customIds.length ? deps.customDishes(userId, customIds) : Promise.resolve([]),
    deps.places(),
  ]);
  const catalogById = new Map(catalog.map((d) => [d.dishId, d]));
  const customById = new Map(custom.map((d) => [d.id, d]));
  return favourites.map((favourite): FavouriteCard | null => {
    if ("dishId" in favourite) {
      const dish = catalogById.get(favourite.dishId);
      if (!dish) return null;
      return {
        favourite: { dishId: dish.dishId },
        name: dish.name,
        variantLabel: dish.variantLabel,
        place: placeOf(places, dish.countryCode),
        // The cuisine region's hue (AC-11-41), else the per-place hash.
        tileHue: dishTileHue(dish.regionTileHue, dish.countryCode, dish.name),
        words: flavourWords(dish.flavour),
      };
    }
    const dish = customById.get(favourite.customDishId);
    if (!dish) return null;
    return {
      favourite: { customDishId: dish.id },
      name: dish.name,
      variantLabel: null,
      place: placeOf(places, dish.countryCode),
      tileHue: tileHue(tileSeed(dish.countryCode, dish.name)),
      words: flavourWords(dish.flavour),
    };
  });
}

function unavailable(err: unknown): Response {
  // Server log only; the client never sees internals.
  console.error("favourites request failed", err instanceof Error ? err.message : err);
  return json({ error: "favourites_unavailable" }, 503);
}

/** POST /api/favourites with `{ dishId }`: a catalog suggestion was added (AC-01-11). */
export async function addFavouriteResponse(request: Request, deps: FavouritesDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  const favourite = body && typeof body.dishId === "string" ? parseFavourite({ dishId: body.dishId }) : null;
  if (!favourite) return json({ error: "bad_request" }, 400);

  let card: FavouriteCard | null;
  try {
    [card] = await favouriteCards(deps, userId, [favourite]);
  } catch (err) {
    return unavailable(err);
  }
  if (!card) return json({ error: "not_found" }, 404);
  try {
    await deps.logEvent(userId, "favourite_added", { source: "catalog" });
  } catch (err) {
    // A lost event never fails the user's action.
    console.error("favourite_added event failed", err instanceof Error ? err.name : "unknown");
  }
  return json({ card });
}

/** POST /api/favourites/cards with `{ favourites }` (at most 3): the rows, in order, null where not found. */
export async function favouriteCardsResponse(request: Request, deps: FavouritesDeps): Promise<Response> {
  const userId = await deps.userId();
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  const raw = body?.favourites;
  if (!Array.isArray(raw) || raw.length > MAX_FAVOURITES) return json({ error: "bad_request" }, 400);
  const favourites = raw.map(parseFavourite);
  if (favourites.some((f) => f === null)) return json({ error: "bad_request" }, 400);
  try {
    return json({ cards: await favouriteCards(deps, userId, favourites as FavouriteAnswer[]) });
  } catch (err) {
    return unavailable(err);
  }
}
