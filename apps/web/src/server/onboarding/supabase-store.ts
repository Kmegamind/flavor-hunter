import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { getCatalogSnapshot } from "../catalog/snapshot";
import { supabaseEventStore } from "../events/supabase-store";
import { supabaseProfileStore } from "../profile/profile-service";
import * as repo from "../repos/onboarding";
import type { FinishDeps } from "./finish";
import type { OnboardingEventStore, OnboardingStore } from "./flow";

/**
 * The onboarding stores backed by Supabase. Pass the signed-in user's server client (createServerSupabaseClient):
 * row level security limits every read and write to the caller's own rows (`profiles`, the onboarding tables of
 * issue #32 and `app_events`).
 */
export function supabaseOnboardingStore(client: SupabaseClient): OnboardingStore {
  async function updateProfile(userId: string, what: string, values: Record<string, unknown>): Promise<void> {
    const { error } = await client.from("profiles").update(values).eq("user_id", userId);
    if (error) throw new Error(`${what} failed: ${error.message}`);
  }

  return {
    async readProfile(userId) {
      const { data, error } = await client
        .from("profiles")
        .select("display_name, onboarding_step, onboarding_completed_at")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw new Error(`reading the profile failed: ${error.message}`);
      return data
        ? { displayName: data.display_name, step: data.onboarding_step, completedAt: data.onboarding_completed_at }
        : null;
    },
    setStep: (userId, step) => updateProfile(userId, "saving the onboarding step", { onboarding_step: step }),
    setDisplayName: (userId, name) => updateProfile(userId, "saving the first name", { display_name: name }),
    complete: (userId) =>
      updateProfile(userId, "finishing onboarding", { onboarding_completed_at: new Date().toISOString() }),
    getHomes: (userId) => repo.getHomes(client, userId),
    saveHomes: (userId, homes) => repo.saveHomes(client, userId, homes),
    getFavourites: (userId) => repo.getFavourites(client, userId),
    saveFavourites: (userId, favourites) => repo.saveFavourites(client, userId, favourites),
    getRules: (userId) => repo.getRules(client, userId),
    saveRules: (userId, rules) => repo.saveRules(client, userId, rules),
    getSkipTerms: (userId) => repo.getSkipTerms(client, userId),
    saveSkipTerms: (userId, terms) => repo.saveSkipTerms(client, userId, terms),
    getHeat: (userId) => repo.getHeat(client, userId),
    saveHeat: (userId, setting) => repo.saveHeat(client, userId, setting),
  };
}

export function supabaseOnboardingEvents(client: SupabaseClient): OnboardingEventStore {
  return {
    ...supabaseEventStore(client),
    async latestNamed(userId, names) {
      const { data, error } = await client
        .from("app_events")
        .select("event_name")
        .eq("user_id", userId)
        .in("event_name", [...names])
        .order("server_ts", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`reading onboarding events failed: ${error.message}`);
      return data?.event_name ?? null;
    },
  };
}

/**
 * The finish's stores (issue #62) for the signed-in user: onboarding answers, events, the profile store and the
 * shared catalog snapshot. `startedAt` reads the newest onboarding_started (for onboarding_completed.duration_ms).
 */
export function supabaseFinishDeps(client: SupabaseClient, userId: string): FinishDeps {
  return {
    store: supabaseOnboardingStore(client),
    events: supabaseEventStore(client),
    profile: supabaseProfileStore(client, userId),
    catalog: getCatalogSnapshot,
    async startedAt(user) {
      const { data, error } = await client
        .from("app_events")
        .select("server_ts")
        .eq("user_id", user)
        .eq("event_name", "onboarding_started")
        .order("server_ts", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`reading onboarding_started failed: ${error.message}`);
      return data?.server_ts ?? null;
    },
  };
}
