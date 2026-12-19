import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { getCatalogSnapshot, type CatalogSnapshot } from "../../catalog/snapshot";
import { getEligibleDishes } from "../../eligibility/service";
import { supabaseEligibilityDeps } from "../../eligibility/supabase-deps";
import { logEvent } from "../../events/log-event";
import { supabaseEventStore } from "../../events/supabase-store";
import { getPlaces } from "../../places/places";
import { createServerSupabaseClient } from "../../supabase/server";
import { supabaseTodayUserContext } from "../../today/supabase-deps";
import { withAiCallEvent } from "../lookup/lookup";
import { runAiCall } from "../run";
import { supabaseAiDeps } from "../supabase-deps";
import { runJudged, type ReasonsDeps } from "./reasons";

/**
 * Reasons dependencies on a Supabase client acting as the signed-in user: row level security limits every user read
 * and write (reason_reports, the Today user context, ai_calls) to the caller's own rows. Which dishes may get a
 * reason comes from getEligibleDishes alone (AC-07-17).
 */
export function supabaseReasonsDeps(
  client: SupabaseClient,
  catalog: () => Promise<CatalogSnapshot> = getCatalogSnapshot,
): ReasonsDeps {
  const eligibility = supabaseEligibilityDeps(client, catalog);
  const store = supabaseEventStore(client);
  const writeEvent: ReasonsDeps["logEvent"] = async (userId, eventName, props) => {
    await logEvent(store, { userId, eventName, props });
  };
  const ai = supabaseAiDeps(client);
  return {
    userId: () => eligibility.sessionUserId(),
    async eligibleDishes(userId) {
      const eligible = await getEligibleDishes(userId, "today", eligibility);
      return new Map([...eligible.dishById].map(([id, e]) => [id, e.dish]));
    },
    userContext: supabaseTodayUserContext(client, catalog),
    places: () => getPlaces(client),
    async reported(userId) {
      const { data, error } = await client.from("reason_reports").select("dish_id, text").eq("user_id", userId);
      if (error) throw new Error(`reading reason reports failed: ${error.message}`);
      return (data ?? []).map((r) => ({ dishId: r.dish_id as string, text: r.text as string }));
    },
    ai: (request, judge) =>
      runJudged((log) => runAiCall(request, { ...ai, log }), withAiCallEvent(ai.log, writeEvent), judge),
    async saveReport(userId, report) {
      const { error } = await client
        .from("reason_reports")
        .insert({ user_id: userId, dish_id: report.dishId, text: report.text });
      if (error) throw new Error(`storing the reason report failed: ${error.message}`);
    },
    logEvent: writeEvent,
  };
}

export async function requestReasonsDeps(): Promise<ReasonsDeps> {
  return supabaseReasonsDeps(await createServerSupabaseClient());
}
