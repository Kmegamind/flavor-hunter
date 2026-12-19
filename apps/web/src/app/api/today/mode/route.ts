import { supabaseEventStore } from "../../../../server/events/supabase-store";
import { createServerSupabaseClient } from "../../../../server/supabase/server";
import { supabaseTodayModeStore, todayModeResponse } from "../../../../server/today/mode";

/**
 * PUT /api/today/mode with `{ mode: "cook" | "eat_out" }`: remembers the Cook at home / Eat out segment the user
 * tapped on Today and logs mode_switched (AC-02-09). Signed-in users only. See src/server/today/mode.ts.
 */
export async function PUT(request: Request) {
  const client = await createServerSupabaseClient();
  return todayModeResponse(request, {
    async sessionUserId() {
      // Verifies the session token rather than trusting the cookie.
      try {
        const { data } = await client.auth.getClaims();
        return typeof data?.claims?.sub === "string" ? data.claims.sub : null;
      } catch {
        return null;
      }
    },
    store: supabaseTodayModeStore(client),
    events: supabaseEventStore(client),
  });
}
