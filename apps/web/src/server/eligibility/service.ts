import "server-only";

import {
  eligible,
  summarizeEligibility,
  type EligibilityNote,
  type EligibilitySummary,
} from "../../engine/eligibility/eligibility";
import type { EngineConfig } from "../../engine/profile/config";
import type { RegionPriorRow } from "../../engine/profile/types";
import type { Dish, UserRules } from "../../engine/types";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { logEvent, type EventStore } from "../events/log-event";

/**
 * The one server entry point for eligible dishes (issue #50, AC-07-17; docs/features/07-dietary-safety.md).
 *
 * Every surface that shows a dish (Today picks and swaps, Swipe batches, the ledger's "Eat this", the Taste of home
 * fallback, group picks) asks getEligibleDishes() and never filters the catalog on its own. It loads the user's rules
 * (dietary rules, heat, numbing, skip terms, Not for me), applies the shared `eligible()` to every dish in the catalog
 * snapshot, and logs one `eligibility_summary` event. It wraps `eligible()` without changing what it decides.
 *
 * Dish and place search is not a surface here: it is an input surface and is not filtered by dietary rules (owner
 * decision). The import boundary is tested in ./boundary.test.ts.
 *
 * Fails closed: if the signed-in user is not `userId`, or the rules cannot be read, it throws instead of returning
 * dishes (row level security would otherwise read another user's rules as "no rules").
 */

/**
 * Surfaces that show dishes (AC-07-17); the value goes into the `eligibility_summary` event. `study` is the rating
 * study's dish sample (AC-11-31): a rater's "user id" there is their study id, with deps from src/server/study/.
 */
export const ELIGIBILITY_SURFACES = ["today", "swap", "swipe", "eat_this", "home_fallback", "group", "study"] as const;
export type EligibilitySurface = (typeof ELIGIBILITY_SURFACES)[number];

export interface EligibleDish {
  readonly dish: Dish;
  /** Card notes from `eligible()`, e.g. "Ask for it without the meat." or "Skip the cilantro." */
  readonly notes: readonly EligibilityNote[];
}

export interface EligibleDishes {
  readonly surface: EligibilitySurface;
  /** The active engine_config version behind these dishes. */
  readonly engineVersion: string;
  readonly engineConfig: EngineConfig;
  readonly regionPriors: readonly RegionPriorRow[];
  /** The rules the dishes were checked against; rankers pass them on to `eligible()` again (defence in depth). */
  readonly rules: UserRules;
  /** Every eligible dish, in catalog order. Nothing else from the catalog is handed out. */
  readonly dishes: readonly EligibleDish[];
  readonly dishById: ReadonlyMap<string, EligibleDish>;
  readonly summary: EligibilitySummary;
}

/** What the entry point reads from and writes to: Supabase in the app (./supabase-deps.ts), fakes in unit tests. */
export interface EligibilityDeps {
  /** The verified signed-in user's id, or null when signed out. */
  sessionUserId(): Promise<string | null>;
  userRules(userId: string): Promise<UserRules>;
  catalog(): Promise<CatalogSnapshot>;
  events: EventStore;
  /** Where a failed event write is reported; defaults to console.warn. */
  warn?: (message: string) => void;
}

export class EligibilitySessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EligibilitySessionError";
  }
}

const SURFACE_SET: ReadonlySet<string> = new Set(ELIGIBILITY_SURFACES);

/**
 * The dishes `userId` may be shown on `surface`. Pass `deps` in tests; the app passes `await requestEligibilityDeps()`
 * from ./supabase-deps.ts.
 */
export async function getEligibleDishes(
  userId: string,
  surface: EligibilitySurface,
  deps: EligibilityDeps,
): Promise<EligibleDishes> {
  if (!SURFACE_SET.has(surface)) throw new Error(`unknown eligibility surface: ${String(surface)}`);
  const sessionUser = await deps.sessionUserId();
  if (sessionUser === null) throw new EligibilitySessionError("no signed-in user: eligible dishes need the user's rules");
  if (sessionUser !== userId) {
    throw new EligibilitySessionError("the signed-in user is not the user asked about; their rules cannot be read");
  }

  const [rules, snapshot] = await Promise.all([deps.userRules(userId), deps.catalog()]);

  const verdicts = snapshot.dishes.map((dish) => ({ dish, result: eligible(dish, rules) }));
  const dishes = Object.freeze(
    verdicts.filter((v) => v.result.ok).map((v): EligibleDish => Object.freeze({ dish: v.dish, notes: v.result.notes })),
  );
  const summary = summarizeEligibility(verdicts.map((v) => v.result));

  try {
    await logEvent(deps.events, {
      userId,
      eventName: "eligibility_summary",
      props: {
        surface,
        n_candidates: summary.nCandidates,
        n_eligible: summary.nEligible,
        excluded_by: { ...summary.excludedBy },
      },
      engineVersion: snapshot.engineVersion,
    });
  } catch (error) {
    // The event feeds the coverage review; a failed write must not keep a user from their dishes.
    const warn = deps.warn ?? ((m: string) => console.warn(m));
    warn(`eligibility_summary not logged: ${error instanceof Error ? error.message : String(error)}`);
  }

  return Object.freeze({
    surface,
    engineVersion: snapshot.engineVersion,
    engineConfig: snapshot.engineConfig,
    regionPriors: snapshot.regionPriors,
    rules,
    dishes,
    dishById: new Map(dishes.map((d) => [d.dish.dishId, d])),
    summary,
  });
}
