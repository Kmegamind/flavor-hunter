import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import type { PassportView } from "@/features/passport/model";
import { PassportScreen } from "@/features/passport/passport-screen";
import { pageTitle } from "@/lib/site";
import { sessionUserId } from "@/server/my-taste/supabase-deps";
import { loadPassport, openPassport } from "@/server/passport/passport-view";
import { lastStampsSeenAt } from "@/server/passport/stamps-seen";
import { supabasePassportViewDeps } from "@/server/passport/view-deps";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { PlaceholderCard, ToastProvider } from "@/ui";

export const metadata: Metadata = { title: pageTitle("Passport") };

/**
 * The full Passport (issue #91; AC-06-09 to AC-06-11; DESIGN 6.9), pushed from "See all" on My Taste. Per request:
 * reads the stamps and the Want to try dishes (only those getEligibleDishes hands out on the `eat_this` surface) and
 * logs `passport_opened`. A stamp earned since the last My Taste or Passport visit (read before this visit is logged)
 * plays stamp-in once (AC-06-05). A failed read shows one quiet line.
 */
export default function PassportPage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={4} tile={false} />}>
      <Passport />
    </Suspense>
  );
}

async function Passport() {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) redirect("/welcome");

  const deps = supabasePassportViewDeps(supabase);
  // The last visit, read before this one is logged; a failed read marks no stamp new (undefined).
  const seenAt = await lastStampsSeenAt(supabase, userId).catch((err: unknown): string | null | undefined => {
    console.error("the last stamps visit could not be read:", err instanceof Error ? err.message : err);
    return undefined;
  });
  const view = await loadPassport(deps, userId, { seenAt }).catch((err: unknown): PassportView | null => {
    console.error("the Passport could not load:", err instanceof Error ? err.message : err);
    return null;
  });
  if (view) await openPassport(deps, userId, view);
  return (
    <ToastProvider>
      <PassportScreen view={view} />
    </ToastProvider>
  );
}
