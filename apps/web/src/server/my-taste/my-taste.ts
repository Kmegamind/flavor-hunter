import "server-only";

import { CARD_TAGS, type MyTasteView, type TasteProfileView } from "../../features/my-taste/model";
import type { PassportSummary } from "../passport/passport";
import { LEVELS } from "../passport/passport";
import type { PlaceIndex } from "../places/places";
import { placeHitOf } from "../search/places";

/**
 * The My Taste screen's data (issue #87, docs/features/05-my-taste.md): the identity card and the Taste profile. Every
 * number comes from an existing source of truth: the level and the dish and place counts from the Passport (stamps,
 * src/server/passport/), the Taste profile and the card's first 2 tags from loadTasteProfile (./taste-profile.ts,
 * issue 253; AC-05-01, AC-05-28; never a profile snapshot's layer-1 phrases, AC-05-02 retired), home names and flags
 * from the places table (AC-06-12). The result carries no email, user id or rules (AC-09-10).
 */

/** The view the screen renders (src/features/my-taste/model.ts). */
export type MyTasteData = MyTasteView;

export interface MyTasteDeps {
  profile(userId: string): Promise<{ displayName: string | null; onboardingCompletedAt: string | null } | null>;
  /** ISO codes of the user's homes, in order. */
  homes(userId: string): Promise<string[]>;
  /**
   * The user's favourites' names in position order (loadMyFavourites, ./favourites.ts; AC-05-41, AC-05-43). The app
   * always passes it; without it (older test stand-ins) the view carries no favourites.
   */
  favourites?(userId: string): Promise<{ name: string }[]>;
  /** The Taste profile (loadTasteProfile, ./taste-profile.ts). */
  tasteProfile(userId: string): Promise<TasteProfileView>;
  passport(userId: string): Promise<PassportSummary>;
  places(): Promise<PlaceIndex>;
  hasBadge(userId: string): Promise<boolean>;
  clearBadge(userId: string): Promise<void>;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

/** Everything the identity card shows. Throws when a read fails, so the screen shows its error state (AC-05-25). */
export async function loadMyTaste(deps: MyTasteDeps, userId: string): Promise<MyTasteData> {
  const [profile, homeCodes, favourites, tasteProfile, passport, places] = await Promise.all([
    deps.profile(userId),
    deps.homes(userId),
    deps.favourites ? deps.favourites(userId) : Promise.resolve(null),
    deps.tasteProfile(userId),
    deps.passport(userId),
    deps.places(),
  ]);
  const { level, nDishes, nPlaces } = passport;
  const from = LEVELS.find((l) => l.level === level.level)?.minPlaces ?? 0;
  const to = level.next ? nPlaces + level.next.placesMissing : null;
  const progress = to === null || to <= from ? null : Math.min(1, Math.max(0, (nPlaces - from) / (to - from)));
  return {
    displayName: profile?.displayName?.trim() || null,
    level: { level: level.level, name: level.name },
    next: level.next ? { name: level.next.name, placesMissing: level.next.placesMissing } : null,
    progress,
    tags: tasteProfile.tags.slice(0, CARD_TAGS).map((t) => t.name),
    tasteProfile,
    nDishes,
    nPlaces,
    homes: homeCodes.flatMap((code) => {
      const row = places.byCode.get(code);
      return row ? [placeHitOf(row)] : [];
    }),
    ...(favourites ? { favourites: favourites.map((f) => ({ name: f.name })) } : {}),
    onboarded: !!profile?.onboardingCompletedAt,
  };
}

/**
 * Opening My Taste (AC-05-24): clears the tab's dot badge and logs `my_taste_opened` with `had_badge`. Never throws:
 * the badge and the event are hints, not the screen.
 */
export async function openMyTaste(deps: MyTasteDeps, userId: string): Promise<void> {
  let hadBadge = false;
  try {
    hadBadge = await deps.hasBadge(userId);
    if (hadBadge) await deps.clearBadge(userId);
  } catch (err) {
    console.error("the My Taste badge was not cleared:", err instanceof Error ? err.message : err);
  }
  try {
    await deps.logEvent(userId, "my_taste_opened", { had_badge: hadBadge });
  } catch (err) {
    console.error("my_taste_opened was not recorded:", err instanceof Error ? err.message : err);
  }
}

/** `identity_shared` (AC-05-04); no props. Never throws. */
export async function recordIdentityShared(
  logEvent: MyTasteDeps["logEvent"],
  userId: string,
): Promise<boolean> {
  try {
    await logEvent(userId, "identity_shared", {});
    return true;
  } catch (err) {
    console.error("identity_shared was not recorded:", err instanceof Error ? err.message : err);
    return false;
  }
}
