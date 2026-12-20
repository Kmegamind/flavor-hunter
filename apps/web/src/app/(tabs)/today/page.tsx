import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import type { TodayPlace } from "@/features/today/card-model";
import { TODAY_START_PARAM, todayStartToken } from "@/features/today/start";
import { TodayScreen } from "@/features/today/today-screen";
import { pageTitle } from "@/lib/site";
import { supabaseEventStore } from "@/server/events/supabase-store";
import { getPlaces } from "@/server/places/places";
import { placeHitOf } from "@/server/search/places";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { recordTodayOpened } from "@/server/today/opened";
import { readStoredTodayMode, supabaseTodayModeStore } from "@/server/today/mode";
import { PlaceholderCard } from "@/ui";

export const metadata: Metadata = { title: pageTitle("Today") };

/**
 * Today tab (feature 02, issue #66). The screen itself is a client component (src/features/today/today-screen.tsx);
 * this page reads, per request, what it needs from the server: the places table for the cards' place names and
 * flags (AC-06-12), and logs today_opened. `?start=<token>` (onboarding reveal AC-01-23, Swipe's "See new picks"
 * AC-03-18) makes the screen load picks at once.
 */
export default function TodayPage({ searchParams }: PageProps<"/today">) {
  return (
    <Suspense
      fallback={
        <>
          <h1 className="mt-2 pt-navbar text-large-title text-label">Today</h1>
          <div className="mt-6">
            <PlaceholderCard lines={2} tile={false} />
          </div>
        </>
      }
    >
      <OpenedToday searchParams={searchParams} />
    </Suspense>
  );
}

async function OpenedToday({ searchParams }: Pick<PageProps<"/today">, "searchParams">) {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.auth.getClaims();
  const userId = typeof data?.claims?.sub === "string" ? data.claims.sub : null;
  if (!userId) redirect("/welcome");

  const [places, , storedMode] = await Promise.all([
    getPlaces(supabase).then(
      (index): TodayPlace[] => index.rows.map(placeHitOf),
      (err: unknown): TodayPlace[] => {
        // Cards then show the cuisine region with the map-pin mark; never a made-up place name.
        console.error("Today could not read places:", err instanceof Error ? err.message : err);
        return [];
      },
    ),
    recordTodayOpened(supabaseEventStore(supabase), userId, { hasPicks: false }),
    // The Cook at home / Eat out choice the user last tapped, or null for the default (AC-02-09). Never throws.
    readStoredTodayMode(supabaseTodayModeStore(supabase), userId),
  ]);

  const start = todayStartToken((await searchParams)[TODAY_START_PARAM]);
  return <TodayScreen places={places} start={start} storedMode={storedMode} />;
}
