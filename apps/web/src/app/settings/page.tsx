import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { deleteAccountAction } from "@/features/delete-account/actions";
import { saveDisplayNameAction } from "@/features/settings/actions";
import { SettingsLoadError } from "@/features/settings/load-error";
import { SettingsScreen } from "@/features/settings/settings-screen";
import { startOverAction } from "@/features/start-over/actions";
import { pageTitle } from "@/lib/site";
import { sessionUserId } from "@/server/my-taste/supabase-deps";
import { readDisplayName } from "@/server/settings/supabase-deps";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { PlaceholderCard } from "@/ui";

export const metadata: Metadata = { title: pageTitle("Settings") };

/** Settings (issue #92; AC-05-23; DESIGN 6.9), pushed from My Taste's Settings bar button. */
export default function SettingsPage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={2} tile={false} />}>
      <SavedSettings />
    </Suspense>
  );
}

async function SavedSettings() {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) redirect("/welcome");

  let name: string | null;
  try {
    name = await readDisplayName(supabase, userId);
  } catch (err) {
    console.error("Settings could not load:", err instanceof Error ? err.message : err);
    return <SettingsLoadError title="Couldn't load your settings." />;
  }
  return (
    <SettingsScreen
      initialName={name}
      save={saveDisplayNameAction}
      startOver={startOverAction}
      deleteAccount={deleteAccountAction}
    />
  );
}
