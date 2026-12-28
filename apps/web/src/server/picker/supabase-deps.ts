import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { getCatalogSnapshot, type CatalogSnapshot } from "../catalog/snapshot";
import { supabaseEligibilityDeps } from "../eligibility/supabase-deps";
import { createServerSupabaseClient } from "../supabase/server";
import { supabaseTodayUserContext } from "../today/supabase-deps";
import type { DishIngredientRow, PickerDeps } from "./picker";

/**
 * Picker dependencies on a Supabase client acting as the signed-in user (issue 282): row level security limits the
 * skip terms and version choices to the caller's own rows; `dish_ingredients` is readable by every signed-in user.
 * The catalog comes from the server's shared snapshot unless `catalog` is given (tests).
 */
export function supabasePickerDeps(
  client: SupabaseClient,
  catalog: () => Promise<CatalogSnapshot> = getCatalogSnapshot,
): PickerDeps {
  return {
    eligibility: supabaseEligibilityDeps(client, catalog),
    catalog,
    // The Taste of home flag of a version picked on a Today card (AC-02-36).
    userContext: supabaseTodayUserContext(client, catalog),
    async ingredients(dishId) {
      const { data, error } = await client
        .from("dish_ingredients")
        .select("dish_id, tier, position, ingredient, ingredient_norm, is_optional")
        .eq("dish_id", dishId);
      if (error) throw new Error(`reading the dish's ingredients failed: ${error.message}`);
      return (data ?? []) as DishIngredientRow[];
    },
    async addSkipTerms(userId, terms) {
      if (terms.length === 0) return;
      const { error } = await client
        .from("user_skip_terms")
        .upsert(
          terms.map((term) => ({ user_id: userId, term })),
          { onConflict: "user_id,term", ignoreDuplicates: true },
        );
      if (error) throw new Error(`saving the skip terms failed: ${error.message}`);
    },
    async insertVersionChoice(userId, choice) {
      const { data, error } = await client
        .from("user_version_choices")
        .insert({ user_id: userId, concept_id: choice.conceptId, version_id: choice.versionId })
        .select("id")
        .single();
      if (error || !data) throw new Error(`saving the version choice failed: ${error?.message ?? "no row"}`);
      return { id: data.id as string };
    },
    async undoVersionChoice(userId, choiceId) {
      const { data, error } = await client
        .from("user_version_choices")
        .update({ undone_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("id", choiceId)
        .is("undone_at", null)
        .select("id");
      if (error) throw new Error(`undoing the version choice failed: ${error.message}`);
      return (data ?? []).length > 0;
    },
    async versionChoiceUndone(userId, choiceId) {
      const { data, error } = await client
        .from("user_version_choices")
        .select("id")
        .eq("user_id", userId)
        .eq("id", choiceId)
        .not("undone_at", "is", null)
        .maybeSingle();
      if (error) throw new Error(`reading the version choice failed: ${error.message}`);
      return data !== null;
    },
  };
}

/** The dependencies for the current request (route handlers). */
export async function requestPickerDeps(): Promise<PickerDeps> {
  return supabasePickerDeps(await createServerSupabaseClient());
}
