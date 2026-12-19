import { reportResponse } from "../../../../server/ai/reasons/reasons";
import { requestReasonsDeps } from "../../../../server/ai/reasons/supabase-deps";

/** POST /api/reasons/report with `{ dishId, text }`: "Report this reason" (AC-08-14). */
export async function POST(request: Request) {
  return reportResponse(request, await requestReasonsDeps());
}
