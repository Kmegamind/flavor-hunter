import { recordBandsHelpOpened } from "../../../../server/bands/comfort-zone";
import { supabaseComfortZoneDeps } from "../../../../server/bands/supabase-deps";
import { sessionUserId } from "../../../../server/my-taste/supabase-deps";
import { createServerSupabaseClient } from "../../../../server/supabase/server";

/**
 * POST /api/my-taste/bands-help: logs `bands_help_opened` when the "What do these mean?" sheet opens (issue #88,
 * feature 05 analytics). No body. Signed-in users only: 401 otherwise, 204 when logged.
 */
export async function POST() {
  const client = await createServerSupabaseClient();
  const userId = await sessionUserId(client);
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  const ok = await recordBandsHelpOpened(supabaseComfortZoneDeps(client).logEvent, userId);
  return ok ? new Response(null, { status: 204 }) : Response.json({ error: "not_recorded" }, { status: 500 });
}
