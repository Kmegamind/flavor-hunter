import { sessionUserId } from "../../server/my-taste/supabase-deps";
import { loadLedgerCounts } from "../../server/ledger/ledger";
import { supabaseLedgerDeps } from "../../server/ledger/supabase-deps";
import { createServerSupabaseClient } from "../../server/supabase/server";

import { LedgerListsSectionView } from "./lists-section-view";
import type { LedgerCounts } from "./model";

/**
 * "Your lists" for the My Taste page (issue #90, AC-05-17). A server component with no props: it reads the signed-in
 * user's list counts per request; My Taste only places it. When the counts cannot be read the rows still show and
 * still push their lists.
 */
export async function LedgerListsSection() {
  let counts: LedgerCounts | null = null;
  try {
    const supabase = await createServerSupabaseClient();
    const userId = await sessionUserId(supabase);
    if (userId) counts = await loadLedgerCounts(supabaseLedgerDeps(supabase), userId);
  } catch (err) {
    console.error("the list counts could not be read:", err instanceof Error ? err.message : err);
  }
  return <LedgerListsSectionView counts={counts} />;
}
