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
    async liveChip(userId, versionId, chip) {
      const { data, error } = await client
        .from("user_signals")
        .select("id")
        .eq("user_id", userId)
        .eq("version_id", versionId)
        .eq("chip", chip)
        .eq("source", "card")
        .is("undone_at", null)
        .limit(1);
      if (error) throw new Error(`reading the live card answers failed: ${error.message}`);
      return (data ?? []).length > 0;
    },
    async undone(userId, signalId) {
      const { data, error } = await client
        .from("user_signals")
        .select("id, dish_id, version_id, chip")
        .eq("user_id", userId)
        .eq("id", signalId)
        .eq("source", "card")
        .not("undone_at", "is", null)
        .maybeSingle();
      if (error) throw new Error(`reading the undone card answer failed: ${error.message}`);
      if (!data) return null;
      const row = data as { id: string; dish_id: string; version_id: string | null; chip: string | null };
      return { id: row.id, dishId: row.dish_id, versionId: row.version_id, chip: row.chip };
    },
  };
}

/** A removal time never before the row's own created_at (the database's clock may be ahead of this server's). */
const removedAtFor = (createdAt: string) => new Date(Math.max(Date.now(), Date.parse(createdAt) + 1)).toISOString();

/**
 * The card's `user_dish_lists` rows (05, AC-11-58). An Undo ends only a row the card wrote (source `card`). Undo of a
 * Not for me row also puts back exactly the row named by its `moved_from` (issue 340: the Liked or Want to eat row it
 * moved off), when that row was ended as `move` and no other row of the version is live (PRD rule 4); no time window.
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
        .insert({
          user_id: userId,
          list: row.list,
          dish_id: row.dishId,
          version_id: row.versionId,
          source: row.source,
          moved_from: row.movedFrom ?? null,
        })
        .select("id")
        .single();
      if (error) throw new Error(`putting the dish on ${row.list} failed: ${error.message}`);
      return { id: (data as { id: string }).id };
    },
    async end(userId, rowId, reason) {
      let read = client
        .from("user_dish_lists")
        .select("id, list, version_id, created_at, moved_from")
        .eq("user_id", userId)
        .eq("id", rowId)
        .is("removed_at", null);
      if (reason === "undo") read = read.eq("source", "card");
      const { data: found, error: readError } = await read.maybeSingle();
      if (readError) throw new Error(`reading the list row failed: ${readError.message}`);
      if (!found) return false;
      const row = found as { id: string; list: CardList; version_id: string; created_at: string; moved_from: string | null };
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
    async undone(userId, rowId) {
      const { data, error } = await client
        .from("user_dish_lists")
        .select("id")
        .eq("user_id", userId)
        .eq("id", rowId)
        .eq("source", "card")
        .eq("removal_reason", "undo")
        .not("removed_at", "is", null)
        .maybeSingle();
      if (error) throw new Error(`reading the undone list row failed: ${error.message}`);
      return data !== null;
    },
    // The caller is the client's signed-in user (auth.uid() in the function); userId names the same user.
    async notForMe(_userId, row) {
      const { data, error } = await client.rpc("not_for_me_list", { p_dish_id: row.dishId, p_version_id: row.versionId });
      if (error) throw new Error(`putting the dish on Not for me failed: ${error.message}`);
      const answer = (Array.isArray(data) ? data[0] : data) as
        | { not_for_me_id: string | null; moved_from_id: string | null }
        | null
        | undefined;
      return { notForMeId: answer?.not_for_me_id ?? null, movedFromId: answer?.moved_from_id ?? null };
    },
    async undoNotForMe(_userId, notForMeId) {
      const { data, error } = await client.rpc("undo_not_for_me_list", { p_not_for_me_id: notForMeId });
      if (error) throw new Error(`undoing the Not for me list rows failed: ${error.message}`);
      return data === true;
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

/** Puts back the row a Not for me moved off, by its `moved_from` (see supabaseCardListStore); nothing when null. */
async function restoreMoved(
  client: SupabaseClient,
  userId: string,
  notForMe: { version_id: string; moved_from: string | null },
): Promise<void> {
  if (notForMe.moved_from === null) return;
  const { data: live, error: liveError } = await client
    .from("user_dish_lists")
    .select("id")
    .eq("user_id", userId)
    .eq("version_id", notForMe.version_id)
    .is("removed_at", null)
    .limit(1);
  if (liveError) throw new Error(`reading the dish's list row failed: ${liveError.message}`);
  if ((live ?? []).length > 0) return;
  // No other row of the version is live now; one can still become live before the update (handled below).
  const { error: restoreError } = await client
    .from("user_dish_lists")
    .update({ removed_at: null, removal_reason: null })
    .eq("user_id", userId)
    .eq("id", notForMe.moved_from)
    .eq("version_id", notForMe.version_id)
    .eq("removal_reason", "move")
    .not("removed_at", "is", null);
  // Another row of the version became live after the check above: the one-live-row index refuses the restore, which
  // means there is nothing to put back; the Undo itself stands (issue 346 round 2).
  if (restoreError && isOneLiveRowConflict(restoreError)) return;
  if (restoreError) throw new Error(`restoring the moved list row failed: ${restoreError.message}`);
}

/** A unique violation of the one live row per (user_id, version_id) index. */
const isOneLiveRowConflict = (error: { code?: string; message?: string }) =>
  error.code === "23505" && (error.message ?? "").includes("user_dish_lists_one_live_idx");
