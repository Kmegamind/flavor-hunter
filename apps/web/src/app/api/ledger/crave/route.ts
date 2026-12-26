import { ledgerCraveResponse } from "../../../../server/ledger/actions";
import { requestLedgerActionDeps } from "../../../../server/ledger/supabase-deps";

/**
 * POST /api/ledger/crave with `{ dishId, crave }`: the star toggle on a Liked row (issue 253; AC-05-19, AC-05-30).
 * Signed-in users only; 404 when the dish is not on Liked. See src/server/ledger/actions.ts.
 */
export async function POST(request: Request) {
  return ledgerCraveResponse(request, await requestLedgerActionDeps());
}
