import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { SHOWN_DISH_SOURCE } from "../catalog/snapshot";
import { supabaseEligibilityDeps } from "../eligibility/supabase-deps";
import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { getPlaces } from "../places/places";
import { listSignals } from "../signals/signals";
import { getPassport } from "./eat-this";
import type { PassportViewDeps } from "./passport-view";
import { supabaseEatThisDeps } from "./supabase-deps";

/**
 * Passport screen dependencies on a Supabase client acting as the signed-in user (issue #91): row level security
 * limits stamps, signals and events to the caller's own rows; the catalog and places tables are readable by every
 * signed-in user. The stamps are read through getPassport, the same code as Eat this and the identity card, and the
 * Want to try dishes through getEligibleDishes (src/server/passport/passport-view.ts).
 */
export function supabasePassportViewDeps(client: SupabaseClient): PassportViewDeps {
  const events = supabaseEventStore(client);
  return {
    passport: (userId) => getPassport(supabaseEatThisDeps(client), userId),
    async dishNames(dishIds) {
      if (dishIds.length === 0) return new Map();
      // History, like Recently eaten: named from the catalog, not re-filtered by the user's current rules.
      const { data, error } = await client
        .from("dishes")
        .select("dish_id, canonical_name")
        .eq("source", SHOWN_DISH_SOURCE) // AC-11-49: never names a relabel_pending dish
        .in("dish_id", [...dishIds]);
      if (error) throw new Error(`reading dishes failed: ${error.message}`);
      return new Map((data ?? []).map((r) => [r.dish_id as string, r.canonical_name as string]));
    },
    places: () => getPlaces(client),
    signals: (userId) => listSignals(client, userId, { kinds: ["positive", "negative"] }),
    eligibility: supabaseEligibilityDeps(client),
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
}
