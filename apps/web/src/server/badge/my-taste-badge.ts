import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The My Taste tab's dot badge (AC-03-19, AC-05-24, AC-06-05), stored as public.profiles.my_taste_badge.
 * Set it when a new stamp is created or Picks Refreshed runs; clear it when the user opens My Taste.
 * Pass the signed-in user's server client: row level security limits every call to the caller's own profile,
 * so a call for another user's id changes and reads nothing.
 */

async function writeBadge(client: SupabaseClient, userId: string, on: boolean): Promise<void> {
  const { error } = await client.from("profiles").update({ my_taste_badge: on }).eq("user_id", userId);
  if (error) throw new Error(`${on ? "setting" : "clearing"} the My Taste badge failed: ${error.message}`);
}

/** Turn the badge on (idempotent). Does nothing if the user has no profile row yet. */
export function setMyTasteBadge(client: SupabaseClient, userId: string): Promise<void> {
  return writeBadge(client, userId, true);
}

/** Turn the badge off (idempotent). */
export function clearMyTasteBadge(client: SupabaseClient, userId: string): Promise<void> {
  return writeBadge(client, userId, false);
}

/** Whether the badge is on; false when the user has no profile row yet. */
export async function hasMyTasteBadge(client: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await client
    .from("profiles")
    .select("my_taste_badge")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`reading the My Taste badge failed: ${error.message}`);
  return data?.my_taste_badge === true;
}
