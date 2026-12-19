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

export interface MealLogStore {
  insert(userId: string, dishId: string, source: MealSource): Promise<MealLog>;
  /** Sets undone_at on a meal log that is not undone yet; null when there is none with that id for this user. */
  undo(userId: string, mealLogId: string): Promise<{ id: string; dishId: string } | null>;
  stamps(userId: string): Promise<StampRow[]>;
  /** The meal logs eaten at or after `sinceIso` that are not undone, oldest first (issue #70). */
  since(userId: string, sinceIso: string): Promise<MealLog[]>;
}

const iso = (value: string) => new Date(value).toISOString();

export function supabaseMealLogStore(client: SupabaseClient): MealLogStore {
  return {
    async insert(userId, dishId, source) {
      const { data, error } = await client
        .from("meal_logs")
        .insert({ user_id: userId, dish_id: dishId, source })
        .select("id, dish_id, eaten_at")
        .single();
      if (error || !data) throw new Error(`writing the meal log failed: ${error?.message ?? "no row"}`);
      return { id: data.id as string, dishId: data.dish_id as string, eatenAt: iso(data.eaten_at as string) };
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
