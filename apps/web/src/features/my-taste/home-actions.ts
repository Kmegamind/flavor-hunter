"use server";

import { supabaseEventStore } from "../../server/events/supabase-store";
import { saveMyHomes, type SaveMyHomesResult } from "../../server/my-taste/homes";
import { supabaseOnboardingStore } from "../../server/onboarding/supabase-store";
import { getPlaces } from "../../server/places/places";
import { createServerSupabaseClient } from "../../server/supabase/server";

/**
 * Saves one Home screen change (issue 288, AC-05-32 to AC-05-35) as the signed-in user, so row level security keeps
 * the write to their own `user_homes` rows (AC-05-38); the input comes from the browser and is checked again in
 * src/server/my-taste/homes.ts, every code against the places table.
 */
export async function saveMyHomesAction(input: unknown): Promise<SaveMyHomesResult> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data } = await supabase.auth.getClaims();
    const userId = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
    if (!userId) return { ok: false, errorCode: "save_failed" };
    return await saveMyHomes(supabaseOnboardingStore(supabase), supabaseEventStore(supabase), userId, input, () =>
      getPlaces(supabase),
    );
  } catch (err) {
    console.error("homes were not saved:", err instanceof Error ? err.message : err);
    return { ok: false, errorCode: "save_failed" };
  }
}
