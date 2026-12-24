import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { EngineConfig } from "../../engine/profile/config";
import { buildProfile } from "../../engine/profile/profile";
import type { ProfileInput, ProfileSignal, ProfileSnapshot, RegionPriorRow } from "../../engine/profile/types";
import type { FlavourVector } from "../../engine/types";
import {
  getCustomDishes,
  getFavourites,
  getHeat,
  getHomes,
  heatFromRow,
  latestProfileSnapshots,
  saveProfileSnapshot,
  type Favourite,
  type SnapshotTrigger,
  type StoredHeat,
  type StoredSnapshot,
} from "../repos/onboarding";
import { listSignals } from "../signals/signals";

/**
 * The profile service (issue #51): the glue between the user's stored answers and signals and the profile engine
 * (src/engine/profile/). It loads homes, favourites, heat and signals, replays them with `buildProfile`, and stores
 * the result as a `taste_profile_snapshots` row, handing back the previous snapshot for My Taste's "Changed".
 * Used by onboarding finish (AC-01-21), Today, Swipe, feedback and My Taste.
 *
 * The profile is always rebuilt from history, never edited in place, so undo is exact (PRD rule 4, AC-04-15): an
 * undone signal is simply not replayed.
 *
 * Usage in a route handler or server action (the signed-in user's client; RLS limits it to their own rows):
 *
 *   const store = supabaseProfileStore(await createServerSupabaseClient(), user.id);
 *   const { current, previous } = await rebuildProfile(store, await getCatalogSnapshot(), "swipe");
 */

/** The slice of the catalog snapshot (src/server/catalog/snapshot.ts) the profile needs. */
export interface ProfileCatalog {
  readonly engineConfig: EngineConfig;
  readonly dishById: ReadonlyMap<string, { readonly flavour: FlavourVector }>;
  readonly regionPriors: readonly RegionPriorRow[];
}

/** One user's stored inputs to the profile. */
export interface ProfileUserData {
  /** Cuisine regions of the user's homes (`places.cuisine_region`), in home order, without repeats. */
  readonly homeRegions: readonly string[];
  /**
   * The user's home countries (`user_homes.place_code`), in `position` order (AC-12-01): built on every read,
   * `user_homes` is the only stored copy. Optional so in-memory stores written before issue 247 still type-check; the
   * Supabase store always sets it.
   */
  readonly homeCountries?: readonly string[];
  /** The onboarding favourites, in position order. */
  readonly favourites: readonly Favourite[];
  /** Flavour of each custom dish used as a favourite, by custom dish id. */
  readonly customFlavours: ReadonlyMap<string, FlavourVector>;
  /** Null if the user has not answered the heat step. */
  readonly heat: StoredHeat | null;
  readonly signals: readonly ProfileSignal[];
}

/** Where the service reads and writes one user's data: Supabase in the app, memory in unit tests. */
export interface ProfileStore {
  /** `includeUndone`: also return undone signals (needed to replay `asOf` an earlier time). */
  loadUserData(options: { readonly includeUndone: boolean }): Promise<ProfileUserData>;
  /** Newest first. */
  latestSnapshots(limit: number): Promise<StoredSnapshot[]>;
  saveSnapshot(snapshot: ProfileSnapshot, trigger: SnapshotTrigger): Promise<StoredSnapshot>;
}

export interface BuildOptions {
  /** Replay only what was known at this instant (ISO 8601), e.g. the profile behind picks shown then (AC-04-12). */
  readonly asOf?: string;
}

