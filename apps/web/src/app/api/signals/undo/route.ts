import { undoCardSignalResponse } from "../../../../server/signals/card-signals";
import { requestCardSignalDeps } from "../../../../server/signals/card-signals-deps";

/**
 * POST /api/signals/undo with `{ signalId }`: the card menu toast's Undo (PRD rule 4). Signed-in users only; 404 when
 * there is no standing signal of the user's with that id. See src/server/signals/card-signals.ts.
 */
export async function POST(request: Request) {
  return undoCardSignalResponse(request, await requestCardSignalDeps());
}
