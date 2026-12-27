import "server-only";

import { TASTE_CONSTANTS as K } from "../../engine/config/taste-constants";
import type { RevealData } from "../../features/onboarding/reveal/reveal-data";
import { type EventStore, logEvent } from "../events/log-event";
import { rebuildProfile, type ProfileCatalog, type ProfileStore } from "../profile/profile-service";
import { finishOnboarding, type OnboardingErrorCode, type OnboardingStore } from "./flow";

/**
 * The end of onboarding on the server (issue #62, feature 01):
 *
 *   buildMyTaste        "Build my taste", after step 4 is saved: rebuild the profile from the saved answers (region
 *                       prior per home, favourites as positive signals, heat seed; rules were stored by step 3),
 *                       store it as the first snapshot (trigger "onboarding") and return the reveal (AC-01-21).
 *                       Any failure returns no reveal; every answer stays saved (AC-01-22).
 *   completeOnboarding  "Show my picks": mark onboarding finished (AC-01-04) and log onboarding_completed (AC-01-23).
 *
 * Favourites are taste signals only: one that breaks the user's own rules still shapes the profile, and is never
 * recommended back because every recommending surface goes through getEligibleDishes (AC-01-16).
 * The stores are passed in, so this is tested without a database (finish.test.ts).
 */

export interface FinishDeps {
  readonly store: OnboardingStore;
  readonly events: EventStore;
  /** The signed-in user's profile store (src/server/profile/profile-service.ts). */
  readonly profile: ProfileStore;
  catalog(): Promise<ProfileCatalog>;
  /** server_ts of the user's latest onboarding_started event, or null (for onboarding_completed.duration_ms). */
  startedAt(userId: string): Promise<string | null>;
  /** The user's Taste profile tag names (AC-12-19, loadTasteProfile); omitted: the reveal shows no tags. */
  tasteTags?(userId: string): Promise<readonly string[]>;
  readonly now?: () => Date;
}

export type BuildResult = { ok: true; reveal: RevealData } | { ok: false; errorCode: OnboardingErrorCode };

/** Logs an event; a lost event never fails the user's action. */
async function tryLog(events: EventStore, userId: string, eventName: string, props: Record<string, unknown>) {
  try {
    await logEvent(events, { userId, eventName, props });
  } catch (err) {
    console.error(`onboarding event ${eventName} was not recorded:`, err instanceof Error ? err.message : err);
  }
}

/**
 * The reveal's tags (AC-01-21, DESIGN 6.2 Reveal): only taste-profile tags that already meet the evidence rule
 * (AC-12-19), the same as My Taste's Taste profile shows; no identity tag and never "Open to anything". Often none
 * right after onboarding. A failed read shows none rather than failing the build: the tags are optional on the reveal.
 */
async function revealTags(deps: FinishDeps, userId: string): Promise<readonly string[]> {
  if (!deps.tasteTags) return [];
  try {
    return (await deps.tasteTags(userId)).slice(0, K.TAG_MAX_SHOWN);
  } catch (err) {
    console.error("the reveal's taste-profile tags were not read:", err instanceof Error ? err.message : err);
    return [];
  }
}

/** "Build my taste" (AC-01-21, AC-01-22). */
export async function buildMyTaste(deps: FinishDeps, userId: string): Promise<BuildResult> {
  const fail = async (errorCode: OnboardingErrorCode): Promise<BuildResult> => {
    await tryLog(deps.events, userId, "onboarding_failed", { step: 4, error_code: errorCode });
    return { ok: false, errorCode };
  };
  try {
    const profile = await deps.store.readProfile(userId);
    if (profile?.completedAt) return fail("already_completed");
    const catalog = await deps.catalog();
    await rebuildProfile(deps.profile, catalog, "onboarding");
    return { ok: true, reveal: { displayName: profile?.displayName ?? null, tags: await revealTags(deps, userId) } };
  } catch (err) {
    console.error("the profile was not built:", err instanceof Error ? err.message : err);
    return fail("save_failed");
  }
}

/** Whole milliseconds from `startedAt` to `now`; 0 when unknown or in the future. */
function durationSince(startedAt: string | null, now: Date): number {
  const start = startedAt ? Date.parse(startedAt) : NaN;
  return Number.isFinite(start) ? Math.max(0, Math.round(now.getTime() - start)) : 0;
}

/** "Show my picks" (AC-01-23). A second call after success does nothing and logs nothing. */
export async function completeOnboarding(deps: FinishDeps, userId: string): Promise<{ ok: boolean }> {
  try {
    const profile = await deps.store.readProfile(userId);
    if (profile?.completedAt) return { ok: true };
    const [homes, rules, skipTerms, heat, startedAt] = await Promise.all([
      deps.store.getHomes(userId),
      deps.store.getRules(userId),
      deps.store.getSkipTerms(userId),
      deps.store.getHeat(userId),
      deps.startedAt(userId),
    ]);
    await finishOnboarding(deps.store, userId);
    await tryLog(deps.events, userId, "onboarding_completed", {
      duration_ms: durationSince(startedAt, (deps.now ?? (() => new Date()))()),
      n_homes: homes.length,
      n_rules: rules.length,
      n_skip_terms: skipTerms.length,
      heat: heat?.heat ?? null,
      numbing: heat?.numbing ?? null,
      has_name: !!profile?.displayName,
    });
    return { ok: true };
  } catch (err) {
    console.error("onboarding was not finished:", err instanceof Error ? err.message : err);
    return { ok: false };
  }
}
