import "server-only";

import { WELCOME_PATH } from "./callback";

/** App screens that need a signed-in user (features 01, 02, 03, 05, 06, 09 Settings). */
export const SIGNED_IN_PREFIXES = ["/onboarding", "/today", "/swipe", "/my-taste", "/settings"] as const;

function under(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * What the request proxy does with a page request: send a signed-out visitor from an app screen to the welcome
 * screen, send a signed-in user away from the welcome screens (to onboarding or Today), or nothing. The home
 * page `/` has no screen of its own: it goes to the welcome screen or into the app. API routes,
 * the auth callback and public pages are left alone; API routes check the user themselves.
 */
export function proxyRedirect({
  pathname,
  signedIn,
}: {
  pathname: string;
  signedIn: boolean;
}): "welcome" | "after-sign-in" | null {
  if (pathname === "/") return signedIn ? "after-sign-in" : "welcome";
  if (under(pathname, WELCOME_PATH)) return signedIn ? "after-sign-in" : null;
  if (!signedIn && SIGNED_IN_PREFIXES.some((p) => under(pathname, p))) return "welcome";
  return null;
}
