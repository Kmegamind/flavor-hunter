import { lookupResponse } from "../../../server/ai/lookup/lookup";
import { requestLookupDeps } from "../../../server/ai/lookup/supabase-deps";

/**
 * POST /api/lookup with `{ text, pick? }`: finds a favourite that is not in the catalog (AC-08-07..09), signed-in
 * users only. Answers `catalog` (confident catalog match, no AI call), `found` (stored as the user's own custom
 * dish, never recommended: AC-07-20), `choice` (up to 4 candidates), `not_found` or `error`.
 * See src/server/ai/lookup/lookup.ts.
 */
export async function POST(request: Request) {
  return lookupResponse(request, await requestLookupDeps());
}
