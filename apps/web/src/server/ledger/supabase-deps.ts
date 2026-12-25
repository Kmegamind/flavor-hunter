import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { SHOWN_DISH_SOURCE } from "../catalog/snapshot";
import { supabaseEligibilityDeps } from "../eligibility/supabase-deps";
import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { sessionUserId } from "../my-taste/supabase-deps";
import { getPlaces } from "../places/places";
import { listSignals } from "../signals/signals";
import { createServerSupabaseClient } from "../supabase/server";
import type { LedgerActionDeps } from "./actions";
import type { LedgerDeps, LedgerDish } from "./ledger";

/**
 * Ledger dependencies on a Supabase client acting as the signed-in user: row level security limits signals and events
 * to the caller's own rows; the catalog and places tables are readable by every signed-in user. Signals come from the
 * shared signals module, dishes straight from the catalog table (history: no eligibility filter, see ./ledger.ts);
 * the row action cards only from getEligibleDishes.
 */
export function supabaseLedgerDeps(client: SupabaseClient): LedgerDeps {
  const events = supabaseEventStore(client);
  return {
    signals: (userId) => listSignals(client, userId),
    async dishes(ids) {
      const { data, error } = await client
        .from("dishes")
        .select("dish_id, canonical_name, country_code, region")
        .eq("source", SHOWN_DISH_SOURCE) // AC-11-49: a signal on a relabel_pending dish gives no row
        .in("dish_id", [...ids]);
      if (error) throw new Error(`reading dishes failed: ${error.message}`);
      return new Map(
        ((data ?? []) as { dish_id: string; canonical_name: string; country_code: string | null; region: string }[]).map(
          (r): [string, LedgerDish] => [r.dish_id, { name: r.canonical_name, countryCode: r.country_code, region: r.region }],
        ),
      );
    },
    places: () => getPlaces(client),
    eligibility: supabaseEligibilityDeps(client),
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
}

/**
 * Ledger row action dependencies (issue 103, ./actions.ts) on a Supabase client acting as the signed-in user. Row
 * level security limits every read and change to the caller's own signals; the app may change `undone_at` alone.
 * Undo is stamped with the database clock (trigger `user_signals_stamp_undo`); restore clears it only on signals undone
 * at or after `since`, so an old undo is never reversed.
 */
export function supabaseLedgerActionDeps(client: SupabaseClient): LedgerActionDeps {
  const events = supabaseEventStore(client);
  return {
    sessionUserId: () => sessionUserId(client),
    signals: (userId) => listSignals(client, userId, { kinds: ["positive", "negative"] }),
    async undoSignals(userId, ids) {
      if (ids.length === 0) return [];
      const { data, error } = await client
        .from("user_signals")
        .update({ undone_at: new Date().toISOString() })
        .eq("user_id", userId)
        .in("id", [...ids])
        .is("undone_at", null)
        .select("id");
      if (error) throw new Error(`undoing signals failed: ${error.message}`);
      return ((data ?? []) as { id: string }[]).map((r) => r.id);
    },
    async restoreSignals(userId, ids, since) {
      const { data, error } = await client
        .from("user_signals")
        .update({ undone_at: null })
        .eq("user_id", userId)
        .in("id", [...ids])
        .gte("undone_at", since.toISOString())
        .select("id");
      if (error) throw new Error(`restoring signals failed: ${error.message}`);
      return ((data ?? []) as { id: string }[]).map((r) => r.id);
    },
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
}

/** The action dependencies for the current request (route handlers). */
export async function requestLedgerActionDeps(): Promise<LedgerActionDeps> {
  return supabaseLedgerActionDeps(await createServerSupabaseClient());
}
