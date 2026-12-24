// Shared by the tags (AC-12-19) and slotStats (hidden tags, AC-12-20): matching a dish against a tag condition, and
// the answered dishes counted per concept (AC-12-25: an answer on any version counts as answering the dish).
import type { SlotName } from "../config/taste-constants";
import type { TagCondition, TasteCatalog, TasteDish, TasteProfile } from "./types";

/** Does dish d meet the tag condition (see TagCondition)? */
export function matchesCondition(c: TagCondition, d: TasteDish): boolean {
  for (const [s, v] of Object.entries(c.match) as [SlotName, string][]) if (d.slots[s] !== v) return false;
  for (const [s, vs] of Object.entries(c.match_any ?? {}) as [SlotName, readonly string[]][]) {
    if (!vs.includes(d.slots[s])) return false;
  }
  for (const [s, vs] of Object.entries(c.match_not ?? {}) as [SlotName, readonly string[]][]) {
    if (vs.includes(d.slots[s])) return false;
  }
  if (c.source && (d.flavour_sources?.[c.source.family] ?? 0) < c.source.min) return false;
  return true;
}

/** One answered concept: the version answered last, its answer value and its position among the live answers. */
export interface ConceptAnswer {
  readonly dish: TasteDish;
  readonly value: number;
  /** Position in `answers`, oldest 0; a repeated answer moves to the end (events.ts setAnswer). */
  readonly order: number;
}

/**
 * The answered dishes, one per concept, oldest first. When the user answered several versions of one concept, the
 * newest answer counts (coordinator default 2026-12-24 for versions that disagree). Ids not in the catalog are
 * skipped.
 */
export function conceptAnswers(p: TasteProfile, catalog: TasteCatalog): ConceptAnswer[] {
  const byConcept = new Map<string, ConceptAnswer>();
  Object.entries(p.answers).forEach(([id, value], order) => {
    const dish = catalog.get(id);
    if (!dish) return;
    byConcept.delete(dish.concept_id);
    byConcept.set(dish.concept_id, { dish, value, order });
  });
  return [...byConcept.values()];
}
