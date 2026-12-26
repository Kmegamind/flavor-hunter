import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { FLAVOUR_DIMENSIONS, type FlavourVector } from "../../engine/types";
import { SHOWN_DISH_SOURCE, tileHueFromRow } from "../catalog/snapshot";
import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { getPlaces } from "../places/places";
import { getCustomDishes } from "../repos/onboarding";
import { createServerSupabaseClient } from "../supabase/server";
import type { CatalogFavouriteDish, FavouritesDeps } from "./favourites";

/**
 * Favourites dependencies on top of a Supabase client acting as the signed-in user: catalog tables are readable by
 * every signed-in user, and row level security limits custom dishes and events to the caller's own rows.
 */

// region_tile_hue: the tile hue (AC-11-41, migration 20261226235000_region_tile_hue.sql)
const DISH_COLUMNS = [
  "dish_id",
  "canonical_name",
  "variant_label",
  "country_code",
  "region",
  "region_tile_hue",
  ...FLAVOUR_DIMENSIONS,
].join(", ");

type DishRow = {
  dish_id: string;
  canonical_name: string;
  variant_label: string | null;
  country_code: string | null;
  region: string;
  region_tile_hue?: number | null;
} & Record<
  (typeof FLAVOUR_DIMENSIONS)[number],
  number
>;

export function supabaseFavouritesDeps(client: SupabaseClient): FavouritesDeps {
  const events = supabaseEventStore(client);
  return {
    async userId() {
      try {
        const { data } = await client.auth.getClaims();
        return typeof data?.claims?.sub === "string" ? data.claims.sub : null;
      } catch {
        return null;
      }
    },
    async catalogDishes(ids) {
      // AC-11-49: a relabel_pending dish is not found (404 on add, a null card)
      const { data, error } = await client
        .from("dishes")
        .select(DISH_COLUMNS)
        .eq("source", SHOWN_DISH_SOURCE)
        .in("dish_id", [...ids]);
      if (error) throw new Error(`reading dishes failed: ${error.message}`);
      return ((data ?? []) as unknown as DishRow[]).map(
        (row): CatalogFavouriteDish => ({
          dishId: row.dish_id,
          name: row.canonical_name,
          variantLabel: row.variant_label,
          countryCode: row.country_code,
          region: row.region,
          regionTileHue: tileHueFromRow(row.region_tile_hue),
          flavour: Object.fromEntries(FLAVOUR_DIMENSIONS.map((d) => [d, Number(row[d])])) as FlavourVector,
        }),
      );
    },
    customDishes: (userId, ids) => getCustomDishes(client, userId, ids),
    places: () => getPlaces(client),
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
}

export async function requestFavouritesDeps(): Promise<FavouritesDeps> {
  return supabaseFavouritesDeps(await createServerSupabaseClient());
}
