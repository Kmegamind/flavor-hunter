import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { supabaseRecipeDeps } from "../ai/recipe/supabase-deps";
import { getCatalogSnapshot, type CatalogSnapshot } from "../catalog/snapshot";
import { createServerSupabaseClient } from "../supabase/server";
import type { MyVersionDeps } from "./my-version";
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

/**
 * My version (AC-08-26) on a Supabase client acting as the signed-in user: the recipe deps (the shared eligibility
 * entry point, the AI call) plus `my_versions`, where row level security limits reads and writes to the caller's own
 * rows. The `adjustments` column must hold a JSON object, so the list of changes is stored as `{ "items": [...] }`
 * and unwrapped on read; the caller parses and re-checks everything it reads.
 */
export function supabaseMyVersionDeps(
  client: SupabaseClient,
  catalog: () => Promise<CatalogSnapshot> = getCatalogSnapshot,
  env: Record<string, string | undefined> = process.env,
): MyVersionDeps {
  return {
    ...supabaseRecipeDeps(client, catalog, env),
    async readMyVersion(userId, versionId) {
      const { data, error } = await client
        .from("my_versions")
        .select("adjustments, recipe, saved_at")
        .eq("user_id", userId)
        .eq("version_id", versionId)
        .maybeSingle();
      if (error) throw new Error(`reading my version failed: ${error.message}`);
      if (!data) return null;
      const stored = data.adjustments as unknown;
      const items =
        typeof stored === "object" && stored !== null && !Array.isArray(stored) && "items" in stored
          ? (stored as { items: unknown }).items
          : stored;
      return { adjustments: items, recipe: data.recipe as unknown, savedAt: String(data.saved_at) };
    },
    async writeMyVersion(userId, versionId, version) {
      const { error } = await client.from("my_versions").upsert(
        {
          user_id: userId,
          version_id: versionId,
          adjustments: { items: [...version.adjustments] },
          recipe: version.recipe,
          saved_at: new Date().toISOString(),
        },
        { onConflict: "user_id,version_id" },
      );
      if (error) throw new Error(`saving my version failed: ${error.message}`);
    },
  };
}

export async function requestMyVersionDeps(): Promise<MyVersionDeps> {
  return supabaseMyVersionDeps(await createServerSupabaseClient());
}
