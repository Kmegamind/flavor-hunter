// The score of a remaining candidate (AC-12-13): nearest loved dish, learned slot combination, twin penalty.
import { SLOT_NAMES, TASTE_CONSTANTS as K, type SlotName } from "../config/taste-constants";
import { slotValues } from "./aroma";
import { similarity, TOTAL_SLOT_WEIGHT } from "./similarity";
import { conceptAnswers, matchesCondition } from "./match";
import type { DishScore, HiddenSlotValue, HiddenTag, TasteCatalog, TasteDish, TasteProfile } from "./types";

export type SlotStats = Record<SlotName, Record<string, number>>;

/**
 * C[s, v] = sum of the answer values of answered dishes with slot s = v, divided by (count + SHRINK_K).
 * The aroma slot is keyed by source: a dish adds to C[aroma, s] for each source s in its aroma set, and an empty
 * aroma adds to no cell (AC-12-13). A value no answered dish has is absent (read it as 0). Dishes missing from the catalog are skipped.
 * Each slot value that defines a hidden tag then drops by V_NO once, however many hidden tags share it (AC-12-20);
 * a hidden value no answered dish has gets C = V_NO.
 */
export function slotStats(p: TasteProfile, catalog: TasteCatalog): SlotStats {
  const sums = {} as Record<SlotName, Record<string, { total: number; count: number }>>;
  for (const s of SLOT_NAMES) sums[s] = {};
  for (const [id, value] of Object.entries(p.answers)) {
    const d = catalog.get(id);
    if (!d) continue;
    for (const s of SLOT_NAMES) {
      for (const v of slotValues(d, s)) {
        const cell = (sums[s][v] ??= { total: 0, count: 0 });
        cell.total += value;
        cell.count += 1;
      }
    }
  }
  const stats = {} as SlotStats;
  for (const s of SLOT_NAMES) {
    stats[s] = {};
    for (const [v, { total, count }] of Object.entries(sums[s])) stats[s][v] = total / (count + K.SHRINK_K);
  }
  const dropped = new Set<string>();
  for (const h of p.hidden_tags) {
    for (const { slot, value } of hiddenValues(h, p, catalog)) {
      const key = JSON.stringify([slot, value]);
      if (dropped.has(key)) continue;
      dropped.add(key);
      stats[slot][value] = (stats[slot][value] ?? 0) + K.V_NO;
    }
  }
  return stats;
}

/**
 * The slot values a hidden tag drops (AC-12-20): its fixed values, plus, on a slot where the tag allows several
 * values, only the values its own evidence dishes (Crave or Would order, one per concept) have now.
 */
function hiddenValues(h: HiddenTag, p: TasteProfile, catalog: TasteCatalog): HiddenSlotValue[] {
  const out = [...h.values];
  const by = h.by_evidence;
  if (!by) return out;
  const evidence = conceptAnswers(p, catalog).filter(
    (a) => (a.value === K.V_CRAVE || a.value === K.V_LIKE) && matchesCondition(by.condition, a.dish),
  );
  for (const slot of by.slots) {
    for (const value of new Set(evidence.flatMap((a) => slotValues(a.dish, slot)))) out.push({ slot, value });
  }
  return out;
}

/** A candidate's C on a slot: the mean of C[s, v] over its values (an unseen value counts 0; no value gives 0). */
function slotC(stats: SlotStats, s: SlotName, values: readonly string[]): number {
  if (values.length === 0) return 0;
  return values.reduce((t, v) => t + (stats[s][v] ?? 0), 0) / values.length;
}

function dishesOf(ids: readonly string[], catalog: TasteCatalog): TasteDish[] {
  return ids.flatMap((id) => {
    const d = catalog.get(id);
    return d ? [d] : [];
  });
}

/** score = SCORE_KNN_SHARE x nearest_loved + (1 - SCORE_KNN_SHARE) x combination - penalty (AC-12-13). */
export function scoreDish(x: TasteDish, p: TasteProfile, catalog: TasteCatalog): DishScore {
  let nearestLoved = 0;
  for (const a of p.anchors) {
    const d = catalog.get(a.version_id);
    if (d) nearestLoved = Math.max(nearestLoved, a.weight * similarity(x, d));
  }

  const stats = slotStats(p, catalog);
  let weighted = 0;
  for (const s of SLOT_NAMES) weighted += K.SLOT_WEIGHTS[s] * slotC(stats, s, slotValues(x, s));
  const combination = weighted / TOTAL_SLOT_WEIGHT;

  let penalty = 0;
  for (const n of dishesOf(p.downranked, catalog)) {
    const sim = similarity(x, n);
    if (sim >= K.TWIN_SIM) penalty = Math.max(penalty, K.NO_PENALTY * sim);
  }

  const score = K.SCORE_KNN_SHARE * nearestLoved + (1 - K.SCORE_KNN_SHARE) * combination - penalty;
  return { score, nearest_loved: nearestLoved, combination, penalty };
}

export { dishesOf };
