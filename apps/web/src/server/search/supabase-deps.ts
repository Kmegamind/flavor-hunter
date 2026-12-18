import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { getPlaces } from "../places/places";
import { getHomes } from "../repos/onboarding";
import { createServerSupabaseClient } from "../supabase/server";
import { getDishIndex } from "./catalog";
import type { SearchDeps } from "./handlers";

/** Search dependencies on top of a Supabase client acting as the signed-in user (row level security applies). */
export function supabaseSearchDeps(client: SupabaseClient): SearchDeps {
  return {
    async userId() {
      // Verifies the session token (locally with asymmetric keys), cheap enough for type-ahead.
      try {
        const { data } = await client.auth.getClaims();
        return typeof data?.claims?.sub === "string" ? data.claims.sub : null;
      } catch {
        return null;
      }
    },
    homes: (userId) => getHomes(client, userId),
    dishIndex: () => getDishIndex(client),
    places: () => getPlaces(client),
  };
}

export async function requestSearchDeps(): Promise<SearchDeps> {
  return supabaseSearchDeps(await createServerSupabaseClient());
}
