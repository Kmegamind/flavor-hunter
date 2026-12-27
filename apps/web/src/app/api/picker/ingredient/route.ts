import { pickIngredientResponse } from "../../../../server/picker/http";
import { requestPickerDeps } from "../../../../server/picker/supabase-deps";

/** POST /api/picker/ingredient: store a picked ingredient as skip terms (AC-07-26, AC-12-32). See src/server/picker/picker.ts. */
export async function POST(request: Request) {
  return pickIngredientResponse(request, await requestPickerDeps());
}
