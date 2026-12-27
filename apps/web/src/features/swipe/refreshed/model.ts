import type { BandRowView } from "../../bands/model";

/**
 * What the Picks Refreshed sheet receives (issue #82; AC-03-18; DESIGN 6.6), built on the server by
 * src/server/swipe/picks-refresh.ts. Words and display-scale band positions only. Plain data, safe for the browser.
 */
export interface PicksRefreshedView {
  /** No tag or anchor changed (AC-03-18): `lines` is just the steady line, and the sheet opens at the medium detent. */
  readonly steady: boolean;
  /** 1-2 change lines from the templates, or "Your taste is steady. Your picks are still a good fit." */
  readonly lines: readonly string[];
  /**
   * Retired with the bands (DESIGN 6.6 step 4, 2026-12-23): the server always sends null and the sheet draws no band
   * row (issue 249). Kept so older answers still parse; remove with the bands feature (issue 253).
   */
  readonly band: BandRowView | null;
}

/** `picks_refreshed_choice` (03-swipe.md, analytics). */
export const PICKS_REFRESHED_CHOICES = ["see_new_picks", "keep_swiping", "dismissed"] as const;
export type PicksRefreshedChoice = (typeof PICKS_REFRESHED_CHOICES)[number];
