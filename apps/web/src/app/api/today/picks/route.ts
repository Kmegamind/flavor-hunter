import { todayPicksResponse } from "../../../../server/today/picks";
import { requestTodayPicksDeps } from "../../../../server/today/supabase-deps";

/**
 * POST /api/today/picks with `{ hunger, mode, isRefresh?, utcOffsetMinutes? }`: builds the six Today picks from the
 * user's eligible dishes, stores them as a Today session and logs picks_shown (AC-02-03, AC-02-04). Signed-in users
 * only. See src/server/today/picks.ts.
 */
export async function POST(request: Request) {
  return todayPicksResponse(request, await requestTodayPicksDeps());
}
