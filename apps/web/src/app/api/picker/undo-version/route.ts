import { undoVersionResponse } from "../../../../server/picker/http";
import { requestPickerDeps } from "../../../../server/picker/supabase-deps";

/** POST /api/picker/undo-version: Undo of a version pick (AC-02-36). See src/server/picker/picker.ts. */
export async function POST(request: Request) {
  return undoVersionResponse(request, await requestPickerDeps());
}
