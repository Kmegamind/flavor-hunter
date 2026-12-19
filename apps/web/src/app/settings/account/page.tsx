import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { AccountScreen } from "@/features/settings/account-screen";
import { signOutAction } from "@/features/settings/actions";
import { pageTitle } from "@/lib/site";
import { readAccount } from "@/server/settings/supabase-deps";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { PlaceholderCard } from "@/ui";

export const metadata: Metadata = { title: pageTitle("Account") };

/** Account (issue #92; AC-09-06; DESIGN 6.9), pushed from Settings: email, sign-in method and Sign out. */
export default function AccountPage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={2} tile={false} />}>
      <SignedInAccount />
    </Suspense>
  );
}

async function SignedInAccount() {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const account = await readAccount(supabase);
  if (!account) redirect("/welcome");
  return <AccountScreen account={account} signOut={signOutAction} />;
}
