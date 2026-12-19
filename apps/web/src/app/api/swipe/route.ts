import { connection } from "next/server";

import { swipeStateResponse } from "../../../server/swipe/handlers";
import { requestSwipeDeps } from "../../../server/swipe/supabase-store";

/**
 * GET /api/swipe: the Swipe batch in progress (resumed at the same card, AC-03-05), a new batch, the Picks Refreshed
 * data of a batch that was just applied, or out of cards. Signed-in users only. See src/server/swipe/.
 */
export async function GET() {
  // Per user and per request: never prerendered at build time.
  await connection();
  return swipeStateResponse(await requestSwipeDeps());
}
