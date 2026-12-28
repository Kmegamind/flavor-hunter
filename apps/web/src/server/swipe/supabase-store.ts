import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { setMyTasteBadge } from "../badge/my-taste-badge";
import { getCatalogSnapshot } from "../catalog/snapshot";
import { supabaseEligibilityDeps } from "../eligibility/supabase-deps";
import { supabaseProfileStore } from "../profile/profile-service";
import { pickIngredient } from "../picker/picker";
import { supabasePickerDeps } from "../picker/supabase-deps";
import { listSignals } from "../signals/signals";
import { createServerSupabaseClient } from "../supabase/server";
import { supabaseTasteRows } from "../taste/taste-input";
import type { StoredAction, StoredBatch, SwipeAnswerKind, SwipeDeps, SwipeInput, SwipeStore } from "./swipe";

/**
 * The Swipe store on Supabase (issue #72): swipe_batches, swipe_actions, the stamps view, user_signals, and the
 * `finish_swipe_batch` function (supabase/migrations/20261227400000_swipe_finish.sql, issue 249). Pass the signed-in user's
 * server client: row level security limits every read and write to the caller's own rows.
 */

/** Postgres unique_violation (a second open batch, or a second live action on one card). */
const UNIQUE_VIOLATION = "23505";
/** Raised by the swipe_actions_batch_open trigger: the batch is applied. */
const BATCH_NOT_OPEN = "55000";

interface BatchRow {
  id: string;
  dish_ids: string[];
  started_at: string;
  completed_at: string | null;
}

interface ActionRow {
  id: string;
  batch_id: string;
  position: number;
  dish_id: string;
  action: SwipeAnswerKind;
  input: SwipeInput;
  reasons: string[] | null;
  created_at: string;
}

const iso = (ts: string) => new Date(ts).toISOString();

const toBatch = (r: BatchRow): StoredBatch => ({
  id: r.id,
  dishIds: r.dish_ids,
  startedAt: iso(r.started_at),
  completedAt: r.completed_at === null ? null : iso(r.completed_at),
});

const toAction = (r: ActionRow): StoredAction => ({
  id: r.id,
  batchId: r.batch_id,
  position: r.position,
  dishId: r.dish_id,
  action: r.action,
  input: r.input,
  ...(r.reasons && r.reasons.length > 0 ? { reasons: r.reasons } : {}),
  createdAt: iso(r.created_at),
});

const BATCH_COLUMNS = "id, dish_ids, started_at, completed_at";
const ACTION_COLUMNS = "id, batch_id, position, dish_id, action, input, reasons, created_at";

