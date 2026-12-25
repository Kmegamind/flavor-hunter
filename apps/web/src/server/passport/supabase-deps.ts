import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { setMyTasteBadge } from "../badge/my-taste-badge";
import { SHOWN_DISH_SOURCE } from "../catalog/snapshot";
import { getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import { supabaseEligibilityDeps } from "../eligibility/supabase-deps";
import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { getPlaces } from "../places/places";
import { createServerSupabaseClient } from "../supabase/server";
import type { DishPlace, EatThisDeps } from "./eat-this";
import { supabaseMealLogStore } from "./meal-logs";

/**
 * Eat this dependencies on top of a Supabase client acting as the signed-in user: row level security limits meal
 * logs, stamps and events to the caller's own rows; the catalog and places tables are readable by every signed-in
 * user. Whether a dish may be eaten comes only from getEligibleDishes on the `eat_this` surface (AC-07-17).
 */
export function supabaseEatThisDeps(
  client: SupabaseClient,
  eligibility: EligibilityDeps = supabaseEligibilityDeps(client),
): EatThisDeps {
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
    async eligibleDish(userId, dishId) {
      const found = (await getEligibleDishes(userId, "eat_this", eligibility)).dishById.get(dishId);
      return found ? { dishId, countryCode: found.dish.countryCode, region: found.dish.region } : null;
    },
    async dishPlaces(ids) {
      // AC-11-49: a relabel_pending dish has no place here, so it never gets a stamp
      const { data, error } = await client
        .from("dishes")
        .select("dish_id, country_code, region")
        .eq("source", SHOWN_DISH_SOURCE)
        .in("dish_id", [...ids]);
      if (error) throw new Error(`reading dishes failed: ${error.message}`);
      return new Map(
        ((data ?? []) as { dish_id: string; country_code: string | null; region: string }[]).map(
          (r): [string, DishPlace] => [r.dish_id, { countryCode: r.country_code, region: r.region }],
        ),
      );
    },
    places: () => getPlaces(client),
    mealLogs: supabaseMealLogStore(client),
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
    async afterFirstBatch(userId) {
      const { data, error } = await client
        .from("swipe_batches")
        .select("id")
        .eq("user_id", userId)
        .not("completed_at", "is", null)
        .limit(1);
      if (error) throw new Error(`reading swipe batches failed: ${error.message}`);
      return (data ?? []).length > 0;
    },
    setMyTasteBadge: (userId) => setMyTasteBadge(client, userId),
  };
}

/** The dependencies for the current request (route handlers). */
export async function requestEatThisDeps(): Promise<EatThisDeps> {
  return supabaseEatThisDeps(await createServerSupabaseClient());
}
