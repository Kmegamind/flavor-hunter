import "server-only";

import type { ProfileSnapshot } from "../../engine/profile/types";
import { changeLines } from "../../engine/templates/change-lines";
import type { FlavourDimension } from "../../engine/types";
import type { PicksRefreshedView } from "../../features/swipe/refreshed/model";
import { rowsOf } from "../bands/comfort-zone";

/**
 * What the Picks Refreshed sheet shows (issue #82; AC-03-18; DESIGN 6.6), from the profile snapshot stored before a
 * batch and the one stored after it: 1-2 change lines from the templates (src/engine/templates/change-lines.ts), or
 * the steady line, and the one band row that animates, for the most-changed of the six My Taste bands. Words only:
 * no numbers or model terms reach the lines or the band's spoken label (PRD rule 7).
 *
 * Steady here means none of the six My Taste bands moved, so the sheet never names a change My Taste cannot show.
 */
export interface PicksRefreshSummary extends PicksRefreshedView {
  /** Every changed My Taste band, largest first (`n_changed_dims` of `picks_refreshed_shown`). */
  readonly changedDimensions: readonly FlavourDimension[];
}

export function picksRefreshOf(before: ProfileSnapshot, after: ProfileSnapshot): PicksRefreshSummary {
  const { lines, steady, changedDimensions } = changeLines(before, after);
  const top = changedDimensions[0];
  const band = top === undefined ? null : (rowsOf(after, [top], before)[0] ?? null);
  return { steady, lines, changedDimensions, band };
}
