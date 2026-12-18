import "server-only";

/** Onboarding (feature 01). */
export const ONBOARDING_PATH = "/onboarding";
/** Today (feature 02). */
export const TODAY_PATH = "/today";

/** The part of `public.profiles` that decides where a signed-in user goes. */
export type OnboardingStatus = { onboarding_completed_at: string | null };

/**
 * Where a user lands after signing in (AC-09-03): onboarding until it is finished, then Today. A user whose
 * profile row is missing (it is created by a trigger at sign-up) is treated as not onboarded.
 */
export function routeAfterSignIn(profile: OnboardingStatus | null): typeof ONBOARDING_PATH | typeof TODAY_PATH {
  return profile?.onboarding_completed_at ? TODAY_PATH : ONBOARDING_PATH;
}
