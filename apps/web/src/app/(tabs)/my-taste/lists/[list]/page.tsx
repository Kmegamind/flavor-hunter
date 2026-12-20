import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { LedgerListScreen } from "@/features/ledger/lists/list-screen";
import { LEDGER_LIST_META, LEDGER_LISTS, ledgerListFromSlug, type LedgerList, type LedgerRowView } from "@/features/ledger/model";
import { pageTitle } from "@/lib/site";
import { loadLedgerList, openLedgerList } from "@/server/ledger/ledger";
import { supabaseLedgerDeps } from "@/server/ledger/supabase-deps";
import { sessionUserId } from "@/server/my-taste/supabase-deps";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { PlaceholderCard, ToastProvider } from "@/ui";

type Params = { params: Promise<{ list: string }> };

/** The three lists are known at build time, so the page shell prerenders; the rows load per request. */
export function generateStaticParams() {
  return LEDGER_LISTS.map((l) => ({ list: LEDGER_LIST_META[l].slug }));
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const list = ledgerListFromSlug((await params).list);
  return { title: pageTitle(list ? LEDGER_LIST_META[list].title : "My Taste") };
}

/**
 * A ledger list (issue #90; AC-05-17, AC-05-18, AC-05-22; DESIGN 6.9 "List"), pushed from "Your lists" on My Taste:
 * /my-taste/lists/loved, /want-to-try or /not-for-me. Per request: logs `ledger_list_opened` and reads the rows,
 * newest first, each Loved and Want to try row with its action card when the dish fits the user's rules now
 * (getEligibleDishes; row actions, issue 103).
 */
export default async function LedgerListPage({ params }: Params) {
  const list = ledgerListFromSlug((await params).list);
  if (!list) notFound();
  return (
    <Suspense fallback={<PlaceholderCard lines={3} tile={false} />}>
      <OpenedList list={list} />
    </Suspense>
  );
}

async function OpenedList({ list }: { list: LedgerList }) {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) redirect("/welcome");

  const deps = supabaseLedgerDeps(supabase);
  const [, rows] = await Promise.all([
    openLedgerList(deps, userId, list),
    loadLedgerList(deps, userId, list).then(
      (r): LedgerRowView[] | "failed" => r,
      (err: unknown) => {
        console.error("a ledger list could not load:", err instanceof Error ? err.message : err);
        return "failed" as const;
      },
    ),
  ]);
  return (
    <ToastProvider>
      {rows === "failed" ? <LedgerListScreen list={list} rows={[]} failed /> : <LedgerListScreen list={list} rows={rows} />}
    </ToastProvider>
  );
}
