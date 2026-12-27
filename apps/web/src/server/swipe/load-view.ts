import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { SwipeView } from "../../features/swipe/stack/types";
import { getEligibleDishes } from "../eligibility/service";
import { getPlaces, placeIndex } from "../places/places";
import { NO_ELIGIBLE_DISHES, swipeView } from "./cards";
import { supabaseSwipeDeps } from "./supabase-store";
import { getSwipeState } from "./swipe";

/**
 * The signed-in user's Swipe view: the batch in progress or a new one from the Swipe service, whose cards come only
 * from getEligibleDishes, each dressed from the eligibility result (dish, notes and the user's rules for the diet tags
 * and safety notes, AC-07-14, AC-07-15) and the places table. Used by the Swipe tab and by "Build my taste", where a
 * user with no answer yet gets the onboarding stack (AC-01-24, AC-12-11). Throws when it cannot load.
 */
export async function loadSwipeView(client: SupabaseClient): Promise<SwipeView> {
  const deps = supabaseSwipeDeps(client);
  const state = await getSwipeState(deps);
  if (state.kind !== "batch") return swipeView(state, NO_ELIGIBLE_DISHES, placeIndex([]));
  // getSwipeState only answers for the signed-in user, so the session user is there.
  const userId = await deps.eligibility.sessionUserId();
  if (!userId) throw new Error("no signed-in user");
  const [eligibility, places] = await Promise.all([getEligibleDishes(userId, "swipe", deps.eligibility), getPlaces(client)]);
  return swipeView(state, eligibility, places);
}
