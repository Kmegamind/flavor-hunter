import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { getCatalogSnapshot, type CatalogSnapshot } from "../../catalog/snapshot";
import { getEligibleDishes } from "../../eligibility/service";
import { supabaseEligibilityDeps } from "../../eligibility/supabase-deps";
import { logEvent } from "../../events/log-event";
import { supabaseEventStore } from "../../events/supabase-store";
import { getPlaces } from "../../places/places";
import { createServerSupabaseClient } from "../../supabase/server";
import { DEEPSEEK_API_KEY_VAR } from "../config";
import { withAiCallEvent } from "../lookup/lookup";
import { runAiCall } from "../run";
import { supabaseAiDeps } from "../supabase-deps";
import type { RecipeDeps } from "./recipe";

/**
 * Recipe dependencies on a Supabase client acting as the signed-in user (row level security limits every user read
 * and write to the caller's own rows). Which dish may get a recipe comes from getEligibleDishes alone (AC-07-17); the
 * recipe is a step on from a Today card, so it uses the `today` surface.
 */
export function supabaseRecipeDeps(
  client: SupabaseClient,
  catalog: () => Promise<CatalogSnapshot> = getCatalogSnapshot,
  env: Record<string, string | undefined> = process.env,
): RecipeDeps {
  const eligibility = supabaseEligibilityDeps(client, catalog);
  const store = supabaseEventStore(client);
  const writeEvent: RecipeDeps["logEvent"] = async (userId, eventName, props) => {
    await logEvent(store, { userId, eventName, props });
  };
  const ai = supabaseAiDeps(client);
  return {
    userId: () => eligibility.sessionUserId(),
    async eligibleDish(userId, dishId) {
      const eligible = await getEligibleDishes(userId, "today", eligibility);
      const found = eligible.dishById.get(dishId);
      return found ? { dish: found.dish, rules: eligible.rules } : null;
    },
    places: () => getPlaces(client),
    // Only whether a key is set; its value is read by runAiCall alone.
    configured: () => !!env[DEEPSEEK_API_KEY_VAR]?.trim(),
    ai: (request) => runAiCall(request, { ...ai, log: withAiCallEvent(ai.log, writeEvent) }),
    logEvent: writeEvent,
  };
}

export async function requestRecipeDeps(): Promise<RecipeDeps> {
  return supabaseRecipeDeps(await createServerSupabaseClient());
}
