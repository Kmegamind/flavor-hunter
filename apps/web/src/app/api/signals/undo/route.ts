import { undoCardSignalResponse } from "../../../../server/signals/card-signals";
import { requestCardSignalDeps } from "../../../../server/signals/card-signals-deps";

/**
 * POST /api/signals/undo with `{ signalId }`: the card menu's Undo (toast or caption; PRD rule 4). `signalId` is a card
 * answer's id or a Save's Want to eat row id. Signed-in users only; 404 when nothing of the user's with that id is left
 * to undo. See src/server/signals/card-signals.ts.
 */
export async function POST(request: Request) {
  return undoCardSignalResponse(request, await requestCardSignalDeps());
}
