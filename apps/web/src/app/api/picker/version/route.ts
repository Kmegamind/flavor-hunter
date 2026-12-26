import { pickVersionResponse } from "../../../../server/picker/http";
import { requestPickerDeps } from "../../../../server/picker/supabase-deps";

/** POST /api/picker/version: store a picked version as the version choice (AC-11-54, AC-12-05). See src/server/picker/picker.ts. */
export async function POST(request: Request) {
  return pickVersionResponse(request, await requestPickerDeps());
}
