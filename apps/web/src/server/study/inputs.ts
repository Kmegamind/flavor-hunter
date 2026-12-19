import "server-only";

import { cookies } from "next/headers";

import { favouriteCardsResponse, type FavouritesDeps } from "../favourites/favourites";
import { supabaseFavouritesDeps } from "../favourites/supabase-deps";
import { getPlaces } from "../places/places";
import { getDishIndex } from "../search/catalog";
import { dishSearchResponse, placeSearchResponse, type SearchDeps } from "../search/handlers";
import { createAdminClient } from "../supabase/admin";
import type { StudyProfileStore } from "./profile";
import { supabaseStudyProfileStore } from "./rating-store";
import { currentParticipant, STUDY_COOKIE } from "./study";
import { supabaseStudyStore } from "./supabase-store";

/**
 * What the onboarding components ask the server while a rater answers them (issue #78, AC-11-30): the place search
 * of step 1, the dish search of step 2 and the rows for chosen favourites. The same handlers as onboarding 01
 * (src/server/search/, src/server/favourites/), with the rater's study id, from their cookie, in place of a signed-in
 * user. Raters have no account, so these routes live under /study (where the study cookie is sent) and log nothing.
 */

/** Search dependencies for a rater: the dish search prefers dishes from their home places, as for a user. */
export function studySearchDeps(studyId: string | null, profiles: StudyProfileStore): SearchDeps {
  const client = createAdminClient();
  return {
    userId: async () => studyId,
    homes: async (id) => [...((await profiles.read(id))?.homes ?? [])],
    dishIndex: () => getDishIndex(client),
    places: () => getPlaces(client),
  };
}

/** Favourite rows for a rater: catalog dishes only (raters have no custom dishes), and no favourite_added event. */
export function studyFavouritesDeps(studyId: string | null): FavouritesDeps {
  const catalog = supabaseFavouritesDeps(createAdminClient());
  return {
    userId: async () => studyId,
    catalogDishes: catalog.catalogDishes,
    customDishes: async () => [],
    places: catalog.places,
    logEvent: async () => {},
  };
}

/** The study id of the rater making this request (checked against the participants), or null. */
export async function requestStudyId(): Promise<string | null> {
  // Per request: read the cookie before anything else, so the route is never prerendered at build time.
  const cookieValue = (await cookies()).get(STUDY_COOKIE)?.value;
  return currentParticipant(supabaseStudyStore(createAdminClient()), cookieValue);
}

export async function studyDishSearchResponse(request: Request): Promise<Response> {
  const studyId = await requestStudyId();
  return dishSearchResponse(new URL(request.url), studySearchDeps(studyId, supabaseStudyProfileStore(createAdminClient())));
}

export async function studyPlaceSearchResponse(request: Request): Promise<Response> {
  const studyId = await requestStudyId();
  return placeSearchResponse(new URL(request.url), studySearchDeps(studyId, supabaseStudyProfileStore(createAdminClient())));
}

export async function studyFavouriteCardsResponse(request: Request): Promise<Response> {
  return favouriteCardsResponse(request, studyFavouritesDeps(await requestStudyId()));
}
