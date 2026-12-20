import { PRIVACY_HREF, SETTINGS_HREF } from "../../features/settings/nav";

/** The Privacy page (issue 104; AC-09-16; DESIGN 6.1), pushed from the welcome screen and from Settings. */
export const PRIVACY_PATH = "/privacy";

/** Settings opens Privacy with `?from=settings`, so Back returns there (the welcome screen links to the bare path). */
export const PRIVACY_FROM_SETTINGS_HREF = PRIVACY_HREF;

const WELCOME_HREF = "/welcome";

/**
 * Where the Privacy page's Back link goes: Settings when Settings opened it, otherwise the welcome screen. Only the
 * exact value "settings" counts; anything else (missing, repeated, a URL) falls back to welcome, never an open redirect.
 */
export function privacyBack(from: string | string[] | undefined): { href: string; label: string } {
  return from === "settings" ? { href: SETTINGS_HREF, label: "Settings" } : { href: WELCOME_HREF, label: "Welcome" };
}
