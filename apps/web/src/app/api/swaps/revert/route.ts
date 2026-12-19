import { requestSwapDeps } from "../../../../server/swaps/supabase-deps";
import { revertSwapResponse } from "../../../../server/swaps/swaps";

/**
 * POST /api/swaps/revert with `{ swapId }`: "Back to {original}" (AC-02-21). Reverts the swap, logs swap_reverted
 * and answers with the slot's pick as re-checked now. Signed-in users only. See src/server/swaps/swaps.ts.
 */
export async function POST(request: Request) {
  return revertSwapResponse(request, await requestSwapDeps());
}
