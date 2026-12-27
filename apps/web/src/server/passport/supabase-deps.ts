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
import type { DishPlace, EatThisDeps, WantToEatLink } from "./eat-this";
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
    wantToEat: supabaseWantToEatLink(client),
  };
}

/**
 * Eat this and the Want to eat list (AC-02-23, AC-02-24, AC-11-58). The live row is ended at the meal's own time
 * (`removed_at` = the meal log's `eaten_at`, never before the row's `created_at`), so the meal's Undo finds exactly
 * the row it took off: a `move` of the version removed at that instant. A restore clears both columns on that row,
 * and only when no other row of the version is live (one live row per version).
 */
export function supabaseWantToEatLink(client: SupabaseClient): WantToEatLink {
  return {
    async takeOff(userId, versionId, meal) {
      const { data, error } = await client
        .from("user_dish_lists")
        .select("id, created_at")
        .eq("user_id", userId)
        .eq("version_id", versionId)
        .eq("list", "want_to_eat")
        .is("removed_at", null);
      if (error) throw new Error(`reading the Want to eat row failed: ${error.message}`);
      for (const row of (data ?? []) as { id: string; created_at: string }[]) {
        const removedAt = new Date(Math.max(Date.parse(meal.eatenAt), Date.parse(row.created_at) + 1)).toISOString();
        const { error: endError } = await client
          .from("user_dish_lists")
          .update({ removed_at: removedAt, removal_reason: "move" })
          .eq("user_id", userId)
          .eq("id", row.id)
          .is("removed_at", null);
        if (endError) throw new Error(`taking the dish off Want to eat failed: ${endError.message}`);
      }
    },
    async restore(userId, versionId, mealLogId) {
      const { data: meal, error: mealError } = await client
        .from("meal_logs")
        .select("eaten_at")
        .eq("user_id", userId)
        .eq("id", mealLogId)
        .maybeSingle();
      if (mealError) throw new Error(`reading the meal log failed: ${mealError.message}`);
      if (!meal) return;
      const at = Date.parse((meal as { eaten_at: string }).eaten_at);
      const { data: live, error: liveError } = await client
        .from("user_dish_lists")
        .select("id")
        .eq("user_id", userId)
        .eq("version_id", versionId)
        .is("removed_at", null)
        .limit(1);
      if (liveError) throw new Error(`reading the dish's list row failed: ${liveError.message}`);
      if ((live ?? []).length > 0) return;
      const { data: moved, error } = await client
        .from("user_dish_lists")
        .select("id")
        .eq("user_id", userId)
        .eq("version_id", versionId)
        .eq("list", "want_to_eat")
        .eq("removal_reason", "move")
        .gte("removed_at", new Date(at).toISOString())
        .lt("removed_at", new Date(at + 1).toISOString())
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) throw new Error(`reading the moved Want to eat row failed: ${error.message}`);
      const row = (moved ?? [])[0] as { id: string } | undefined;
      if (!row) return;
      const { error: restoreError } = await client
        .from("user_dish_lists")
        .update({ removed_at: null, removal_reason: null })
        .eq("user_id", userId)
        .eq("id", row.id)
        .eq("removal_reason", "move");
      if (restoreError) throw new Error(`putting the dish back on Want to eat failed: ${restoreError.message}`);
    },
  };
}

/** The dependencies for the current request (route handlers). */
export async function requestEatThisDeps(): Promise<EatThisDeps> {
  return supabaseEatThisDeps(await createServerSupabaseClient());
}
