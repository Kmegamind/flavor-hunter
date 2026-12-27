import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { saveMyHomesAction } from "@/features/my-taste/home-actions";
import { HomeLoadError, HomeScreen } from "@/features/my-taste/home-screen";
import { pageTitle } from "@/lib/site";
import { loadMyHomes, type MyHomeRow } from "@/server/my-taste/homes";
import { sessionUserId } from "@/server/my-taste/supabase-deps";
import { getPlaces } from "@/server/places/places";
import { getHomes } from "@/server/repos/onboarding";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { PlaceholderCard } from "@/ui";

export const metadata: Metadata = { title: pageTitle("Home") };

/**
 * The Home screen (issue 288; feature 05 AC-05-32 to AC-05-38; DESIGN 6.9a), pushed from the Home row on My Taste
 * (MY_HOME_HREF). The signed-in user's `user_homes` rows and the places table are read per request (AC-05-38); the
 * screen saves each change itself. A failed read shows the error view with Try again.
 */
export default function MyHomePage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={2} tile={false} />}>
      <SavedHomes />
    </Suspense>
  );
}

async function SavedHomes() {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) redirect("/welcome");

  let homes: MyHomeRow[];
  try {
    homes = await loadMyHomes({ homes: (id) => getHomes(supabase, id), places: () => getPlaces(supabase) }, userId);
  } catch (err) {
    console.error("the homes could not load:", err instanceof Error ? err.message : err);
    return <HomeLoadError />;
  }
  return <HomeScreen initial={homes} save={saveMyHomesAction} />;
}
