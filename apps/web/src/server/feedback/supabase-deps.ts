import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import { supabaseEligibilityDeps } from "../eligibility/supabase-deps";
import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { recordSignals, undoSignal } from "../signals/signals";
import { createServerSupabaseClient } from "../supabase/server";
import type { FeedbackAnswerDeps, FeedbackAnswerStore } from "./answer";
import type { FeedbackDueDeps, FeedbackPromptStore } from "./due";

/**
 * Feedback dependencies on a Supabase client acting as the signed-in user: row level security limits meal logs,
 * feedback, signals and events to the caller's own rows. Dish names come only from getEligibleDishes (surface
 * `eat_this`). Meal logs are only ever updated here (`feedback_state`), never created or undone: Eat this owns them
 * (src/server/passport/meal-logs.ts).
 */

const iso = (value: string) => new Date(value).toISOString();

async function signedInUserId(client: SupabaseClient): Promise<string | null> {
  try {
    const { data } = await client.auth.getClaims();
    return typeof data?.claims?.sub === "string" ? data.claims.sub : null;
  } catch {
    return null;
  }
}

export function supabaseFeedbackPromptStore(client: SupabaseClient): FeedbackPromptStore {
  return {
    async pending(userId) {
      const { data, error } = await client
        .from("meal_logs")
        .select("id, dish_id, eaten_at")
        .eq("user_id", userId)
        .eq("feedback_state", "pending")
        .is("undone_at", null)
        .order("eaten_at", { ascending: true })
        .limit(200);
      if (error) throw new Error(`reading pending meal logs failed: ${error.message}`);
      return (data ?? []).map((r) => ({
        id: r.id as string,
        dishId: r.dish_id as string,
        eatenAt: iso(r.eaten_at as string),
      }));
    },
    async setState(userId, ids, from, to) {
      if (ids.length === 0) return [];
      const { data, error } = await client
        .from("meal_logs")
        .update({ feedback_state: to })
        .eq("user_id", userId)
        .in("id", [...ids])
        .eq("feedback_state", from)
        .is("undone_at", null)
        .select("id");
      if (error) throw new Error(`updating the feedback state failed: ${error.message}`);
      return (data ?? []).map((r) => r.id as string);
    },
  };
}

export function supabaseFeedbackAnswerStore(client: SupabaseClient): FeedbackAnswerStore {
  const prompts = supabaseFeedbackPromptStore(client);
  return {
    async claim(userId, mealLogId) {
      const { data, error } = await client
        .from("meal_logs")
        .update({ feedback_state: "answered" })
        .eq("user_id", userId)
        .eq("id", mealLogId)
        .eq("feedback_state", "shown")
        .is("undone_at", null)
        .select("dish_id");
      if (error) throw new Error(`claiming the meal log failed: ${error.message}`);
      const row = data?.[0];
      return row ? { dishId: row.dish_id as string } : null;
    },
    async release(userId, mealLogId) {
      await prompts.setState(userId, [mealLogId], "answered", "shown");
    },
    async insert(userId, row) {
      const { data, error } = await client
        .from("feedback")
        .insert({
          user_id: userId,
          meal_log_id: row.mealLogId,
          rating: row.rating,
          reasons: [...row.reasons],
          signal_ids: [...row.signalIds],
        })
        .select("id")
        .single();
      if (error || !data) throw new Error(`writing the feedback failed: ${error?.message ?? "no row"}`);
      return { id: data.id as string };
    },
    async undo(userId, feedbackId) {
      const { data, error } = await client
        .from("feedback")
        .update({ undone_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("id", feedbackId)
        .is("undone_at", null)
        .select("meal_log_id, signal_ids");
      if (error) throw new Error(`undoing the feedback failed: ${error.message}`);
      const row = data?.[0];
      return row ? { mealLogId: row.meal_log_id as string, signalIds: (row.signal_ids as string[]) ?? [] } : null;
    },
  };
}

export function supabaseFeedbackDueDeps(
  client: SupabaseClient,
  eligibility: EligibilityDeps = supabaseEligibilityDeps(client),
): FeedbackDueDeps {
  const events = supabaseEventStore(client);
  return {
    userId: () => signedInUserId(client),
    now: () => new Date(),
    prompts: supabaseFeedbackPromptStore(client),
    async eligibleDishNames(userId, dishIds) {
      const eligible = await getEligibleDishes(userId, "eat_this", eligibility);
      return new Map(
        dishIds.flatMap((id) => {
          const entry = eligible.dishById.get(id);
          return entry ? [[id, entry.dish.canonicalName] as const] : [];
        }),
      );
    },
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
}

export function supabaseFeedbackAnswerDeps(client: SupabaseClient): FeedbackAnswerDeps {
  const events = supabaseEventStore(client);
  return {
    userId: () => signedInUserId(client),
    feedback: supabaseFeedbackAnswerStore(client),
    signals: {
      record: (userId, inputs) => recordSignals(client, userId, inputs),
      undo: (userId, signalId) => undoSignal(client, userId, signalId),
    },
    async logEvent(userId, eventName, props) {
      await logEvent(events, { userId, eventName, props });
    },
  };
}

/** The dependencies for the current request (route handlers). */
export async function requestFeedbackDueDeps(): Promise<FeedbackDueDeps> {
  return supabaseFeedbackDueDeps(await createServerSupabaseClient());
}

export async function requestFeedbackAnswerDeps(): Promise<FeedbackAnswerDeps> {
  return supabaseFeedbackAnswerDeps(await createServerSupabaseClient());
}
