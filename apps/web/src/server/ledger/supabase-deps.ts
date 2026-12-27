import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { ProfileSignal, SignalSource } from "../../engine/profile/types";
import type { LedgerList } from "../../features/ledger/model";
import { SHOWN_DISH_SOURCE, tileHueFromRow } from "../catalog/snapshot";
import { supabaseTasteRows } from "../taste/taste-input";
import { myDishes, type MyDishEntry } from "./my-dishes";
import { supabaseEligibilityDeps } from "../eligibility/supabase-deps";
import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { sessionUserId } from "../my-taste/supabase-deps";
import { getPlaces } from "../places/places";
import { listSignals } from "../signals/signals";
import { createServerSupabaseClient } from "../supabase/server";
import type { LedgerActionDeps } from "./actions";
import type { LedgerDeps, LedgerDish } from "./ledger";

const SOURCE_OF_LIST_ROW: Readonly<Record<string, SignalSource>> = { swipe: "swipe", feedback: "feedback", card: "card", my_taste: "card" };

/**
 * The user's standing ledger entries: the old-scale signals, plus each live Not for me list row (`user_dish_lists`,
 * Don't show again since the shared scale, AC-04-08, AC-05-30) as a `negative` entry under the row's id. Not for me
 * is therefore read from the same rows the shared eligibility function reads (getUserRules: live `negative` card or
 * swipe signals, an old or new Swipe Nope included, and live Not for me list rows; AC-11-48, AC-07-13), so a dish
 * hidden for Not for me is always on the list and its Undo finds the row (AC-05-21).
 */
async function ledgerSignals(client: SupabaseClient, userId: string): Promise<ProfileSignal[]> {
  const [signals, { data, error }] = await Promise.all([
    listSignals(client, userId, { kinds: ["positive", "negative"] }),
    client
      .from("user_dish_lists")
      .select("id, list, version_id, source, created_at")
      .eq("user_id", userId)
      .is("removed_at", null),
  ]);
  if (error) throw new Error(`reading the dish lists failed: ${error.message}`);
  // Issue 253: every live list row, under the version id My dishes lists the dish by (./my-dishes.ts): Not for me as
  // `negative`, Liked and Want to eat as `positive`, so Remove and Undo take the row out with the old signals.
  const listed = ((data ?? []) as { id: string; list: string; version_id: string; source: string; created_at: string }[]).map(
    (r): ProfileSignal => ({
      id: r.id,
      kind: r.list === "not_for_me" ? "negative" : "positive",
      dishId: r.version_id,
      source: SOURCE_OF_LIST_ROW[r.source] ?? "card",
      createdAt: new Date(r.created_at).toISOString(),
      undoneAt: null,
    }),
  );
  return [...signals, ...listed];
}

/**
 * The My dishes lists of the user (issue 253, ./my-dishes.ts): the same taste rows Swipe and Today replay, read
 * through the one AC-11-48 reader. No catalog is loaded (see myDishes); names and places come from `dishes`.
 */
export function supabaseMyDishes(client: SupabaseClient): (userId: string) => Promise<Record<LedgerList, MyDishEntry[]>> {
  const rows = supabaseTasteRows(client);
  return async (userId) => myDishes(await rows(userId));
}

/**
 * Sets or clears a timestamp column on rows of one of the user's tables; the ids it changed. On a list row the Remove
 * also writes `removal_reason` 'remove' and the restore clears both columns in the same update (AC-11-58); a restore
 * puts back only rows its own Remove took off (an explicit Remove wins over every other writer).
 */
async function stamp(
  client: SupabaseClient,
  table: "user_signals" | "user_dish_lists",
  userId: string,
  ids: readonly string[],
  restoreSince: Date | null,
): Promise<string[]> {
  const column = table === "user_signals" ? "undone_at" : "removed_at";
  const values: Record<string, string | null> = { [column]: restoreSince ? null : new Date().toISOString() };
  if (table === "user_dish_lists") values.removal_reason = restoreSince ? null : "remove";
  const base = client.from(table).update(values).eq("user_id", userId).in("id", [...ids]);
  const scoped = restoreSince && table === "user_dish_lists" ? base.eq("removal_reason", "remove") : base;
  const { data, error } = await (restoreSince ? scoped.gte(column, restoreSince.toISOString()) : scoped.is(column, null)).select("id");
  if (error) throw new Error(`${restoreSince ? "restoring" : "undoing"} ${table} rows failed: ${error.message}`);
  return ((data ?? []) as { id: string }[]).map((r) => r.id);
}

