import "server-only";

import { createProfile, replay, type TasteProfile } from "../../engine/taste";
import { tagsFor, type Tag } from "../../engine/taste/tags";
import type { CatalogSnapshot } from "../catalog/snapshot";
import { engineCatalog, tasteEvents, type TasteRows } from "../taste/taste-input";

/**
 * The Picks Refreshed lines on the taste model (AC-03-18; issue 266 round 2): the profile replayed without the batch
 * just applied, against the profile replayed with it (AC-12-08). A change is a taste-profile tag that appeared or left
 * (AC-12-19) or an anchor dish that appeared or left (AC-12-04). The sheet shows 1-2 lines naming those tags or dishes,
 * or the steady line when nothing changed. Lines name dishes and tags only: never a layer-1 dimension, a number or a
 * model term (PRD rule 7). Tags are built with the shared eligibility verdict (07), so a refused dish never names one.
 */

export const STEADY_LINE = "Your taste is steady. Your picks are still a good fit.";
const MAX_LINES = 2;

export interface TasteRefresh {
  readonly steady: boolean;
  readonly lines: readonly string[];
  /** How many tags and anchors changed (`n_changed_dims` of `picks_refreshed_shown`). */
  readonly changes: number;
}

export interface TasteRefreshInput {
  /** The user's rows read after the batch was applied. */
  readonly rows: TasteRows;
  readonly batchId: string;
  /** When the batch was applied; used if the rows were read before its completed_at was visible. */
  readonly appliedAt: string;
  readonly snapshot: CatalogSnapshot;
  /** The shared eligibility verdict (07) for a version id. */
  readonly isEligible: (versionId: string) => boolean;
}

export function tasteRefreshOf(input: TasteRefreshInput): TasteRefresh {
  const { rows, batchId, snapshot } = input;
  const catalog = engineCatalog(snapshot).rows;
  const before: TasteRows = { ...rows, swipeActions: rows.swipeActions.filter((r) => r.batch_id !== batchId) };
  const after: TasteRows = {
    ...rows,
    swipeActions: rows.swipeActions.map((r) =>
      r.batch_id === batchId && r.batch_completed_at === null ? { ...r, batch_completed_at: input.appliedAt } : r,
    ),
  };
  const profileOf = (r: TasteRows): TasteProfile =>
    replay(
      createProfile({ home_countries: r.homes }),
      tasteEvents(r, snapshot).map((e) => e.event),
      catalog,
    );
  const p0 = profileOf(before);
  const p1 = profileOf(after);

  const tagsOf = (p: TasteProfile): Tag[] => tagsFor(p, catalog, { isEligible: (d) => input.isEligible(d.version_id) });
  const t0 = tagsOf(p0);
  const t1 = tagsOf(p1);
  const ids = (tags: readonly Tag[]) => new Set(tags.map((t) => t.tag_id));
  const newTags = t1.filter((t) => !ids(t0).has(t.tag_id));
  const goneTags = t0.filter((t) => !ids(t1).has(t.tag_id));

  const anchorIds = (p: TasteProfile) => new Set(p.anchors.map((a) => a.version_id));
  const byWeight = (p: TasteProfile) => [...p.anchors].sort((a, b) => b.weight - a.weight);
  const nameOf = (versionId: string): string | null => catalog.get(versionId)?.name ?? null;
  const newAnchors = byWeight(p1).filter((a) => !anchorIds(p0).has(a.version_id) && input.isEligible(a.version_id));
  const goneAnchors = byWeight(p0).filter((a) => !anchorIds(p1).has(a.version_id) && input.isEligible(a.version_id));

  const lines = [
    ...newTags.map((t) => `New in your taste profile: ${t.name}.`),
    ...newAnchors.flatMap((a) => {
      const name = nameOf(a.version_id);
      return name ? [`More like ${name} in your picks.`] : [];
    }),
    ...goneTags.map((t) => `${t.name} is no longer in your taste profile.`),
    ...goneAnchors.flatMap((a) => {
      const name = nameOf(a.version_id);
      return name ? [`Fewer picks like ${name}.`] : [];
    }),
  ].slice(0, MAX_LINES);

  const changes = newTags.length + goneTags.length + newAnchors.length + goneAnchors.length;
  if (lines.length === 0) return { steady: true, lines: [STEADY_LINE], changes: 0 };
  return { steady: false, lines, changes };
}
