import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createServerSupabaseClient } from "../supabase/server";
import type { RecipeStateDeps, RecipeStateRow } from "./state";

/**
 * `recipe_state` on a Supabase client acting as the signed-in user: row level security limits reads and writes to the
 * caller's own rows. getUser() asks the Auth server to verify the session instead of trusting the cookie.
 */
export function supabaseRecipeStateDeps(client: SupabaseClient): RecipeStateDeps {
  return {
    async userId() {
      const { data, error } = await client.auth.getUser();
      return error || !data.user ? null : data.user.id;
    },
    now: () => new Date(),
    async read(userId, dishId, day) {
      const { data, error } = await client
        .from("recipe_state")
        .select("servings, ticks, adjustments")
        .eq("user_id", userId)
        .eq("dish_id", dishId)
        .eq("day", day)
        .maybeSingle();
      if (error) throw new Error(`reading recipe state failed: ${error.message}`);
      if (!data) return null;
      return {
        userId,
        dishId,
        day,
        servings: data.servings as number,
        ticks: (data.ticks as string[] | null) ?? [],
        // Checked again by the caller (parseAdjustments); a row it cannot read counts as no changes.
        adjustments: (data.adjustments as RecipeStateRow["adjustments"] | null) ?? [],
      };
    },
    async write(row) {
      const { error } = await client.from("recipe_state").upsert(
        {
          user_id: row.userId,
          dish_id: row.dishId,
          day: row.day,
          servings: row.servings,
          ticks: [...row.ticks],
          // Left out when not sent, so the upsert keeps the stored changes.
          ...(row.adjustments ? { adjustments: [...row.adjustments] } : {}),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id,dish_id,day" },
      );
      if (error) throw new Error(`saving recipe state failed: ${error.message}`);
    },
  };
}

export async function requestRecipeStateDeps(): Promise<RecipeStateDeps> {
  return supabaseRecipeStateDeps(await createServerSupabaseClient());
}
