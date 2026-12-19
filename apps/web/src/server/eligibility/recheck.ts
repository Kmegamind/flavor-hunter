import "server-only";

import { homeMatcher, rankToday, type Hunger, type Segment, type TodayPick } from "../../engine/today/rank-today";
import { contextTag } from "../../engine/today/tags";
import type { TodayUserContext } from "../today/picks";
import { toStoredTag, type StoredPick, type TodayPicksRecheck, type TodaySession } from "../today/sessions";
import { getEligibleDishes, type EligibilityDeps, type EligibleDishes } from "./service";

/**
 * Re-checking stored picks and cards against the user's current rules (issue #75; AC-07-18, AC-03-24, AC-05-15).
 *
 * Today picks and Swipe batches are computed once and stored. A rule added since then must hide them before they
 * can show again, within the same request. Both stores call in here on every read:
 *
 *   - Today (src/server/today/sessions.ts `latestSince`): a stored pick whose dish is no longer eligible is dropped
 *     and its slot refilled from the same segment by rankToday on the eligible dishes, so the picks stay 3 + 3 when
 *     enough dishes fit. Picks that still fit keep their slot and tag.
 *   - Swipe (src/server/swipe/swipe.ts `readOpenBatch`): a remaining (unswiped) card that is no longer eligible
 *     leaves the batch; cards already swiped stay, since they have been shown and acted on.
 *
 * Swaps (`public.swaps`, issue #84): no server path reads swapped-in dishes yet. Whatever reads them back for the
 * client must re-check them on every read the same way (a swapped-in dish not in getEligibleDishes is dropped and
 * the slot falls back to the re-checked pick from `latestSince`), with a [safety] test for it.
 *
 * "Eligible" is only ever what getEligibleDishes hands out: a dish that breaks a rule, has unknown composition for
 * it, or has left the catalog is not in that list and is dropped. Nothing here filters dishes on its own.
 */

export interface TodayRefill {
  readonly hunger: Hunger;
  readonly context: TodayUserContext;
  readonly seed: number;
}

export interface RecheckedPicks {
  /** In slot order. Fewer than before when not enough eligible dishes are left to refill every slot. */
  readonly picks: readonly StoredPick[];
  readonly dropped: readonly StoredPick[];
}

const SEGMENTS: readonly Segment[] = ["cook", "eat"];

/**
 * Drops every stored pick whose dish is not in `eligible` and refills its slot from the same segment. Pure: the
 * eligible dishes, the user context and the seed are passed in.
 */
export function recheckTodayPicks(
  stored: readonly StoredPick[],
  eligible: EligibleDishes,
  refill: TodayRefill,
): RecheckedPicks {
  const kept = stored.filter((p) => eligible.dishById.has(p.dishId));
  const dropped = stored.filter((p) => !eligible.dishById.has(p.dishId));
  if (dropped.length === 0) return { picks: stored, dropped: [] };

  const catalog = eligible.dishes.map((d) => d.dish);
  const keptDishes = kept.map((p) => eligible.dishById.get(p.dishId)!.dish);
  const used = new Set(keptDishes.map((d) => d.conceptId));
  const isHome = homeMatcher(refill.context.homes, catalog);
  let homeHeld = refill.context.homes.length === 0 || keptDishes.some(isHome);

  // Every stored dish counts as already shown, so rankToday prefers fresh dishes for the empty slots.
  const ranked = rankToday({
    catalog,
    rules: eligible.rules,
    profile: refill.context.profile,
    homes: refill.context.homes,
    favourites: refill.context.favourites,
    hunger: refill.hunger,
    previousPicks: stored.map((p) => p.dishId),
    seed: refill.seed,
    config: eligible.engineConfig,
  });

  const added: StoredPick[] = [];
  for (const segment of SEGMENTS) {
    const slots = dropped.filter((p) => p.segment === segment).map((p) => p.slot).sort((a, b) => a - b);
    if (slots.length === 0) continue;
    // The segment's own ranked picks first, then the other segment's (every ranked dish fits the rules and the
    // hunger level); a home pick goes first while no kept or added pick is one.
    const other = segment === "cook" ? ranked.eat : ranked.cook;
    const ordered: TodayPick[] = [...ranked[segment], ...other];
    const candidates = homeHeld ? ordered : [...ordered.filter((c) => c.isHomePick), ...ordered.filter((c) => !c.isHomePick)];
    for (const slot of slots) {
      const pick = candidates.find((c) => !used.has(c.dish.conceptId));
      if (pick === undefined) break;
      // Defence in depth: only a dish the entry point handed out may be stored.
      if (!eligible.dishById.has(pick.dish.dishId)) throw new Error("rankToday returned a dish that is not eligible");
      used.add(pick.dish.conceptId);
      if (pick.isHomePick) homeHeld = true;
      added.push({ slot, segment, dishId: pick.dish.dishId, tag: toStoredTag(contextTag(pick, refill.context.history)) });
    }
  }

  return { picks: [...kept, ...added].sort((a, b) => a.slot - b.slot), dropped };
}

export interface TodayRecheckDeps {
  readonly eligibility: EligibilityDeps;
  userContext(userId: string): Promise<TodayUserContext>;
  /** Seed for rankToday when a slot is refilled; random by default. */
  seed?: () => number;
}

function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

/**
 * The re-check the Today session store runs on every read. Returns the session's own `picks` array (same reference)
 * when every pick still fits, so the store can tell whether anything changed.
 */
export function todayRecheck(deps: TodayRecheckDeps): TodayPicksRecheck {
  return {
    async check(userId: string, session: TodaySession, eligible?: EligibleDishes): Promise<readonly StoredPick[]> {
      const current = eligible ?? (await getEligibleDishes(userId, "today", deps.eligibility));
      if (session.picks.every((p) => current.dishById.has(p.dishId))) return session.picks;
      const context = await deps.userContext(userId);
      const seed = (deps.seed ?? randomSeed)();
      return recheckTodayPicks(session.picks, current, { hunger: session.hunger, context, seed }).picks;
    },
  };
}

/**
 * The batch's cards after a re-check: the first `swiped` cards stay; a remaining card whose dish is not in
 * `eligible` is dropped (AC-03-24). Pure.
 */
export function recheckBatchCards(
  dishIds: readonly string[],
  swiped: number,
  eligible: EligibleDishes,
): { dishIds: string[]; dropped: string[] } {
  const keep: string[] = [];
  const dropped: string[] = [];
  dishIds.forEach((id, i) => (i < swiped || eligible.dishById.has(id) ? keep : dropped).push(id));
  return { dishIds: keep, dropped };
}
