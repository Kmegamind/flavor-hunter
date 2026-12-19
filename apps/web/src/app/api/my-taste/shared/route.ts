import { recordIdentityShared } from "../../../../server/my-taste/my-taste";
import { sessionUserId, supabaseMyTasteDeps } from "../../../../server/my-taste/supabase-deps";
import { createServerSupabaseClient } from "../../../../server/supabase/server";

/**
 * POST /api/my-taste/shared: logs `identity_shared` after the identity card was shared or copied (AC-05-04). No body;
 * the shared text never reaches the server. Signed-in users only: 401 otherwise, 204 when logged.
 */
export async function POST() {
  const client = await createServerSupabaseClient();
  const userId = await sessionUserId(client);
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  const ok = await recordIdentityShared(supabaseMyTasteDeps(client).logEvent, userId);
  return ok ? new Response(null, { status: 204 }) : Response.json({ error: "not_recorded" }, { status: 500 });
}
