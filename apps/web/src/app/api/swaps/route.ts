import { requestSwapDeps } from "../../../server/swaps/supabase-deps";
import { swapResponse } from "../../../server/swaps/swaps";

/**
 * POST /api/swaps with `{ sessionId, slot, dishId, kind }`: swaps a Today card's original pick for the best eligible
 * dish of that kind, stores the swap and logs swap_applied (AC-02-21, AC-02-22). Signed-in users only. See
 * src/server/swaps/swaps.ts.
 */
export async function POST(request: Request) {
  return swapResponse(request, await requestSwapDeps());
}
