"use server";

import { supabaseEventStore } from "../../server/events/supabase-store";
import { saveMyFavourite, type SaveMyFavouriteResult } from "../../server/my-taste/favourites";
import { supabaseMyFavouritesStore } from "../../server/my-taste/supabase-deps";
import { createServerSupabaseClient } from "../../server/supabase/server";

/**
 * Saves one Favourites screen change (issue 309, AC-05-42) as the signed-in user, so row level security keeps the
 * single-row write to their own `user_favourites` rows (AC-05-43); the input comes from the browser and is checked
 * again in src/server/my-taste/favourites.ts.
 */
export async function saveMyFavouriteAction(input: unknown): Promise<SaveMyFavouriteResult> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data } = await supabase.auth.getClaims();
    const userId = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
    if (!userId) return { ok: false, errorCode: "save_failed" };
    return await saveMyFavourite(supabaseMyFavouritesStore(supabase), supabaseEventStore(supabase), userId, input);
  } catch (err) {
    console.error("the favourite was not saved:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "save_failed" };
  }
}
