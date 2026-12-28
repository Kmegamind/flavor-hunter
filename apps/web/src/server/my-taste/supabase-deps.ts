import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { CARD_TAGS } from "../../features/my-taste/model";
import { clearMyTasteBadge, hasMyTasteBadge } from "../badge/my-taste-badge";
import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { getPassport } from "../passport/eat-this";
import { supabaseEatThisDeps } from "../passport/supabase-deps";
import { getPlaces } from "../places/places";
import { supabaseEligibilityDeps } from "../eligibility/supabase-deps";
import { favouriteCards } from "../favourites/favourites";
import { supabaseFavouritesDeps } from "../favourites/supabase-deps";
import { deleteFavouriteRow, getFavouriteRows, getHomes, insertFavouriteRow } from "../repos/onboarding";
import { createServerSupabaseClient } from "../supabase/server";
import { supabaseTasteRows } from "../taste/taste-input";
import { loadMyFavourites, type LoadMyFavouritesDeps, type MyFavouritesStore } from "./favourites";
import type { MyTasteDeps } from "./my-taste";
import type { TagActionDeps } from "./tag-actions";
import { loadTasteProfile, type TasteProfileDeps } from "./taste-profile";

/**
 * My Taste dependencies on a Supabase client acting as the signed-in user: row level security limits every user read
 * and write to the caller's own rows. The Passport is read through the same code as Eat this (getPassport), so the
 * level and counts here always match the Passport's.
 */
