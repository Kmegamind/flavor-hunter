import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { saveMyFavouriteAction } from "@/features/my-taste/favourites-actions";
import { FavouritesLoadError, FavouritesScreen } from "@/features/my-taste/favourites-screen";
import { pageTitle } from "@/lib/site";
import { loadMyFavourites, type MyFavouriteRow } from "@/server/my-taste/favourites";
import { sessionUserId, supabaseLoadMyFavouritesDeps } from "@/server/my-taste/supabase-deps";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { PlaceholderCard } from "@/ui";

export const metadata: Metadata = { title: pageTitle("Favourites") };

/**
 * The Favourites screen (issue 309; feature 05 AC-05-41 to AC-05-43; DESIGN 6.9b), pushed from the Favourites row on
 * My Taste (MY_FAVOURITES_HREF). The signed-in user's `user_favourites` rows, named from `dishes` or their own
 * `custom_dishes`, are read per request (AC-05-43); the screen saves each change itself. A failed read shows the error
 * view with Try again.
 */
export default function MyFavouritesPage() {
  return (
    <Suspense fallback={<PlaceholderCard lines={2} tile={false} />}>
      <SavedFavourites />
    </Suspense>
  );
}

async function SavedFavourites() {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) redirect("/welcome");

  let favourites: MyFavouriteRow[];
  try {
    favourites = await loadMyFavourites(supabaseLoadMyFavouritesDeps(supabase), userId);
  } catch (err) {
    console.error("the favourites could not load:", err instanceof Error ? err.message : err);
    return <FavouritesLoadError />;
  }
  return <FavouritesScreen initial={favourites} save={saveMyFavouriteAction} />;
}
