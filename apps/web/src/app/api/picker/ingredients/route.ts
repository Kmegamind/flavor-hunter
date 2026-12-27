import { ingredientsResponse } from "../../../../server/picker/http";
import { requestPickerDeps } from "../../../../server/picker/supabase-deps";

/** POST /api/picker/ingredients: the ingredient rows of a dish (AC-12-32). See src/server/picker/picker.ts. */
export async function POST(request: Request) {
  return ingredientsResponse(request, await requestPickerDeps());
}
