import { placeSearchResponse } from "../../../../server/search/handlers";
import { requestSearchDeps } from "../../../../server/search/supabase-deps";

/**
 * GET /api/search/places?q= : places whose display name or alternative names match typed text (every place for
 * empty text), signed-in users only (AC-01-05). Names come from the `places` table only (AC-06-12).
 */
export async function GET(request: Request) {
  return placeSearchResponse(new URL(request.url), await requestSearchDeps());
}
