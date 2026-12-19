import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Meal logs and stamps in the database (issue #69). This is the only module that inserts into `public.meal_logs`
 * (Eat this is the only way to log a meal and the only source of stamps, PRD rule 6.5, AC-06-01); the boundary test
 * in ./boundary.test.ts keeps it that way. Stamps are not written anywhere: `public.stamps` is a view over the meal
 * logs that were not undone (migration 20261218160000_user_activity_tables.sql).
 *
 * Runs with a Supabase client acting as the signed-in user, so row level security limits every read and write to
 * the caller's own rows. Tested against the local stack in tests/db/passport.test.ts.
 */

export const MEAL_SOURCES = ["today", "recipe", "swipe", "want_to_try"] as const;
export type MealSource = (typeof MEAL_SOURCES)[number];

export interface MealLog {
  readonly id: string;
  readonly dishId: string;
  /** The meal time (ISO 8601). */
  readonly eatenAt: string;
}

/** One row of the `stamps` view. */
export interface StampRow {
  readonly dishId: string;
  readonly count: number;
  readonly firstEatenAt: string;
  readonly lastEatenAt: string;
}

/** A meal log as written by Eat this; `replayed` is true when the idempotency key was already stored (issue 193). */
export interface InsertedMealLog extends MealLog {
  readonly replayed: boolean;
}

export interface MealLogStore {
  /**
   * Writes one meal log. With an idempotency key the user has already used, writes nothing and returns the stored
   * row with `replayed: true`; the unique index on (user_id, idempotency_key) guarantees this under concurrency.
   */
  insert(userId: string, dishId: string, source: MealSource, idempotencyKey?: string | null): Promise<InsertedMealLog>;
  /** Sets undone_at on a meal log that is not undone yet; null when there is none with that id for this user. */
  undo(userId: string, mealLogId: string): Promise<{ id: string; dishId: string } | null>;
  stamps(userId: string): Promise<StampRow[]>;
  /** The meal logs eaten at or after `sinceIso` that are not undone, oldest first (issue #70). */
  since(userId: string, sinceIso: string): Promise<MealLog[]>;
}

const iso = (value: string) => new Date(value).toISOString();
/** Postgres unique_violation. */
const UNIQUE_VIOLATION = "23505";

export function supabaseMealLogStore(client: SupabaseClient): MealLogStore {
  return {
    async insert(userId, dishId, source, idempotencyKey = null) {
      const row = (r: { id: unknown; dish_id: unknown; eaten_at: unknown }, replayed: boolean) => ({
        id: r.id as string,
        dishId: r.dish_id as string,
        eatenAt: iso(r.eaten_at as string),
        replayed,
      });
      // The column is sent only with a key, so a request without one works on a database without the column.
      const key = idempotencyKey ? { idempotency_key: idempotencyKey } : {};
      const { data, error } = await client
        .from("meal_logs")
        .insert({ user_id: userId, dish_id: dishId, source, ...key })
        .select("id, dish_id, eaten_at")
        .single();
      if (data && !error) return row(data, false);
      // A key this user already used: the unique index refused the row, so read the first request's row instead.
      // (A plain insert, not an upsert: PostgREST's on_conflict cannot name the partial index's predicate.)
      if (idempotencyKey !== null && error?.code === UNIQUE_VIOLATION) {
        const stored = await client
          .from("meal_logs")
          .select("id, dish_id, eaten_at")
          .eq("user_id", userId)
          .eq("idempotency_key", idempotencyKey)
          .single();
        if (stored.data && !stored.error) return row(stored.data, true);
        throw new Error(`reading the stored meal log failed: ${stored.error?.message ?? "no row"}`);
      }
      throw new Error(`writing the meal log failed: ${error?.message ?? "no row"}`);
    },
    async undo(userId, mealLogId) {
      const { data, error } = await client
        .from("meal_logs")
        .update({ undone_at: new Date().toISOString() })
        .eq("id", mealLogId)
        .eq("user_id", userId)
        .is("undone_at", null)
        .select("id, dish_id");
      if (error) throw new Error(`undoing the meal log failed: ${error.message}`);
      const row = data?.[0];
      return row ? { id: row.id as string, dishId: row.dish_id as string } : null;
    },
    async since(userId, sinceIso) {
      const { data, error } = await client
        .from("meal_logs")
        .select("id, dish_id, eaten_at")
        .eq("user_id", userId)
        .is("undone_at", null)
        .gte("eaten_at", sinceIso)
        .order("eaten_at", { ascending: true });
      if (error) throw new Error(`reading today's meal logs failed: ${error.message}`);
      return (data ?? []).map((r) => ({
        id: r.id as string,
        dishId: r.dish_id as string,
        eatenAt: iso(r.eaten_at as string),
      }));
    },
    async stamps(userId) {
      const { data, error } = await client
        .from("stamps")
        .select("dish_id, eat_count, first_eaten_at, last_eaten_at")
        .eq("user_id", userId);
      if (error) throw new Error(`reading stamps failed: ${error.message}`);
      return (data ?? []).map((r) => ({
        dishId: r.dish_id as string,
        count: Number(r.eat_count),
        firstEatenAt: iso(r.first_eaten_at as string),
        lastEatenAt: iso(r.last_eaten_at as string),
      }));
    },
  };
}
