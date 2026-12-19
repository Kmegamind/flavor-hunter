import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { AllFlavorsScreen } from "@/features/bands/all-flavors-screen";
import type { ComfortZoneView } from "@/features/bands/model";
import { pageTitle } from "@/lib/site";
import { loadAllFlavors, openAllFlavors } from "@/server/bands/comfort-zone";
import { supabaseComfortZoneDeps } from "@/server/bands/supabase-deps";
import { sessionUserId } from "@/server/my-taste/supabase-deps";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { PlaceholderCard } from "@/ui";

export const metadata: Metadata = { title: pageTitle("All flavors") };

/**
 * All flavors (issue #88, AC-05-11; DESIGN 6.9), pushed from "Show all flavors" on My Taste. Per request: logs
 * `all_flavors_opened` and draws a band row for every dimension that carries ranking weight in the user's newest
 * profile snapshot.
 */
export default function AllFlavorsPage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={4} tile={false} />}>
      <AllFlavors />
    </Suspense>
  );
}

async function AllFlavors() {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) redirect("/welcome");

  const deps = supabaseComfortZoneDeps(supabase);
  const [, view] = await Promise.all([
    openAllFlavors(deps, userId),
    loadAllFlavors(deps, userId).then(
      (v): ComfortZoneView | null | "failed" => v,
      (err: unknown) => {
        console.error("All flavors could not load:", err instanceof Error ? err.message : err);
        return "failed" as const;
      },
    ),
  ]);
  return view === "failed" ? <AllFlavorsScreen view={null} failed /> : <AllFlavorsScreen view={view} />;
}
