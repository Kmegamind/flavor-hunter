import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { clearMyTasteBadge, hasMyTasteBadge } from "../badge/my-taste-badge";
import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { getPassport } from "../passport/eat-this";
import { supabaseEatThisDeps } from "../passport/supabase-deps";
import { getPlaces } from "../places/places";
import { getHomes, latestProfileSnapshots } from "../repos/onboarding";
import type { MyTasteDeps } from "./my-taste";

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
    async latestSnapshot(userId) {
      const [latest] = await latestProfileSnapshots(client, userId, 1);
      return latest?.snapshot ?? null;
    },
    passport: (userId) => getPassport(supabaseEatThisDeps(client), userId),
    places: () => getPlaces(client),
    hasBadge: (userId) => hasMyTasteBadge(client, userId),
    clearBadge: (userId) => clearMyTasteBadge(client, userId),
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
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
