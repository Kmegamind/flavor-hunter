import { enrichResponse } from "../../../server/ai/enrich/enrich";
import { requestEnrichDeps } from "../../../server/ai/enrich/supabase-deps";

/**
 * POST /api/enrich with `{ dishIds }` (1-10, the Swipe batch): native names and one-line descriptions for the cards,
 * in one AI call (AC-08-23). Answers `{ enrichment: [{ dishId, nativeName, description }] }`; a null part means the
 * card keeps its catalog text. See src/server/ai/enrich/enrich.ts.
 */
export async function POST(request: Request) {
  return enrichResponse(request, await requestEnrichDeps());
}
