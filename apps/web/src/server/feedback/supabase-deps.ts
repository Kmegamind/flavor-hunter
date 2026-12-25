import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { SHOWN_DISH_SOURCE } from "../catalog/snapshot";
import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { recordSignals, undoSignal } from "../signals/signals";
import { createServerSupabaseClient } from "../supabase/server";
import type { FeedbackAnswerDeps, FeedbackAnswerStore, FeedbackRating } from "./answer";
import type { RecentlyEatenDeps, RecentlyEatenStore } from "./recent";

/**
 * Feedback dependencies on a Supabase client acting as the signed-in user: row level security limits meal logs,
 * feedback, signals and events to the caller's own rows; the catalog is readable by every signed-in user. Meal logs
 * are only ever updated here (`feedback_state`), never created or undone: Eat this owns them
 * (src/server/passport/meal-logs.ts).
 */

const iso = (value: string) => new Date(value).toISOString();
/** Every state but `answered`: `shown`, `dismissed` and `expired` are left by the earlier automatic prompt. */
const UNANSWERED = ["pending", "shown", "dismissed", "expired"];

async function signedInUserId(client: SupabaseClient): Promise<string | null> {
  try {
    const { data } = await client.auth.getClaims();
    return typeof data?.claims?.sub === "string" ? data.claims.sub : null;
  } catch {
    return null;
  }
}

export function supabaseFeedbackAnswerStore(client: SupabaseClient): FeedbackAnswerStore {
  return {
    async claim(userId, mealLogId) {
      // AC-11-49: a meal of a relabel_pending dish (only a crafted request can log one) is not found: checked before
      // the update, so the meal never moves to `answered`.
      const { data: meal, error: readError } = await client
        .from("meal_logs")
        .select("dish_id")
        .eq("user_id", userId)
        .eq("id", mealLogId)
        .maybeSingle();
      if (readError) throw new Error(`reading the meal log failed: ${readError.message}`);
      if (!meal) return null;
      const { data: hidden, error: dishError } = await client
        .from("dishes")
        .select("dish_id")
        .neq("source", SHOWN_DISH_SOURCE)
        .eq("dish_id", meal.dish_id as string);
      if (dishError) throw new Error(`reading the dish failed: ${dishError.message}`);
      if (hidden?.length) return null;
      const { data, error } = await client
        .from("meal_logs")
        .update({ feedback_state: "answered" })
        .eq("user_id", userId)
        .eq("id", mealLogId)
        .in("feedback_state", UNANSWERED)
        .is("undone_at", null)
        .select("dish_id");
      if (error) throw new Error(`claiming the meal log failed: ${error.message}`);
      const row = data?.[0];
      return row ? { dishId: row.dish_id as string } : null;
    },
    async release(userId, mealLogId) {
      const { error } = await client
        .from("meal_logs")
        .update({ feedback_state: "pending" })
        .eq("user_id", userId)
        .eq("id", mealLogId)
        .eq("feedback_state", "answered");
      if (error) throw new Error(`releasing the meal log failed: ${error.message}`);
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

export function supabaseRecentlyEatenStore(client: SupabaseClient): RecentlyEatenStore {
  return {
    async meals(userId, sinceIso) {
      const { data, error } = await client
        .from("meal_logs")
        .select("id, dish_id, eaten_at")
        .eq("user_id", userId)
        .is("undone_at", null)
        .gte("eaten_at", sinceIso)
        .order("eaten_at", { ascending: false })
        .limit(50);
      if (error) throw new Error(`reading recent meal logs failed: ${error.message}`);
      return (data ?? []).map((r) => ({
        id: r.id as string,
        dishId: r.dish_id as string,
        eatenAt: iso(r.eaten_at as string),
        undone: false,
      }));
    },
    async answers(userId, mealLogIds) {
      if (mealLogIds.length === 0) return new Map();
      const { data, error } = await client
        .from("feedback")
        .select("id, meal_log_id, rating")
        .eq("user_id", userId)
        .in("meal_log_id", [...mealLogIds])
        .is("undone_at", null);
      if (error) throw new Error(`reading feedback failed: ${error.message}`);
      return new Map(
        (data ?? []).map((r) => [
          r.meal_log_id as string,
          { rating: r.rating as FeedbackRating, feedbackId: r.id as string },
        ]),
      );
    },
    async dishNames(dishIds) {
      if (dishIds.length === 0) return new Map();
      // History, like Passport stamps: named from the catalog, not re-filtered by the user's current rules.
      // AC-11-49: never names a relabel_pending dish
      const { data, error } = await client
        .from("dishes")
        .select("dish_id, canonical_name")
        .eq("source", SHOWN_DISH_SOURCE)
        .in("dish_id", [...dishIds]);
      if (error) throw new Error(`reading dishes failed: ${error.message}`);
      return new Map((data ?? []).map((r) => [r.dish_id as string, r.canonical_name as string]));
    },
  };
}

export function supabaseRecentlyEatenDeps(client: SupabaseClient): RecentlyEatenDeps {
  const events = supabaseEventStore(client);
  return {
    userId: () => signedInUserId(client),
    now: () => new Date(),
    store: supabaseRecentlyEatenStore(client),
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
export async function requestFeedbackAnswerDeps(): Promise<FeedbackAnswerDeps> {
  return supabaseFeedbackAnswerDeps(await createServerSupabaseClient());
}

export async function requestRecentlyEatenDeps(): Promise<RecentlyEatenDeps> {
  return supabaseRecentlyEatenDeps(await createServerSupabaseClient());
}
