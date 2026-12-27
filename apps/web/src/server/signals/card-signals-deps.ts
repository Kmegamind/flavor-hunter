import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createServerSupabaseClient } from "../supabase/server";
import { supabaseTodayPicksDeps } from "../today/supabase-deps";
import type { CardList, CardListStore, CardSignalDeps, CardSignalStore } from "./card-signals";

/**
 * Card signal dependencies for the current request, on a Supabase client acting as the signed-in user (row level
 * security limits every read and write to the caller's own rows). Eligibility, the Today session store (with its
 * #75 re-check) and the user context are the Today picks' own, so replacements are built the same way.
 */
export async function requestCardSignalDeps(): Promise<CardSignalDeps> {
  const client = await createServerSupabaseClient();
  const today = supabaseTodayPicksDeps(client);
  return {
    eligibility: today.eligibility,
    sessions: today.sessions,
    userContext: today.userContext,
    events: today.events,
    signals: supabaseCardSignalStore(client),
    lists: supabaseCardListStore(client),
  };
}

/** Card answers in `user_signals` (kind wouldnt_order with a chip and the shown version; issue 251). */
export function supabaseCardSignalStore(client: SupabaseClient): CardSignalStore {
  return {
    async record(userId, input) {
      const { data, error } = await client
        .from("user_signals")
        .insert({
          user_id: userId,
          kind: input.kind,
          dish_id: input.dishId,
          version_id: input.versionId,
          chip: input.chip,
          source: input.source,
        })
        .select("id")
        .single();
      if (error) throw new Error(`recording the card answer failed: ${error.message}`);
      return { id: (data as { id: string }).id };
    },
    async undo(userId, signalId) {
      // The database's clock sets the time (trigger user_signals_stamp_undo); see ./signals.ts.
      const { data, error } = await client
        .from("user_signals")
        .update({ undone_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("id", signalId)
        .eq("source", "card")
        .is("undone_at", null)
        .select("id, dish_id, version_id, chip")
        .maybeSingle();
      if (error) throw new Error(`undoing the card answer failed: ${error.message}`);
      if (!data) return null;
      const row = data as { id: string; dish_id: string; version_id: string | null; chip: string | null };
      return { id: row.id, dishId: row.dish_id, versionId: row.version_id, chip: row.chip };
    },
  };
}

/** A removal time never before the row's own created_at (the database's clock may be ahead of this server's). */
const removedAtFor = (createdAt: string) => new Date(Math.max(Date.now(), Date.parse(createdAt) + 1)).toISOString();

/** How far apart a Not for me row and the row it moved off may be written (two requests of one tap). */
const MOVE_WINDOW_MS = 10_000;

/**
 * The card's `user_dish_lists` rows (05, AC-11-58). An Undo ends only a row the card wrote (source `card`). Undo of a
 * Not for me row also puts back the Liked or Want to eat row of the version that this Not for me moved off (ended as
 * `move` just before the Not for me row was written), when no other row of the version is live (PRD rule 4).
 */
export function supabaseCardListStore(client: SupabaseClient): CardListStore {
  return {
    async live(userId, versionId) {
      const { data, error } = await client
        .from("user_dish_lists")
        .select("id, list")
        .eq("user_id", userId)
        .eq("version_id", versionId)
        .is("removed_at", null)
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`reading the dish's list row failed: ${error.message}`);
      return data ? { id: (data as { id: string }).id, list: (data as { list: CardList }).list } : null;
    },
    async add(userId, row) {
      const { data, error } = await client
        .from("user_dish_lists")
        .insert({ user_id: userId, list: row.list, dish_id: row.dishId, version_id: row.versionId, source: row.source })
        .select("id")
        .single();
      if (error) throw new Error(`putting the dish on ${row.list} failed: ${error.message}`);
      return { id: (data as { id: string }).id };
    },
    async end(userId, rowId, reason) {
      let read = client
        .from("user_dish_lists")
        .select("id, list, version_id, created_at")
        .eq("user_id", userId)
        .eq("id", rowId)
        .is("removed_at", null);
      if (reason === "undo") read = read.eq("source", "card");
      const { data: found, error: readError } = await read.maybeSingle();
      if (readError) throw new Error(`reading the list row failed: ${readError.message}`);
      if (!found) return false;
      const row = found as { id: string; list: CardList; version_id: string; created_at: string };
      const { data, error } = await client
        .from("user_dish_lists")
        .update({ removed_at: removedAtFor(row.created_at), removal_reason: reason })
        .eq("user_id", userId)
        .eq("id", row.id)
        .is("removed_at", null)
        .select("id");
      if (error) throw new Error(`ending the list row failed: ${error.message}`);
      if ((data ?? []).length === 0) return false;
      if (reason === "undo" && row.list === "not_for_me") await restoreMoved(client, userId, row);
      return true;
    },
    async restore(userId, rowId) {
      // Only a row ended as `move` comes back; the one-live-row index refuses it while another row of the version is live.
      const { data, error } = await client
        .from("user_dish_lists")
        .update({ removed_at: null, removal_reason: null })
        .eq("user_id", userId)
        .eq("id", rowId)
        .eq("removal_reason", "move")
        .not("removed_at", "is", null)
        .select("id");
      if (error) throw new Error(`restoring the moved list row failed: ${error.message}`);
      return (data ?? []).length > 0;
    },
  };
}

/** Puts back the row a Not for me moved off (see supabaseCardListStore); nothing when another row is live. */
async function restoreMoved(
  client: SupabaseClient,
  userId: string,
  notForMe: { version_id: string; created_at: string },
): Promise<void> {
  const at = Date.parse(notForMe.created_at);
  const { data, error } = await client
    .from("user_dish_lists")
    .select("id, list, removed_at")
    .eq("user_id", userId)
    .eq("version_id", notForMe.version_id)
    .eq("removal_reason", "move")
    .in("list", ["liked", "want_to_eat"])
    .gte("removed_at", new Date(at - MOVE_WINDOW_MS).toISOString())
    .lte("removed_at", new Date(at + MOVE_WINDOW_MS).toISOString())
    .order("removed_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`reading the moved list row failed: ${error.message}`);
  const moved = (data ?? [])[0] as { id: string } | undefined;
  if (!moved) return;
  const { data: live, error: liveError } = await client
    .from("user_dish_lists")
    .select("id")
    .eq("user_id", userId)
    .eq("version_id", notForMe.version_id)
    .is("removed_at", null)
    .limit(1);
  if (liveError) throw new Error(`reading the dish's list row failed: ${liveError.message}`);
  if ((live ?? []).length > 0) return;
  const { error: restoreError } = await client
    .from("user_dish_lists")
    .update({ removed_at: null, removal_reason: null })
    .eq("user_id", userId)
    .eq("id", moved.id)
    .eq("removal_reason", "move");
  if (restoreError) throw new Error(`restoring the moved list row failed: ${restoreError.message}`);
}
