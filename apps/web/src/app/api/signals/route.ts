import { cardSignalResponse } from "../../../server/signals/card-signals";
import { requestCardSignalDeps } from "../../../server/signals/card-signals-deps";

/**
 * POST /api/signals with `{ signal, dishId, segment, slot?, sessionId? }`: one Today card menu action (Not for me,
 * Too spicy, Too sweet, Has something I don't eat, Save to Want to eat; AC-02-26, AC-02-36, AC-02-42, AC-04-10,
 * AC-04-11). Not for me answers with the card's replacement (AC-02-27), Has something I don't eat with every shown
 * slot the new skip term changed (AC-07-18). Signed-in users only. See src/server/signals/card-signals.ts.
 */
export async function POST(request: Request) {
  return cardSignalResponse(request, await requestCardSignalDeps());
}
