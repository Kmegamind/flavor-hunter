import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { TodayHome } from "../../engine/today/rank-today";
import type { Dish } from "../../engine/types";
import { getCatalogSnapshot, type CatalogSnapshot } from "../catalog/snapshot";
import { todayRecheck } from "../eligibility/recheck";
import { supabaseEligibilityDeps } from "../eligibility/supabase-deps";
import { supabaseEventStore } from "../events/supabase-store";
import { getFavourites, getHomes, latestProfileSnapshots } from "../repos/onboarding";
import { listSignals } from "../signals/signals";
import { createServerSupabaseClient } from "../supabase/server";
import { supabaseTasteRows } from "../taste/taste-input";
import type { TodayPicksDeps, TodayUserContext } from "./picks";
import { supabaseTodaySessionStore } from "./sessions";

/**
 * Today picks dependencies on a Supabase client acting as the signed-in user: row level security limits every user
 * read and write to the caller's own rows. The catalog snapshot is used only to look up the dishes in the user's
 * history (for the context tags); which dishes may be picked comes from getEligibleDishes alone.
 */

async function homesOf(client: SupabaseClient, userId: string): Promise<TodayHome[]> {
  const codes = await getHomes(client, userId);
  if (codes.length === 0) return [];
  const { data, error } = await client.from("places").select("iso2, cuisine_region").in("iso2", codes);
  if (error) throw new Error(`reading home places failed: ${error.message}`);
  const regionByCode = new Map((data ?? []).map((r) => [r.iso2 as string, (r.cuisine_region as string | null) || null]));
  return codes.map((countryCode) => ({ countryCode, cuisineRegion: regionByCode.get(countryCode) ?? null }));
}

async function eatenDishIds(client: SupabaseClient, userId: string): Promise<string[]> {
  const { data, error } = await client.from("meal_logs").select("dish_id").eq("user_id", userId).is("undone_at", null);
  if (error) throw new Error(`reading meal logs failed: ${error.message}`);
  return (data ?? []).map((r) => r.dish_id as string);
}

async function hasAppliedSwipeBatch(client: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await client
    .from("swipe_batches")
    .select("id")
    .eq("user_id", userId)
    .not("completed_at", "is", null)
    .limit(1);
  if (error) throw new Error(`reading swipe batches failed: ${error.message}`);
  return (data ?? []).length > 0;
}

export function supabaseTodayUserContext(
  client: SupabaseClient,
  catalog: () => Promise<CatalogSnapshot>,
): (userId: string) => Promise<TodayUserContext> {
  return async (userId) => {
    const [homes, favourites, snapshots, signals, eaten, afterFirstBatch, snapshot] = await Promise.all([
      homesOf(client, userId),
      getFavourites(client, userId),
      latestProfileSnapshots(client, userId, 1),
      listSignals(client, userId, { kinds: ["positive", "neutral"] }),
      eatenDishIds(client, userId),
      hasAppliedSwipeBatch(client, userId),
      catalog(),
    ]);
    // Custom (looked-up) dishes are not in the snapshot and are left out of the history.
    const dishes = (ids: readonly string[]): Dish[] =>
      ids.map((id) => snapshot.dishById.get(id)).filter((d): d is Dish => d !== undefined);
    const favouriteIds = favourites.flatMap((f) => ("dishId" in f ? [f.dishId] : []));
    // Loved: onboarding favourites and "Loved it" feedback. Liked: Want to try (swipe right, Save), It was fine.
    const loved = [...favouriteIds, ...signals.filter((s) => s.kind === "positive" && s.source === "feedback").map((s) => s.dishId)];
    const liked = signals.filter((s) => s.kind === "neutral" || s.source !== "feedback").map((s) => s.dishId);
    return {
      homes,
      favourites: favouriteIds,
      profile: snapshots[0]?.snapshot ?? null,
      profileSnapshotId: snapshots[0]?.id ?? null,
      history: { homes, eaten: dishes(eaten), loved: dishes(loved), liked: dishes(liked) },
      afterFirstBatch,
    };
  };
}

export function supabaseTodayPicksDeps(
  client: SupabaseClient,
  catalog: () => Promise<CatalogSnapshot> = getCatalogSnapshot,
): TodayPicksDeps {
  const eligibility = supabaseEligibilityDeps(client, catalog);
  const userContext = supabaseTodayUserContext(client, catalog);
  return {
    eligibility,
    sessions: supabaseTodaySessionStore(client, todayRecheck({ eligibility, userContext })),
    userContext,
    events: supabaseEventStore(client),
    tasteRows: supabaseTasteRows(client),
  };
}

/** The dependencies for the current request (route handlers). */
export async function requestTodayPicksDeps(): Promise<TodayPicksDeps> {
  return supabaseTodayPicksDeps(await createServerSupabaseClient());
}