/** The engine's input from stored data and the catalog (pure). */
export function profileInputFrom(data: ProfileUserData, catalog: ProfileCatalog, options: BuildOptions = {}): ProfileInput {
  // No heat answer reads as the strictest setting, the same way the eligibility rules read it (fails closed).
  const heat = data.heat ?? heatFromRow(null);
  const favourites = data.favourites.map((f) => ("dishId" in f ? f.dishId : f.customDishId));
  const flavours = new Map<string, FlavourVector>();
  for (const id of [...favourites, ...data.signals.map((s) => s.dishId)]) {
    // A dish that has left the catalog has no flavour: the engine lists it under `skipped` and moves on.
    const vector = data.customFlavours.get(id) ?? catalog.dishById.get(id)?.flavour;
    if (vector) flavours.set(id, vector);
  }
  return {
    homeRegions: data.homeRegions,
    regionPriors: catalog.regionPriors,
    heat: heat.heat,
    heatChangedAt: heat.heatChangedAt,
    favourites,
    signals: data.signals,
    flavours,
    ...(options.asOf !== undefined ? { asOf: options.asOf } : {}),
  };
}

/** Load the user's data and replay it into a profile. Stores nothing. */
export async function buildUserProfile(
  store: ProfileStore,
  catalog: ProfileCatalog,
  options: BuildOptions = {},
): Promise<ProfileSnapshot> {
  // Undone signals only matter when replaying an earlier moment: the undo may have come after it.
  const data = await store.loadUserData({ includeUndone: options.asOf !== undefined });
  return buildProfile(profileInputFrom(data, catalog, options), catalog.engineConfig);
}

/** The newest stored snapshot and the one before it (My Taste: current bands and "Changed"). */
export interface ProfileState {
  readonly current: StoredSnapshot | null;
  readonly previous: StoredSnapshot | null;
}

/** The stored profile, without rebuilding it. */
export async function readProfile(store: ProfileStore): Promise<ProfileState> {
  const [current = null, previous = null] = await store.latestSnapshots(2);
  return { current, previous };
}

/** Rebuild the profile from everything stored now, store it as a snapshot, and return it with the previous one. */
export async function rebuildProfile(
  store: ProfileStore,
  catalog: ProfileCatalog,
  trigger: SnapshotTrigger,
): Promise<{ readonly current: StoredSnapshot; readonly previous: StoredSnapshot | null }> {
  const [previous = null] = await store.latestSnapshots(1);
  const snapshot = await buildUserProfile(store, catalog);
  const current = await store.saveSnapshot(snapshot, trigger);
  return { current, previous };
}

// ---------------------------------------------------------------------------------------------------------------
// Supabase store

/** Cuisine regions of `placeCodes` from the `places` catalog table, in the given order, without repeats or nulls. */
async function cuisineRegions(client: SupabaseClient, placeCodes: readonly string[]): Promise<string[]> {
  if (placeCodes.length === 0) return [];
  const { data, error } = await client.from("places").select("iso2, cuisine_region").in("iso2", [...placeCodes]);
  if (error) throw new Error(`reading home regions failed: ${error.message}`);
  const byCode = new Map((data ?? []).map((r) => [r.iso2 as string, r.cuisine_region as string | null]));
  const regions = placeCodes.map((code) => byCode.get(code)).filter((r): r is string => typeof r === "string" && r !== "");
  return [...new Set(regions)];
}

/**
 * The store for one user in Supabase. Pass the signed-in user's server client (createServerSupabaseClient): row level
 * security limits every read and write to the caller's own rows.
 */
export function supabaseProfileStore(client: SupabaseClient, userId: string): ProfileStore {
  return {
    async loadUserData({ includeUndone }) {
      const [homes, favourites, heat, signals] = await Promise.all([
        getHomes(client, userId),
        getFavourites(client, userId),
        getHeat(client, userId),
        listSignals(client, userId, { includeUndone }),
      ]);
      const customIds = favourites.flatMap((f) => ("customDishId" in f ? [f.customDishId] : []));
      const [homeRegions, customDishes] = await Promise.all([
        cuisineRegions(client, homes),
        getCustomDishes(client, userId, customIds),
      ]);
      return {
        homeRegions,
        homeCountries: homes,
        favourites,
        customFlavours: new Map(customDishes.map((d) => [d.id, d.flavour])),
        heat,
        signals,
      };
    },
    latestSnapshots: (limit) => latestProfileSnapshots(client, userId, limit),
    saveSnapshot: (snapshot, trigger) => saveProfileSnapshot(client, userId, snapshot, trigger),
  };
}
