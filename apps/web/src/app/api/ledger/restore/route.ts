import { ledgerRestoreResponse } from "../../../../server/ledger/actions";
import { requestLedgerActionDeps } from "../../../../server/ledger/supabase-deps";

/**
 * POST /api/ledger/restore with `{ signalIds }`: the ledger toast's Undo (PRD rule 4, issue 103). Puts back the
 * signals a Remove or Undo took away a moment ago. Signed-in users only; 404 when nothing could be restored.
 */
export async function POST(request: Request) {
  return ledgerRestoreResponse(request, await requestLedgerActionDeps());
}
