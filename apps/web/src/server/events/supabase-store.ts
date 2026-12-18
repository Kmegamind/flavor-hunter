import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { AppEventRow, EventStore, LastEvent } from "./log-event";

/**
 * EventStore backed by public.app_events. Pass the signed-in user's server client
 * (createServerSupabaseClient), so row level security checks that the event's user_id is the caller.
 */
export function supabaseEventStore(client: SupabaseClient): EventStore {
  return {
    async lastEvent(userId: string): Promise<LastEvent | null> {
      const { data, error } = await client
        .from("app_events")
        .select("session_id, server_ts")
        .eq("user_id", userId)
        .order("server_ts", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`reading the last event failed: ${error.message}`);
      return data;
    },
    async insert(row: AppEventRow): Promise<void> {
      const { error } = await client.from("app_events").insert(row);
      if (error) throw new Error(`logging event ${row.event_name} failed: ${error.message}`);
    },
  };
}
