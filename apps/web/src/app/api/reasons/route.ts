import { reasonsResponse } from "../../../server/ai/reasons/reasons";
import { requestReasonsDeps } from "../../../server/ai/reasons/supabase-deps";

/**
 * POST /api/reasons with `{ dishIds }` (1-6): the "Why this" reasons for the picks on screen, in one AI call
 * (AC-08-10). Answers `{ reasons: [{ dishId, template, ai }] }`; `ai` is null when the generated reason was missing,
 * failed a check or was reported (the card keeps its template). See src/server/ai/reasons/reasons.ts.
 */
export async function POST(request: Request) {
  return reasonsResponse(request, await requestReasonsDeps());
}
