// What the comfort-zone rows receive from the server (src/server/bands/comfort-zone.ts builds it). Display-scale
// band positions (0-1) and words only: no confidence, weight or other model parameter (05-my-taste.md,
// "Band derivation"). Plain data, safe to send to the browser.
import type { FlavourDimension } from "../../engine/types";

export interface BandExtent {
  readonly low: number;
  readonly high: number;
  readonly sweetSpot: number;
}

export interface BandRowView extends BandExtent {
  readonly dimension: FlavourDimension;
  readonly name: string;
  readonly ends: readonly [string, string];
  /** "Still learning": dashed edges (AC-05-06). */
  readonly uncertain: boolean;
  /** First visit after a Picks Refreshed moved this band (AC-05-07). */
  readonly changed: boolean;
  /** The extent the user last saw, when `changed`: the band slides from it once and it stays as a dashed outline. */
  readonly previous: BandExtent | null;
  /** The spoken label (AC-05-08). */
  readonly label: string;
}

export interface ComfortZoneView {
  readonly rows: readonly BandRowView[];
}