/**
 * Ledger dependencies on a Supabase client acting as the signed-in user: row level security limits signals and events
 * to the caller's own rows; the catalog and places tables are readable by every signed-in user. Signals come from the
 * shared signals module, dishes straight from the catalog table (history: no eligibility filter, see ./ledger.ts);
 * the row action cards only from getEligibleDishes.
 */
export function supabaseLedgerDeps(client: SupabaseClient): LedgerDeps {
  const events = supabaseEventStore(client);
  return {
    lists: supabaseMyDishes(client),
    async dishes(ids) {
      const { data, error } = await client
        .from("dishes")
        .select("dish_id, canonical_name, country_code, region, region_tile_hue") // region_tile_hue: AC-11-41
        .eq("source", SHOWN_DISH_SOURCE) // AC-11-49: a signal on a relabel_pending dish gives no row
        .in("dish_id", [...ids]);
      if (error) throw new Error(`reading dishes failed: ${error.message}`);
      return new Map(
        (
          (data ?? []) as {
            dish_id: string;
            canonical_name: string;
            country_code: string | null;
            region: string;
            region_tile_hue?: number | null;
          }[]
        ).map((r): [string, LedgerDish] => [
          r.dish_id,
          {
            name: r.canonical_name,
            countryCode: r.country_code,
            region: r.region,
            regionTileHue: tileHueFromRow(r.region_tile_hue),
          },
        ]),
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
    signals: (userId) => ledgerSignals(client, userId),
    lists: supabaseMyDishes(client),
    async markRemoved(userId, { list, entry }) {
      // Created at the entry's time and removed now as the user's Remove (AC-11-58): it withdraws the answers up to its
      // removed_at (taste-input.ts); the toast's Undo clears removed_at and removal_reason, which makes it a live row
      // with the same list and star.
      const removedAt = new Date(Math.max(Date.now(), Date.parse(entry.at) + 1)).toISOString();
      const { data, error } = await client
        .from("user_dish_lists")
        .insert({
          user_id: userId,
          list: list === "loved" ? "liked" : "want_to_eat",
          dish_id: entry.dishId,
          version_id: entry.dishId,
          crave: list === "loved" && entry.crave,
          source: "my_taste",
          created_at: entry.at,
          removed_at: removedAt,
          removal_reason: "remove",
        })
        .select("id")
        .single();
      if (error) throw new Error(`removing the dish from its list failed: ${error.message}`);
      return (data as { id: string }).id;
    },
    async setCrave(userId, dishId, crave) {
      const { data, error: readError } = await client
        .from("user_dish_lists")
        .select("id, created_at")
        .eq("user_id", userId)
        .eq("version_id", dishId)
        .is("removed_at", null);
      if (readError) throw new Error(`reading the dish's list row failed: ${readError.message}`);
      for (const row of (data ?? []) as { id: string; created_at: string }[]) {
        // Never before the row's own created_at (the database's clock may be ahead of this server's).
        const removedAt = new Date(Math.max(Date.now(), Date.parse(row.created_at) + 1)).toISOString();
        const { error } = await client
          .from("user_dish_lists")
          // A star change ends the row as a move (AC-11-58): it withdraws nothing beyond the answer it replaces.
          .update({ removed_at: removedAt, removal_reason: "move" })
          .eq("user_id", userId)
          .eq("id", row.id)
          .is("removed_at", null);
        if (error) throw new Error(`moving the dish off its list row failed: ${error.message}`);
      }
      const { error } = await client
        .from("user_dish_lists")
        .insert({ user_id: userId, list: "liked", dish_id: dishId, version_id: dishId, crave, source: "my_taste" });
      if (error) throw new Error(`putting the dish on Liked failed: ${error.message}`);
    },
    // An entry's id is a user_signals id or a user_dish_lists id (see ledgerSignals).
    async undoSignals(userId, ids) {
      if (ids.length === 0) return [];
      const done = await Promise.all([stamp(client, "user_signals", userId, ids, null), stamp(client, "user_dish_lists", userId, ids, null)]);
      return done.flat();
    },
    async restoreSignals(userId, ids, since) {
      const done = await Promise.all([stamp(client, "user_signals", userId, ids, since), stamp(client, "user_dish_lists", userId, ids, since)]);
      return done.flat();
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
