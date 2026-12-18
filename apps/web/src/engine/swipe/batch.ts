// buildBatch (#46): the next 10 Swipe cards. Pure: no I/O, no clock; randomness comes only from `seed`.
// Spec: docs/features/03-swipe.md AC-03-01..04.
//
// 1. Pool: catalog dishes that pass the shared eligibility function (dietary rules, heat ceiling, numbing,
//    skip terms, Not for me, custom dishes; AC-03-02), minus dishes seen in an earlier batch, in any ledger
//    list or stamped, minus gated dishes until the user has made 3 Curious swipes (AC-03-03).
// 2. Select: 6 mains, 2 snacks/small plates/sides, 2 desserts when available, each pick from the country
//    used least so far (ties broken by a seeded shuffle), then top up from any course to 10 (AC-03-01, -04).
// 3. Order: never two dishes from the same country in a row. If the selection cannot be ordered that way
//    (one country dominates what is left), a card from the dominant country is swapped for another country's
//    dish, or dropped if there is none: the spacing rule wins over the batch length.
import { eligible } from "../eligibility/eligibility";
import type { Dish, MealRole, UserRules } from "../types";

export const BATCH_SIZE = 10;
/** Curious swipes needed before gated (acquired-taste) dishes can appear (AC-03-03). */
export const GATED_UNLOCK_CURIOUS = 3;

export type CourseSlot = "main" | "small" | "sweet" | "other";
/** Cards per slot in a full batch (AC-03-01); `other` (seasonal) only tops up. */
export const BATCH_MIX: Readonly<Record<Exclude<CourseSlot, "other">, number>> = { main: 6, small: 2, sweet: 2 };

export interface SwipeUser {
  readonly rules: UserRules;
  /** Dishes shown in any earlier batch. */
  readonly seenDishIds: readonly string[];
  /** Dishes in any ledger list (Loved, Want to try, Not for me). */
  readonly ledgerDishIds: readonly string[];
  readonly stampedDishIds: readonly string[];
  /** Curious swipes made in total (the openness signal), undone ones excluded. */
  readonly curiousCount: number;
}

export interface SwipeBatch {
  /** Card order, at most BATCH_SIZE. */
  readonly dishIds: readonly string[];
  /** True when no eligible unseen dish is left: the out-of-cards state shows (AC-03-20). */
  readonly outOfCards: boolean;
}

export function courseSlot(mealRole: MealRole): CourseSlot {
  switch (mealRole) {
    case "main":
      return "main";
    case "snack":
    case "side":
    case "small plate":
      return "small";
    case "dessert":
      return "sweet";
    default:
      return "other";
  }
}

/** What "same country" means for spacing: the ISO code, or the cuisine region for dishes with no single country. */
export function spacingKey(dish: Dish): string {
  return dish.countryCode !== null ? `country:${dish.countryCode}` : `region:${dish.region}`;
}

/** FNV-1a string hash feeding mulberry32, so a seed string always gives the same sequence. */
function rng(seed: string): () => number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(xs: readonly T[], rand: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

function countKeys(dishes: readonly Dish[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const d of dishes) counts.set(spacingKey(d), (counts.get(spacingKey(d)) ?? 0) + 1);
  return counts;
}

/** Can these keys be ordered with no two equal neighbours, the first also differing from `prev`? */
function arrangeable(counts: ReadonlyMap<string, number>, prev: string | null): boolean {
  let total = 0;
  for (const n of counts.values()) total += n;
  for (const [key, n] of counts) {
    if (n > total - n + 1) return false;
    if (key === prev && n > total - n) return false;
  }
  return true;
}

function dominantKey(counts: ReadonlyMap<string, number>): string | null {
  let best: string | null = null;
  let bestN = -1;
  for (const [key, n] of counts) {
    if (n > bestN) {
      best = key;
      bestN = n;
    }
  }
  return best;
}

/** Removes and returns the pool dish from the least-used country among those allowed. */
function takeLeastUsed(pool: Dish[], used: Map<string, number>, allowed: (d: Dish) => boolean): Dish | null {
  let bestIndex = -1;
  let bestUse = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pool.length; i += 1) {
    const d = pool[i] as Dish;
    if (!allowed(d)) continue;
    const use = used.get(spacingKey(d)) ?? 0;
    if (use < bestUse) {
      bestUse = use;
      bestIndex = i;
    }
  }
  if (bestIndex < 0) return null;
  const [d] = pool.splice(bestIndex, 1) as [Dish];
  used.set(spacingKey(d), (used.get(spacingKey(d)) ?? 0) + 1);
  return d;
}

