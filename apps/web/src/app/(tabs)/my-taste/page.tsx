import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { ComfortZoneSection } from "@/features/bands/comfort-zone";
import { RecentlyEaten } from "@/features/feedback/recent/recently-eaten";
import { LedgerListsSection } from "@/features/ledger/lists-section";
import { MyRulesSummaryRow } from "@/features/my-rules/summary-row";
import type { MyTasteResult } from "@/features/my-taste/model";
import { MyTasteScreen } from "@/features/my-taste/my-taste-screen";
import type { PassportStampsView } from "@/features/passport/model";
import { pageTitle } from "@/lib/site";
import { loadComfortZone } from "@/server/bands/comfort-zone";
import { supabaseComfortZoneDeps } from "@/server/bands/supabase-deps";
import { loadRecentlyEaten } from "@/server/feedback/recent";
import { supabaseRecentlyEatenDeps } from "@/server/feedback/supabase-deps";
import { loadMyTaste, openMyTaste } from "@/server/my-taste/my-taste";
import { cacheOwnerKey, sessionUserId, supabaseMyTasteDeps } from "@/server/my-taste/supabase-deps";
import { loadPassportStamps } from "@/server/passport/passport-view";
import { lastStampsSeenAt } from "@/server/passport/stamps-seen";
import { supabasePassportViewDeps } from "@/server/passport/view-deps";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { PlaceholderCard } from "@/ui";

export const metadata: Metadata = { title: pageTitle("My Taste") };

/**
 * My Taste tab (features 05, 06; issue #87; DESIGN 6.8). Per request: clears the tab's badge and logs
 * my_taste_opened (AC-05-24), then loads the identity card data. The comfort zone (issue #88) is read before the
 * visit is logged, so its one-time "Changed" compares with what the user saw last time (AC-05-07); so is the last My
 * Taste or Passport visit, so a stamp first earned since then plays stamp-in once (AC-06-05). A failed load renders
 * the screen's error state, which shows the browser's last good copy read-only when there is one (AC-05-25).
 */
export default function MyTastePage() {
  return (
    <Suspense
      fallback={
        <>
          <h1 className="mt-2 pt-navbar text-large-title text-label">My Taste</h1>
          <div className="mt-4 flex flex-col gap-8">
            <PlaceholderCard lines={4} tile={false} />
            <PlaceholderCard lines={2} tile={false} />
          </div>
        </>
      }
    >
      <OpenedMyTaste />
    </Suspense>
  );
}

async function OpenedMyTaste() {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) redirect("/welcome");

  const deps = supabaseMyTasteDeps(supabase);
  const comfortDeps = supabaseComfortZoneDeps(supabase);
  // The last My Taste or Passport visit, read before this one is logged; a failed read marks no stamp new (undefined).
  const seenAt = lastStampsSeenAt(supabase, userId).catch((err: unknown): string | null | undefined => {
    console.error("the last stamps visit could not be read:", err instanceof Error ? err.message : err);
    return undefined;
  });
  // The comfort zone reads the previous visit, so this visit is logged only after it has (AC-05-07).
  const bands = loadComfortZone(comfortDeps, userId).catch((err: unknown) => {
    console.error("the comfort zone could not load:", err instanceof Error ? err.message : err);
    return "failed" as const;
  });
  // Recently eaten (issue #85): feedback is reached here, never by a pop-up. A failed read hides the group.
  const recent = loadRecentlyEaten(supabaseRecentlyEatenDeps(supabase), userId).catch((err: unknown) => {
    console.error("Recently eaten could not load:", err instanceof Error ? err.message : err);
    return [];
  });
  // The Food passport stamps (issue #91). A failed read falls back to the counts line.
  const stamps = seenAt.then((seen) => loadPassportStamps(supabasePassportViewDeps(supabase), userId, { seenAt: seen })).catch(
    (err: unknown): PassportStampsView | null => {
      console.error("the Food passport could not load:", err instanceof Error ? err.message : err);
      return null;
    },
  );
  const [comfortZone, , result, recentMeals, passport] = await Promise.all([
    bands,
    Promise.all([bands, seenAt]).then(() => openMyTaste(deps, userId)),
    loadMyTaste(deps, userId).then(
      (data): MyTasteResult => ({ ok: true, data }),
      (err: unknown): MyTasteResult => {
        console.error("My Taste could not load:", err instanceof Error ? err.message : err);
        return { ok: false };
      },
    ),
    recent,
    stamps,
  ]);
  return (
    <MyTasteScreen
      result={result}
      cacheOwner={cacheOwnerKey(userId)}
      rulesRow={<MyRulesSummaryRow />}
      comfortZone={<ComfortZoneSection view={comfortZone === "failed" ? null : (comfortZone ?? { rows: [] })} />}
      recentlyEaten={<RecentlyEaten meals={recentMeals} />}
      lists={<LedgerListsSection />}
      passport={passport}
    />
  );
}
