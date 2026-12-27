import { versionsResponse } from "../../../../server/picker/http";
import { requestPickerDeps } from "../../../../server/picker/supabase-deps";

/** POST /api/picker/versions: the other versions that pass the user's rules (AC-12-30). See src/server/picker/picker.ts. */
export async function POST(request: Request) {
  return versionsResponse(request, await requestPickerDeps());
}
