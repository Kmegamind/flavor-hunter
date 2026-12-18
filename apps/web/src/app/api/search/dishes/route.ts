import { dishSearchResponse } from "../../../../server/search/handlers";
import { requestSearchDeps } from "../../../../server/search/supabase-deps";

/**
 * GET /api/search/dishes?q= : up to 5 catalog dishes for typed text, signed-in users only (AC-08-07, AC-01-10).
 * See src/server/search/dishes.ts for the match tiers.
 */
export async function GET(request: Request) {
  return dishSearchResponse(new URL(request.url), await requestSearchDeps());
}
