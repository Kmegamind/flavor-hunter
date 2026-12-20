import { ledgerRemoveResponse } from "../../../../server/ledger/actions";
import { requestLedgerActionDeps } from "../../../../server/ledger/supabase-deps";

/**
 * POST /api/ledger/remove with `{ list, dishId }`: Remove on a Loved or Want to try row, or Undo on a Not for me row
 * (issue 103; AC-05-19 to AC-05-21). Answers the undone signal ids for the toast's Undo. Signed-in users only; 404
 * when the dish is not on that list. See src/server/ledger/actions.ts.
 */
export async function POST(request: Request) {
  return ledgerRemoveResponse(request, await requestLedgerActionDeps());
}
