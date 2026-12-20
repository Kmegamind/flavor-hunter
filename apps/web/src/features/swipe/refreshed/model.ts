import type { BandRowView } from "../../bands/model";

/**
 * What the Picks Refreshed sheet receives (issue #82; AC-03-18; DESIGN 6.6), built on the server by
 * src/server/swipe/picks-refresh.ts. Words and display-scale band positions only. Plain data, safe for the browser.
 */
export interface PicksRefreshedView {
  /** No My Taste band moved meaningfully: `lines` is just the steady line. */
  readonly steady: boolean;
  /** 1-2 change lines from the templates, or "Your taste is steady. Your picks are still a good fit." */
  readonly lines: readonly string[];
  /** The most-changed band, drawn at its new extent with the old one kept as an outline; null when steady. */
  readonly band: BandRowView | null;
}

/** `picks_refreshed_choice` (03-swipe.md, analytics). */
export const PICKS_REFRESHED_CHOICES = ["see_new_picks", "keep_swiping", "dismissed"] as const;
export type PicksRefreshedChoice = (typeof PICKS_REFRESHED_CHOICES)[number];
