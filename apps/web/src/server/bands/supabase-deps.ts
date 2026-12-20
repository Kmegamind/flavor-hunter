import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { latestProfileSnapshots } from "../repos/onboarding";
import type { ComfortZoneDeps, StoredBandSnapshot } from "./comfort-zone";

/**
 * Comfort-zone dependencies on a Supabase client acting as the signed-in user: row level security limits every read
 * to the caller's own snapshots and events. The last My Taste visit is the user's newest `my_taste_opened` event
 * (app_events, written by openMyTaste); its raw timestamp is kept, so the snapshot comparison keeps full precision.
 */
export function supabaseComfortZoneDeps(client: SupabaseClient): ComfortZoneDeps {
  const events = supabaseEventStore(client);
  return {
    latestSnapshots: (userId, limit) => latestProfileSnapshots(client, userId, limit),
    async snapshotAtOrBefore(userId, at) {
      const { data, error } = await client
        .from("taste_profile_snapshots")
        .select("id, trigger, snapshot, created_at")
        .eq("user_id", userId)
        .lte("created_at", at)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`reading the profile snapshot seen last failed: ${error.message}`);
      if (!data) return null;
      const row: StoredBandSnapshot = {
        id: data.id as string,
        trigger: data.trigger as string,
        snapshot: data.snapshot as StoredBandSnapshot["snapshot"],
        createdAt: new Date(data.created_at as string).toISOString(),
      };
      return row;
    },
    async lastMyTasteOpenedAt(userId) {
      const { data, error } = await client
        .from("app_events")
        .select("server_ts")
        .eq("user_id", userId)
        .eq("event_name", "my_taste_opened")
        .order("server_ts", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`reading the last My Taste visit failed: ${error.message}`);
      return (data?.server_ts as string | undefined) ?? null;
    },
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
}
