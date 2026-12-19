import "server-only";

import { createServerSupabaseClient } from "../supabase/server";
import { supabaseTodayPicksDeps } from "../today/supabase-deps";
import type { CardSignalDeps } from "./card-signals";
import { recordSignal, undoSignal } from "./signals";

/**
 * Card signal dependencies for the current request, on a Supabase client acting as the signed-in user (row level
 * security limits every read and write to the caller's own rows). Eligibility, the Today session store (with its
 * #75 re-check) and the user context are the Today picks' own, so the Not for me replacement is built the same way.
 */
export async function requestCardSignalDeps(): Promise<CardSignalDeps> {
  const client = await createServerSupabaseClient();
  const today = supabaseTodayPicksDeps(client);
  return {
    eligibility: today.eligibility,
    sessions: today.sessions,
    userContext: today.userContext,
    events: today.events,
    signals: {
      record: (userId, input) => recordSignal(client, userId, input),
      undo: (userId, signalId) => undoSignal(client, userId, signalId),
    },
  };
}
