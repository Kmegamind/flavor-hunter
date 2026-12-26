import { unhideTagResponse } from "../../../../../server/my-taste/tag-actions";
import { requestTagActionDeps } from "../../../../../server/my-taste/supabase-deps";

/**
 * POST /api/my-taste/tags/unhide with `{ tagId }`: the "Tag hidden." toast's Undo (issue 253; AC-05-28, PRD rule 4).
 * Signed-in users only. See src/server/my-taste/tag-actions.ts.
 */
export async function POST(request: Request) {
  return unhideTagResponse(request, await requestTagActionDeps());
}