function select(pool: Dish[]): Dish[] {
  const picked: Dish[] = [];
  const used = new Map<string, number>();
  const left: Record<CourseSlot, number> = { ...BATCH_MIX, other: 0 };
  while (picked.length < BATCH_SIZE) {
    const d = takeLeastUsed(pool, used, (x) => left[courseSlot(x.mealRole)] > 0);
    if (d === null) break;
    left[courseSlot(d.mealRole)] -= 1;
    picked.push(d);
  }
  // Top up from any course when a slot ran short (AC-03-01 "when available", AC-03-04).
  while (picked.length < BATCH_SIZE) {
    const d = takeLeastUsed(pool, used, () => true);
    if (d === null) break;
    picked.push(d);
  }
  // Make the selection orderable without same-country neighbours: swap out, else drop, dominant-country cards.
  for (;;) {
    const counts = countKeys(picked);
    if (arrangeable(counts, null)) return picked;
    const dominant = dominantKey(counts) as string;
    const victim = picked.map((d) => spacingKey(d)).lastIndexOf(dominant);
    const [removed] = picked.splice(victim, 1) as [Dish];
    const sameSlot = (x: Dish) => spacingKey(x) !== dominant && courseSlot(x.mealRole) === courseSlot(removed.mealRole);
    const replacement = takeLeastUsed(pool, used, sameSlot) ?? takeLeastUsed(pool, used, (x) => spacingKey(x) !== dominant);
    if (replacement !== null) picked.push(replacement);
  }
}

/**
 * Orders an arrangeable selection: at each step the earliest card that keeps the rest arrangeable.
 * Exported for tests; callers use `buildBatch`.
 */
export function orderBySpacing(picked: readonly Dish[]): Dish[] {
  const rest = [...picked];
  const out: Dish[] = [];
  let prev: string | null = null;
  while (rest.length > 0) {
    const counts = countKeys(rest);
    const index = rest.findIndex((d) => {
      const key = spacingKey(d);
      if (key === prev) return false;
      const after = new Map(counts);
      after.set(key, (after.get(key) as number) - 1);
      if (after.get(key) === 0) after.delete(key);
      return arrangeable(after, key);
    });
    // `select` guarantees an arrangeable multiset, so a valid next card always exists.
    const [next] = rest.splice(index, 1) as [Dish];
    out.push(next);
    prev = spacingKey(next);
  }
  return out;
}

export function buildBatch(user: SwipeUser, catalog: readonly Dish[], seed: string): SwipeBatch {
  const excluded = new Set([...user.seenDishIds, ...user.ledgerDishIds, ...user.stampedDishIds]);
  const gatedOpen = user.curiousCount >= GATED_UNLOCK_CURIOUS;
  const pool: Dish[] = [];
  const inPool = new Set<string>();
  for (const dish of catalog) {
    if (inPool.has(dish.dishId) || excluded.has(dish.dishId)) continue;
    if (dish.isGated && !gatedOpen) continue;
    if (!eligible(dish, user.rules).ok) continue;
    inPool.add(dish.dishId);
    pool.push(dish);
  }
  if (pool.length === 0) return { dishIds: [], outOfCards: true };
  const picked = select(shuffle(pool, rng(seed)));
  return { dishIds: orderBySpacing(picked).map((d) => d.dishId), outOfCards: false };
}
