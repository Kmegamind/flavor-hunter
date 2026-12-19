import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { type AccountView, accountOf, type SettingsDeps } from "./settings";

/** The signed-in user's saved display name (null when none is set). */
export async function readDisplayName(client: SupabaseClient, userId: string): Promise<string | null> {
  const { data, error } = await client.from("profiles").select("display_name").eq("user_id", userId).maybeSingle();
  if (error) throw new Error(`reading the display name failed: ${error.message}`);
  return (data?.display_name as string | null | undefined) ?? null;
}

/** The Account rows of the signed-in user, from Supabase Auth (verified with the Auth server), or null when signed out. */
export async function readAccount(client: SupabaseClient): Promise<AccountView | null> {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) return null;
  return accountOf(data.user);
}

/** Settings dependencies on the signed-in user's own Supabase client (row level security applies to every write). */
export function supabaseSettingsDeps(client: SupabaseClient): SettingsDeps {
  const events = supabaseEventStore(client);
  return {
    async setDisplayName(userId, name) {
      const { error } = await client.from("profiles").update({ display_name: name }).eq("user_id", userId);
      if (error) throw new Error(`saving the display name failed: ${error.message}`);
    },
    async logEvent(userId, eventName) {
      await logEvent(events, { userId, eventName });
    },
    async signOut() {
      // This device only: signing out on a phone does not end the session on the user's laptop.
      const { error } = await client.auth.signOut({ scope: "local" });
      if (error) throw new Error(error.message);
    },
  };
}
