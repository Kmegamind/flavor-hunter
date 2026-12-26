import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

/** The visits that mark a new stamp seen (AC-06-05): opening My Taste or the full Passport. */
export const STAMPS_SEEN_EVENTS = ["my_taste_opened", "passport_opened"] as const;

/**
 * When the user last saw their stamps (AC-06-05, coordinator default 2026-12-26): the newest `my_taste_opened` or
 * `passport_opened` event (app_events; row level security limits the read to the caller's own rows), or null if they
 * never opened either. Read before the current visit is logged, so a stamp earned since then rings once, on whichever
 * screen is opened first. The comfort zone keeps its own My Taste-only read (AC-05-07). Throws when the read fails.
 */
export async function lastStampsSeenAt(client: SupabaseClient, userId: string): Promise<string | null> {
  const { data, error } = await client
    .from("app_events")
    .select("server_ts")
    .eq("user_id", userId)
    .in("event_name", [...STAMPS_SEEN_EVENTS])
    .order("server_ts", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`reading the last stamps visit failed: ${error.message}`);
  return (data?.server_ts as string | undefined) ?? null;
}
