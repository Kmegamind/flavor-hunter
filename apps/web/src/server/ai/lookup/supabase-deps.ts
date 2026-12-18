import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { logEvent } from "../../events/log-event";
import { supabaseEventStore } from "../../events/supabase-store";
import { createCustomDish } from "../../repos/onboarding";
import { supabaseSearchDeps } from "../../search/supabase-deps";
import { createServerSupabaseClient } from "../../supabase/server";
import { runAiCall } from "../run";
import { supabaseAiDeps } from "../supabase-deps";
import { withAiCallEvent, type LookupDeps } from "./lookup";

/**
 * Lookup dependencies on top of a Supabase client acting as the signed-in user: row level security limits every
 * read and write to the caller's own rows, so a custom dish is stored for its owner only (AC-08-08).
 */
export function supabaseLookupDeps(client: SupabaseClient): LookupDeps {
  const search = supabaseSearchDeps(client);
  const store = supabaseEventStore(client);
  const writeEvent: LookupDeps["logEvent"] = async (userId, eventName, props) => {
    await logEvent(store, { userId, eventName, props });
  };
  const ai = supabaseAiDeps(client);
  return {
    userId: search.userId,
    homes: search.homes,
    dishIndex: search.dishIndex,
    places: search.places,
    ai: (request) => runAiCall(request, { getSession: ai.getSession, log: withAiCallEvent(ai.log, writeEvent) }),
    saveCustomDish: (userId, input) => createCustomDish(client, userId, input),
    logEvent: writeEvent,
  };
}

export async function requestLookupDeps(): Promise<LookupDeps> {
  return supabaseLookupDeps(await createServerSupabaseClient());
}