export function supabaseMyTasteDeps(client: SupabaseClient): MyTasteDeps {
  const events = supabaseEventStore(client);
  return {
    async profile(userId) {
      const { data, error } = await client
        .from("profiles")
        .select("display_name, onboarding_completed_at")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw new Error(`reading the profile failed: ${error.message}`);
      return data
        ? {
            displayName: (data.display_name as string | null) ?? null,
            onboardingCompletedAt: (data.onboarding_completed_at as string | null) ?? null,
          }
        : null;
    },
    homes: (userId) => getHomes(client, userId),
    async favourites(userId) {
      return (await loadMyFavourites(supabaseLoadMyFavouritesDeps(client), userId)).map((f) => ({ name: f.name }));
    },
    tasteProfile: (userId) => loadTasteProfile(supabaseTasteProfileDeps(client), userId),
    passport: (userId) => getPassport(supabaseEatThisDeps(client), userId),
    places: () => getPlaces(client),
    hasBadge: (userId) => hasMyTasteBadge(client, userId),
    clearBadge: (userId) => clearMyTasteBadge(client, userId),
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
}

/**
 * The user's `user_favourites` rows on a Supabase client acting as the signed-in user (issue 309, AC-05-42,
 * AC-05-43): one insert or one delete per write; row level security keeps them to the caller's own rows.
 */
export function supabaseMyFavouritesStore(client: SupabaseClient): MyFavouritesStore {
  return {
    getFavouriteRows: (userId) => getFavouriteRows(client, userId),
    insertFavouriteRow: (userId, position, favourite) => insertFavouriteRow(client, userId, position, favourite),
    deleteFavouriteRow: (userId, position, favourite) => deleteFavouriteRow(client, userId, position, favourite),
  };
}

/** The Favourites row and screen's read (AC-05-43): the rows, named from `dishes` or the user's own `custom_dishes`. */
export function supabaseLoadMyFavouritesDeps(client: SupabaseClient): LoadMyFavouritesDeps {
  const cards = supabaseFavouritesDeps(client);
  return {
    slots: (userId) => getFavouriteRows(client, userId),
    cards: (userId, favourites) => favouriteCards(cards, userId, favourites),
  };
}

/** The live hidden tags of the user (`user_hidden_tags` with no `undone_at`), oldest first. */
async function hiddenTagIds(client: SupabaseClient, userId: string): Promise<string[]> {
  const { data, error } = await client
    .from("user_hidden_tags")
    .select("tag_id")
    .eq("user_id", userId)
    .is("undone_at", null)
    .order("created_at");
  if (error) throw new Error(`reading the hidden tags failed: ${error.message}`);
  return ((data ?? []) as { tag_id: string }[]).map((r) => r.tag_id);
}

/**
 * Taste profile dependencies (issue 253, ./taste-profile.ts) on a Supabase client acting as the signed-in user: the
 * same taste rows Swipe and Today replay, the live hidden tags, the shared eligibility entry point and the places
 * table. Row level security limits every user read to the caller's own rows.
 */
export function supabaseTasteProfileDeps(client: SupabaseClient): TasteProfileDeps {
  return {
    tasteRows: supabaseTasteRows(client),
    hiddenTagIds: (userId) => hiddenTagIds(client, userId),
    eligibility: supabaseEligibilityDeps(client),
    places: () => getPlaces(client),
  };
}

/**
 * The identity card's tags (AC-05-01): the first CARD_TAGS visible Taste profile tags, the same as loadMyTaste puts
 * on the card. Eat this reads them on a level-up for the level toast's Share text (AC-06-15, AC-05-04).
 */
export function supabaseIdentityTags(client: SupabaseClient): (userId: string) => Promise<readonly string[]> {
  return async (userId) =>
    (await loadTasteProfile(supabaseTasteProfileDeps(client), userId)).tags.slice(0, CARD_TAGS).map((t) => t.name);
}

/** Postgres unique violation: the tag already has a live hidden row (user_hidden_tags_one_live_idx). */
const UNIQUE_VIOLATION = "23505";

/**
 * "Not right" and its Undo (issue 253, ./tag-actions.ts) on a Supabase client acting as the signed-in user. Hiding a
 * tag that is already hidden changes nothing (AC-12-20); Undo sets `undone_at` and keeps the row (PRD rule 4).
 */
export function supabaseTagActionDeps(client: SupabaseClient): TagActionDeps {
  const events = supabaseEventStore(client);
  return {
    sessionUserId: () => sessionUserId(client),
    async hide(userId, tagId) {
      const { error } = await client.from("user_hidden_tags").insert({ user_id: userId, tag_id: tagId });
      if (error && error.code !== UNIQUE_VIOLATION) throw new Error(`hiding the tag failed: ${error.message}`);
    },
    async unhide(userId, tagId) {
      const { data, error: readError } = await client
        .from("user_hidden_tags")
        .select("id, created_at")
        .eq("user_id", userId)
        .eq("tag_id", tagId)
        .is("undone_at", null);
      if (readError) throw new Error(`reading the hidden tag failed: ${readError.message}`);
      for (const row of (data ?? []) as { id: string; created_at: string }[]) {
        // Never before the row's own created_at (the database's clock may be ahead of this server's).
        const undoneAt = new Date(Math.max(Date.now(), Date.parse(row.created_at) + 1)).toISOString();
        const { error } = await client
          .from("user_hidden_tags")
          .update({ undone_at: undoneAt })
          .eq("user_id", userId)
          .eq("id", row.id)
          .is("undone_at", null);
        if (error) throw new Error(`unhiding the tag failed: ${error.message}`);
      }
    },
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
}

/** The tag action dependencies for the current request (route handlers). */
export async function requestTagActionDeps(): Promise<TagActionDeps> {
  return supabaseTagActionDeps(await createServerSupabaseClient());
}

/** The signed-in user's id from a verified session token, or null. */
export async function sessionUserId(client: SupabaseClient): Promise<string | null> {
  try {
    const { data } = await client.auth.getClaims();
    return typeof data?.claims?.sub === "string" ? data.claims.sub : null;
  } catch {
    return null;
  }
}

/**
 * An opaque per-user key for the browser's copy of My Taste (AC-05-25), so a cached card is only shown to the user it
 * belongs to. A one-way hash, so the user id itself never reaches the browser storage.
 */
export function cacheOwnerKey(userId: string): string {
  return createHash("sha256").update(`my-taste:${userId}`).digest("hex").slice(0, 24);
}
