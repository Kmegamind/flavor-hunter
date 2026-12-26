import "server-only";

import { createServerSupabaseClient } from "../supabase/server";
import { supabaseTodayPicksDeps } from "../today/supabase-deps";
import { supabaseSwapStore, type SwapDeps } from "./swaps";

/**
 * Swap dependencies for the current request, on a Supabase client acting as the signed-in user (row level security
 * limits every read and write to the caller's own rows). Eligibility, the Today session store (with its #75
 * re-check), the user context and the taste rows are the Today picks' own.
 */
export async function requestSwapDeps(): Promise<SwapDeps> {
  const client = await createServerSupabaseClient();
  const today = supabaseTodayPicksDeps(client);
  return {
    eligibility: today.eligibility,
    sessions: today.sessions,
    userContext: today.userContext,
    events: today.events,
    swaps: supabaseSwapStore(client),
    // Issue 286: the rows the taste model replays, as on Today.
    tasteRows: today.tasteRows,
  };
}
