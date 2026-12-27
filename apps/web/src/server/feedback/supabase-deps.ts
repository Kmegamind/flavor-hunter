import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { SHOWN_DISH_SOURCE } from "../catalog/snapshot";
import { logEvent } from "../events/log-event";
import { supabaseEventStore } from "../events/supabase-store";
import { createServerSupabaseClient } from "../supabase/server";
import {
  FEEDBACK_ANSWERS,
  listMoveFor,
  type DishList,
  type FeedbackAnswerDeps,
  type FeedbackAnswerKind,
  type FeedbackAnswerStore,
} from "./answer";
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

/**
 * The answer a feedback row reads as on the shared scale. Old rows keep their `rating` and are read as mapped
 * (AC-11-48, 04 data dependencies): loved → Crave, not_for_me → Wouldn't order, fine → no answer (null).
 */
const ANSWER_OF_OLD_RATING: Readonly<Record<string, FeedbackAnswerKind>> = { loved: "crave", not_for_me: "wouldnt_order" };
function answerOf(answer: string | null, rating: string | null): FeedbackAnswerKind | null {
  if (answer !== null && (FEEDBACK_ANSWERS as readonly string[]).includes(answer)) return answer as FeedbackAnswerKind;
  return (rating !== null && ANSWER_OF_OLD_RATING[rating]) || null;
}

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
    async reaskVersion(userId, mealLogId, versionId) {
      const { data: meal, error: mealError } = await client
        .from("meal_logs")
        .select("dish_id")
        .eq("user_id", userId)
        .eq("id", mealLogId)
        .maybeSingle();
      if (mealError) throw new Error(`reading the meal log failed: ${mealError.message}`);
      if (!meal || meal.dish_id === versionId) return false;
      // Both must be shown catalog dishes (AC-11-49) of one concept.
      const { data: dishes, error } = await client
        .from("dishes")
        .select("dish_id, concept_id")
        .eq("source", SHOWN_DISH_SOURCE)
        .in("dish_id", [meal.dish_id as string, versionId]);
      if (error) throw new Error(`reading the versions failed: ${error.message}`);
      const conceptOf = new Map((dishes ?? []).map((d) => [d.dish_id as string, d.concept_id as string]));
      const concept = conceptOf.get(versionId);
      return concept !== undefined && concept === conceptOf.get(meal.dish_id as string);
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
          version_id: row.versionId,
          answer: row.answer,
          reasons: [...row.reasons],
          signal_ids: [...row.signalIds],
        })
        .select("id, answered_at")
        .single();
      if (error || !data) throw new Error(`writing the feedback failed: ${error?.message ?? "no row"}`);
      return { id: data.id as string, answeredAt: data.answered_at as string };
    },
    async live(userId, feedbackId) {
      const { data: row, error } = await client
        .from("feedback")
        .select("meal_log_id, version_id, signal_ids")
        .eq("user_id", userId)
        .eq("id", feedbackId)
        .is("undone_at", null)
        .maybeSingle();
      if (error) throw new Error(`reading the feedback failed: ${error.message}`);
      if (!row) return null;
      const { data: meal, error: mealError } = await client
        .from("meal_logs")
        .select("dish_id")
        .eq("user_id", userId)
        .eq("id", row.meal_log_id as string)
        .maybeSingle();
      if (mealError) throw new Error(`reading the meal log failed: ${mealError.message}`);
      const versionId = (row.version_id as string | null) ?? null;
      return {
        mealLogId: row.meal_log_id as string,
        dishId: (meal?.dish_id as string | undefined) ?? versionId ?? "",
        versionId,
        signalIds: (row.signal_ids as string[]) ?? [],
      };
    },
    async markUndone(userId, feedbackId) {
      const { error } = await client
        .from("feedback")
        .update({ undone_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("id", feedbackId)
        .is("undone_at", null);
      if (error) throw new Error(`undoing the feedback failed: ${error.message}`);
    },
    async recordSignals(userId, signals) {
      if (signals.length === 0) return [];
      const { data, error } = await client
        .from("user_signals")
        .insert(
          signals.map((s) => ({
            user_id: userId,
            kind: s.kind,
            dish_id: s.dishId,
            version_id: s.versionId,
            chip: s.chip,
            source: "feedback",
          })),
        )
        .select("id");
      if (error) throw new Error(`recording ${signals.length} feedback signal(s) failed: ${error.message}`);
      return (data ?? []).map((r) => r.id as string);
    },
    async undoSignal(userId, signalId) {
      // The database's clock sets the time (trigger user_signals_stamp_undo); see src/server/signals/signals.ts.
      const { error } = await client
        .from("user_signals")
        .update({ undone_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("id", signalId)
        .is("undone_at", null);
      if (error) throw new Error(`undoing signal ${signalId} failed: ${error.message}`);
    },
    async moveToList(userId, move) {
      const { error: removeError } = await client
        .from("user_dish_lists")
        .update({ removed_at: move.at, removal_reason: "move" })
        .eq("user_id", userId)
        .eq("version_id", move.versionId)
        .is("removed_at", null);
      if (removeError) throw new Error(`moving the dish off its list failed: ${removeError.message}`);
      const { error } = await client.from("user_dish_lists").insert({
        user_id: userId,
        list: move.list,
        dish_id: move.dishId,
        version_id: move.versionId,
        crave: move.crave,
        source: "feedback",
        created_at: move.at,
      });
      if (error) throw new Error(`putting the dish on ${move.list} failed: ${error.message}`);
    },
    async syncList(userId, version) {
      const [{ data: answers, error: answersError }, { data: rows, error: rowsError }] = await Promise.all([
        client
          .from("feedback")
          .select("id, answer, reasons, answered_at, undone_at")
          .eq("user_id", userId)
          .eq("version_id", version.versionId),
        client
          .from("user_dish_lists")
          .select("id, list, crave, source, created_at, removed_at, removal_reason")
          .eq("user_id", userId)
          .eq("version_id", version.versionId),
      ]);
      if (answersError) throw new Error(`reading the answers failed: ${answersError.message}`);
      if (rowsError) throw new Error(`reading the list rows failed: ${rowsError.message}`);
      const all = (answers ?? []) as {
        id: string;
        answer: FeedbackAnswerKind | null;
        reasons: string[];
        answered_at: string;
        undone_at: string | null;
      }[];
      const lists = (rows ?? []) as {
        id: string;
        list: DishList;
        crave: boolean;
        source: string;
        created_at: string;
        removed_at: string | null;
        removal_reason: "remove" | "move" | "undo" | null;
      }[];

      // An explicit Remove wins (AC-11-58): the answers and entries a `remove` row withdrew (at or before that row's
      // removed_at, i.e. before the Remove) are never applied or put back again here; only the Remove's own toast
      // Undo restores them.
      const withdrawnUntil = Math.max(
        -Infinity,
        ...lists.filter((r) => r.removal_reason === "remove").map((r) => Date.parse(r.removed_at!)),
      );
      // The latest live answer that moves a list decides.
      const desired = all
        .filter((f) => f.undone_at === null && f.id !== version.excludeFeedbackId && f.answer !== null)
        .filter((f) => Date.parse(f.answered_at) > withdrawnUntil)
        .sort((x, y) => Date.parse(y.answered_at) - Date.parse(x.answered_at))
        .map((f) => {
          const move = listMoveFor(f.answer!, f.reasons);
          return move && { ...move, answeredAt: f.answered_at };
        })
        .find((m) => m !== null);
      const live = lists.find((r) => r.removed_at === null);
      // A list entry made elsewhere after the answers stands.
      if (live && live.source !== "feedback") return;
      if (desired && live && live.list === desired.list && live.crave === desired.crave) return;

      if (live) {
        // Never before the row's own created_at (the database's clock may be ahead of this server's).
        const removedAt = Date.now() > Date.parse(live.created_at) + 1 ? new Date().toISOString() : live.created_at;
        const { error } = await client
          .from("user_dish_lists")
          // `undo` when an answer's Undo takes off the row it wrote (AC-04-09), `move` for the repair after a new answer.
          .update({ removed_at: removedAt, removal_reason: version.excludeFeedbackId ? "undo" : "move" })
          .eq("user_id", userId)
          .eq("id", live.id)
          .is("removed_at", null);
        if (error) throw new Error(`taking the dish off its list failed: ${error.message}`);
      }
      if (desired) {
        const { error } = await client.from("user_dish_lists").insert({
          user_id: userId,
          list: desired.list,
          dish_id: version.dishId,
          version_id: version.versionId,
          crave: desired.crave,
          source: "feedback",
          // Dated at the deciding answer (round 4, AC-12-08): the row is that answer's own list move, so the taste
          // reader counts the answer once and reads the row's later Undo as an Undo, never as a Remove.
          created_at: desired.answeredAt,
        });
        if (error) throw new Error(`putting the dish on ${desired.list} failed: ${error.message}`);
        return;
      }
      // No answer stands: put back the entry the first answer moved away (removed at an answer's time).
      // Both timestamps come from the database in the same text form, so they compare exactly.
      const answerTimes = new Set(all.map((f) => f.answered_at));
      const before = lists
        .filter((r) => r.source !== "feedback" && r.removed_at !== null && answerTimes.has(r.removed_at))
        .filter((r) => r.removal_reason !== "remove" && Date.parse(r.removed_at!) > withdrawnUntil)
        .sort((x, y) => Date.parse(y.removed_at!) - Date.parse(x.removed_at!))[0];
      if (!before) return;
      // A put-back clears both columns in one update (AC-11-58), and never touches a `remove` row.
      const { error } = await client
        .from("user_dish_lists")
        .update({ removed_at: null, removal_reason: null })
        .eq("user_id", userId)
        .eq("id", before.id)
        .neq("removal_reason", "remove");
      if (error) throw new Error(`putting the dish back on its list failed: ${error.message}`);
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
        .select("id, meal_log_id, rating, answer")
        .eq("user_id", userId)
        .in("meal_log_id", [...mealLogIds])
        .is("undone_at", null);
      if (error) throw new Error(`reading feedback failed: ${error.message}`);
      return new Map(
        (data ?? []).map((r) => [
          r.meal_log_id as string,
          { answer: answerOf(r.answer as string | null, r.rating as string | null), feedbackId: r.id as string },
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