export function supabaseSwipeStore(client: SupabaseClient, userId: string): SwipeStore {
  return {
    async openBatch() {
      const { data, error } = await client
        .from("swipe_batches")
        .select(BATCH_COLUMNS)
        .eq("user_id", userId)
        .is("completed_at", null)
        .maybeSingle();
      if (error) throw new Error(`reading the open swipe batch failed: ${error.message}`);
      return data ? toBatch(data as BatchRow) : null;
    },

    async batchCount() {
      const { count, error } = await client
        .from("swipe_batches")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId);
      if (error) throw new Error(`counting swipe batches failed: ${error.message}`);
      return count ?? 0;
    },

    async history() {
      const { data: batches, error } = await client
        .from("swipe_batches")
        .select("id, dish_ids, completed_at")
        .eq("user_id", userId);
      if (error) throw new Error(`reading swipe batches failed: ${error.message}`);
      const rows = (batches ?? []) as { id: string; dish_ids: string[]; completed_at: string | null }[];
      const applied = rows.filter((b) => b.completed_at !== null).map((b) => b.id);
      let curiousCount = 0;
      if (applied.length > 0) {
        const { count, error: countError } = await client
          .from("swipe_actions")
          .select("id", { count: "exact", head: true })
          .eq("user_id", userId)
          .eq("action", "curious")
          .is("undone_at", null)
          .in("batch_id", applied);
        if (countError) throw new Error(`counting Curious swipes failed: ${countError.message}`);
        curiousCount = count ?? 0;
      }
      return { batchCount: rows.length, seenDishIds: [...new Set(rows.flatMap((b) => b.dish_ids))], curiousCount };
    },

    async ledgerDishIds() {
      const signals = await listSignals(client, userId, { kinds: ["positive", "negative"] });
      return [...new Set(signals.map((s) => s.dishId))];
    },

    async stampedDishIds() {
      const { data, error } = await client.from("stamps").select("dish_id").eq("user_id", userId);
      if (error) throw new Error(`reading stamps failed: ${error.message}`);
      return (data ?? []).map((r) => r.dish_id as string);
    },

    async createBatch(dishIds) {
      const { data, error } = await client
        .from("swipe_batches")
        .insert({ user_id: userId, dish_ids: [...dishIds] })
        .select(BATCH_COLUMNS)
        .single();
      if (error?.code === UNIQUE_VIOLATION) return null;
      if (error) throw new Error(`starting a swipe batch failed: ${error.message}`);
      return toBatch(data as BatchRow);
    },

    async liveActions(batchId) {
      const { data, error } = await client
        .from("swipe_actions")
        .select(ACTION_COLUMNS)
        .eq("user_id", userId)
        .eq("batch_id", batchId)
        .is("undone_at", null)
        .order("position", { ascending: true });
      if (error) throw new Error(`reading swipe actions failed: ${error.message}`);
      return ((data ?? []) as ActionRow[]).map(toAction);
    },

    async insertAction(batchId, a) {
      const { data, error } = await client
        .from("swipe_actions")
        .insert({
          user_id: userId,
          batch_id: batchId,
          position: a.position,
          dish_id: a.dishId,
          version_id: a.versionId,
          action: a.action,
          input: a.input,
          reasons: [...(a.reasons ?? [])],
        })
        .select(ACTION_COLUMNS)
        .single();
      if (error?.code === UNIQUE_VIOLATION || error?.code === BATCH_NOT_OPEN) return null;
      if (error) throw new Error(`saving the swipe failed: ${error.message}`);
      return toAction(data as ActionRow);
    },

    async undoAction(actionId) {
      const { data, error } = await client
        .from("swipe_actions")
        .update({ undone_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("id", actionId)
        .is("undone_at", null)
        .select("id");
      if (error?.code === BATCH_NOT_OPEN) return false;
      if (error) throw new Error(`undoing the swipe failed: ${error.message}`);
      return (data ?? []).length === 1;
    },

    async setBatchCards(batchId, dishIds, expected) {
      // Compare-and-set (AC-01-27): written only while the stored list is still exactly `expected` (order and length),
      // as a conditional PostgREST update; another writer's change in between leaves no row matched (null).
      const { data, error } = await client
        .from("swipe_batches")
        .update({ dish_ids: [...dishIds] })
        .eq("user_id", userId)
        .eq("id", batchId)
        .is("completed_at", null)
        .filter("dish_ids", "eq", arrayLiteral(expected))
        .select(BATCH_COLUMNS)
        .maybeSingle();
      if (error) throw new Error(`updating the swipe batch's cards failed: ${error.message}`);
      return data ? toBatch(data as BatchRow) : null;
    },

    async hasUndoneAction(batchId, position) {
      const { data, error } = await client
        .from("swipe_actions")
        .select("id")
        .eq("user_id", userId)
        .eq("batch_id", batchId)
        .eq("position", position)
        .not("undone_at", "is", null)
        .limit(1);
      if (error) throw new Error(`reading undone swipe actions failed: ${error.message}`);
      return (data ?? []).length > 0;
    },

    async discardBatch(batchId) {
      const { error } = await client
        .from("swipe_batches")
        .delete()
        .eq("user_id", userId)
        .eq("id", batchId)
        .is("completed_at", null);
      if (error) throw new Error(`discarding the swipe batch failed: ${error.message}`);
    },

    async apply(batchId, signals, snapshot, final) {
      // `finish_swipe_batch` (supabase/migrations/20261227400000_swipe_finish.sql): the recap's final answers with the
      // batch, in one transaction (issue 249, AC-03-17).
      const { data, error } = await client.rpc("finish_swipe_batch", {
        p_batch_id: batchId,
        p_signals: signals.map((s) => ({
          id: s.id,
          kind: s.kind,
          dish_id: s.dishId,
          source: s.source,
          created_at: s.createdAt,
        })),
        p_snapshot: snapshot,
        p_engine_version: snapshot.engineVersion,
        p_final: final.map((f) => ({
          position: f.position,
          action: f.action,
          reasons: [...f.reasons],
          want_to_eat: f.wantToEat,
          skip_terms: f.skipTerms.map((t) => ({ term: t.term, ingredient: t.ingredient })),
          version_choice: f.versionChoice ? { concept_id: f.versionChoice.conceptId, version_id: f.versionChoice.versionId } : null,
        })),
      });
      if (error) throw new Error(`applying the swipe batch failed: ${error.message}`);
      return (data as string | null) ?? null;
    },
  };
}

/**
 * The skip terms a recap ingredient pick stores (AC-12-32): the shared picker's own check against the dish's
 * `dish_ingredients` rows and lexicon mapping (src/server/picker/picker.ts pickIngredient), with the write held back so
 * the terms join the batch's Done transaction instead (03 open question 6).
 */
function recapSkipTerms(client: SupabaseClient, eligibility: SwipeDeps["eligibility"]): NonNullable<SwipeDeps["skipTermsFor"]> {
  return async (versionId, pick) => {
    const userId = await eligibility.sessionUserId();
    if (!userId) return [];
    let terms: readonly string[] = [];
    const deps = {
      ...supabasePickerDeps(client),
      eligibility,
      async addSkipTerms(_userId: string, picked: readonly string[]) {
        terms = picked;
      },
    };
    const outcome = await pickIngredient(deps, userId, { versionId, term: pick.term, ingredient: pick.ingredient });
    return outcome.ok ? terms.map((term) => ({ term, ingredient: pick.ingredient })) : [];
  };
}

/** Swipe dependencies on top of a Supabase client acting as the signed-in user. */
export function supabaseSwipeDeps(client: SupabaseClient): SwipeDeps {
  const eligibility = supabaseEligibilityDeps(client);
  return {
    eligibility,
    skipTermsFor: recapSkipTerms(client, eligibility),
    catalog: getCatalogSnapshot,
    store: (userId) => supabaseSwipeStore(client, userId),
    profileStore: (userId) => supabaseProfileStore(client, userId),
    tasteRows: supabaseTasteRows(client),
    setMyTasteBadge: (userId) => setMyTasteBadge(client, userId),
  };
}

/** The dependencies for the current request (route handlers). */
export async function requestSwipeDeps(): Promise<SwipeDeps> {
  return supabaseSwipeDeps(await createServerSupabaseClient());
}

/**
 * A Postgres text[] literal for a PostgREST filter value: every element double-quoted, with `\` and `"` escaped, so
 * `eq` compares the whole array (order and length).
 */
function arrayLiteral(values: readonly string[]): string {
  return `{${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
}
