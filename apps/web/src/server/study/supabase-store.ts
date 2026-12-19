import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "../supabase/admin";
import type { AppEventRow, LastEvent } from "../events/log-event";
import type { StudyStore } from "./study";

/**
 * StudyStore over the `fh:study` tables. They have no policies and no grants for the browser roles, so `client` must
 * be the service-role client; every query here is limited to the one study id it is given.
 */
export function supabaseStudyStore(client: SupabaseClient): StudyStore {
  return {
    async createParticipant(): Promise<string> {
      const { data, error } = await client.from("study_participants").insert({}).select("study_id").single();
      if (error) throw new Error(`creating a study participant failed: ${error.message}`);
      return (data as { study_id: string }).study_id;
    },
    async hasParticipant(studyId: string): Promise<boolean> {
      const { data, error } = await client
        .from("study_participants")
        .select("study_id")
        .eq("study_id", studyId)
        .maybeSingle();
      if (error) throw new Error(`reading a study participant failed: ${error.message}`);
      return data !== null;
    },
    async deleteParticipant(studyId: string): Promise<void> {
      const { error } = await client.from("study_participants").delete().eq("study_id", studyId);
      if (error) throw new Error(`deleting a study participant failed: ${error.message}`);
    },
    events: {
      async lastEvent(studyId: string): Promise<LastEvent | null> {
        const { data, error } = await client
          .from("study_events")
          .select("session_id, server_ts")
          .eq("study_id", studyId)
          .order("server_ts", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (error) throw new Error(`reading the last study event failed: ${error.message}`);
        return data;
      },
      async insert(row: AppEventRow): Promise<void> {
        const { user_id: studyId, ...rest } = row;
        const { error } = await client.from("study_events").insert({ ...rest, study_id: studyId });
        if (error) throw new Error(`logging study event ${row.event_name} failed: ${error.message}`);
      },
    },
  };
}

/** The app's study store, on the service-role client. */
export function appStudyStore(): StudyStore {
  return supabaseStudyStore(createAdminClient());
}
