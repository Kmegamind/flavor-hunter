import { cardSignalResponse } from "../../../server/signals/card-signals";
import { requestCardSignalDeps } from "../../../server/signals/card-signals-deps";

/**
 * POST /api/signals with `{ signal, dishId, segment, slot?, sessionId? }`: one Today card menu signal (Not for me,
 * Too spicy, Too mild, Too heavy, Save for later; AC-02-26, AC-04-10, AC-04-11). Not for me answers with the card's
 * replacement (AC-02-27). Signed-in users only. See src/server/signals/card-signals.ts.
 */
export async function POST(request: Request) {
  return cardSignalResponse(request, await requestCardSignalDeps());
}
