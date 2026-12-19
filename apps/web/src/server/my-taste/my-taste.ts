import "server-only";

import type { ProfileSnapshot } from "../../engine/profile/types";
import type { MyTasteView } from "../../features/my-taste/model";
import { identityTags } from "../../engine/templates/identity-tags";
import type { PassportSummary } from "../passport/passport";
import { LEVELS } from "../passport/passport";
import type { PlaceIndex } from "../places/places";
import { placeHitOf } from "../search/places";

/**
 * The My Taste screen's data (issue #87, docs/features/05-my-taste.md): the identity card and what the section stubs
 * need. Every number comes from an existing source of truth: the level and the dish and place counts from the
 * Passport (stamps, src/server/passport/), the tags from the latest stored profile snapshot (the same call as the
 * onboarding reveal, so they change only at onboarding or a Picks Refreshed, AC-05-03), home names and flags from the
 * places table (AC-06-12). The result carries no email, user id or rules (AC-09-10).
 */

/** The view the screen renders (src/features/my-taste/model.ts). */
export type MyTasteData = MyTasteView;

export interface MyTasteDeps {
  profile(userId: string): Promise<{ displayName: string | null; onboardingCompletedAt: string | null } | null>;
  /** ISO codes of the user's homes, in order. */
  homes(userId: string): Promise<string[]>;
  /** The newest stored profile snapshot, or null when there is none yet. */
  latestSnapshot(userId: string): Promise<ProfileSnapshot | null>;
  passport(userId: string): Promise<PassportSummary>;
  places(): Promise<PlaceIndex>;
  hasBadge(userId: string): Promise<boolean>;
  clearBadge(userId: string): Promise<void>;
  logEvent(userId: string, eventName: string, props: Record<string, unknown>): Promise<void>;
}

/** Everything the identity card shows. Throws when a read fails, so the screen shows its error state (AC-05-25). */
export async function loadMyTaste(deps: MyTasteDeps, userId: string): Promise<MyTasteData> {
  const [profile, homeCodes, latest, passport, places] = await Promise.all([
    deps.profile(userId),
    deps.homes(userId),
    deps.latestSnapshot(userId),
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
    tags: latest ? identityTags(latest) : [],
    nDishes,
    nPlaces,
    homes: homeCodes.flatMap((code) => {
      const row = places.byCode.get(code);
      return row ? [placeHitOf(row)] : [];
    }),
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
