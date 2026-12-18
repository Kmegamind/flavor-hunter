import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { getCatalogSnapshot, type CatalogSnapshot } from "../catalog/snapshot";
import { supabaseEventStore } from "../events/supabase-store";
import { getUserRules } from "../repos/onboarding";
import { createServerSupabaseClient } from "../supabase/server";
import type { EligibilityDeps } from "./service";

/**
 * Eligibility dependencies on top of a Supabase client acting as the signed-in user (row level security applies to
 * the rules and the event). The catalog comes from the server's shared snapshot unless `catalog` is given (tests).
 */
export function supabaseEligibilityDeps(
  client: SupabaseClient,
  catalog: () => Promise<CatalogSnapshot> = getCatalogSnapshot,
): EligibilityDeps {
  return {
    async sessionUserId() {
      // Verifies the session token rather than trusting the cookie.
      try {
        const { data } = await client.auth.getClaims();
        return typeof data?.claims?.sub === "string" ? data.claims.sub : null;
      } catch {
        return null;
      }
    },
    userRules: (userId) => getUserRules(client, userId),
    catalog,
    events: supabaseEventStore(client),
  };
}

/** The dependencies for the current request (server components, route handlers, server actions). */
export async function requestEligibilityDeps(): Promise<EligibilityDeps> {
  return supabaseEligibilityDeps(await createServerSupabaseClient());
}
