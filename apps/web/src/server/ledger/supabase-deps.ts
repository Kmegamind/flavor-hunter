import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { getPlaces } from "../places/places";
import { listSignals } from "../signals/signals";
import type { LedgerDeps, LedgerDish } from "./ledger";

/**
 * Ledger dependencies on a Supabase client acting as the signed-in user: row level security limits signals and events
 * to the caller's own rows; the catalog and places tables are readable by every signed-in user. Signals come from the
 * shared signals module, dishes straight from the catalog table (history: no eligibility filter, see ./ledger.ts).
 */
export function supabaseLedgerDeps(client: SupabaseClient): LedgerDeps {
  const events = supabaseEventStore(client);
  return {
    signals: (userId) => listSignals(client, userId),
    async dishes(ids) {
      const { data, error } = await client
        .from("dishes")
        .select("dish_id, canonical_name, country_code, region")
        .in("dish_id", [...ids]);
      if (error) throw new Error(`reading dishes failed: ${error.message}`);
      return new Map(
        ((data ?? []) as { dish_id: string; canonical_name: string; country_code: string | null; region: string }[]).map(
          (r): [string, LedgerDish] => [r.dish_id, { name: r.canonical_name, countryCode: r.country_code, region: r.region }],
        ),
      );
    },
    places: () => getPlaces(client),
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
}
