import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import type { SwipeView } from "../../../features/swipe/stack/types";
import { SwipeScreen } from "../../../features/swipe/stack/swipe-screen";
import { pageTitle } from "@/lib/site";
import { loadSwipeView } from "../../../server/swipe/load-view";
import { createServerSupabaseClient } from "../../../server/supabase/server";
import { PlaceholderCard } from "../../../ui";

export const metadata: Metadata = { title: pageTitle("Swipe") };

/**
 * Swipe tab (feature 03, issue #73). The server builds the batch in progress (or a new one) through the Swipe service,
 * whose cards come only from getEligibleDishes, and dresses each card from the eligibility result (dish, notes and the
 * user's rules for the diet tags and safety notes, AC-07-14, AC-07-15) and the places table; the client screen runs
 * the card stack and sends each swipe to /api/swipe.
 */
async function loadView(): Promise<SwipeView> {
  try {
    return await loadSwipeView(await createServerSupabaseClient());
  } catch (error) {
    console.error(`Swipe could not load: ${error instanceof Error ? error.message : String(error)}`);
    return { kind: "unavailable" };
  }
}

async function SwipeContent() {
  // Per user and per request: never prerendered at build time.
  await connection();
  return <SwipeScreen initial={await loadView()} />;
}

/** While the batch loads: the title and a card placeholder (DESIGN 5.12). */
function SwipeLoading() {
  return (
    <div className="flex flex-1 flex-col gap-4">
      <h1 className="flex h-navbar items-center justify-center text-headline text-label">Swipe</h1>
      <PlaceholderCard lines={4} />
    </div>
  );
}

export default function SwipePage() {
  return (
    <Suspense fallback={<SwipeLoading />}>
      <SwipeContent />
    </Suspense>
  );
}
