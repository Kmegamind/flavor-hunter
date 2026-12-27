import { hideTagResponse } from "../../../../../server/my-taste/tag-actions";
import { requestTagActionDeps } from "../../../../../server/my-taste/supabase-deps";

/**
 * POST /api/my-taste/tags/hide with `{ tagId }`: "Not right" on a taste-profile tag (issue 253; AC-05-28, AC-12-20).
 * Signed-in users only. See src/server/my-taste/tag-actions.ts.
 */
export async function POST(request: Request) {
  return hideTagResponse(request, await requestTagActionDeps());
}
