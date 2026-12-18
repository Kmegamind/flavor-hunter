// Picks Refreshed change lines (#47, AC-03-18): 1–2 plain lines about what changed in the user's taste, from
// fixed templates keyed by dimension and direction. No LLM (AC-08-24), so they never fail and never need review.
// Input is the snapshot stored before the batch and the one stored after it (03-swipe.md, "Data").
import { BAND_CHANGE_THRESHOLD, SHOWN_BAND_DIMENSIONS, compareBands } from "../bands/bands";
import type { ProfileSnapshot } from "../profile/types";
import type { FlavourDimension } from "../types";

export interface ChangeLineTemplate {
  /** Short name for the generic narrower / wider lines, as on the band row where there is one. */
  readonly name: string;
  /** The band moved towards more of this dimension. */
  readonly up: string;
  /** The band moved towards less of it. */
  readonly down: string;
}

/** Lines for every dimension that can carry ranking weight. FOR OWNER REVIEW together with the identity tags. */
export const CHANGE_LINE_TEMPLATES: Readonly<Partial<Record<FlavourDimension, ChangeLineTemplate>>> = {
  chili_heat: {
    name: "Spice",
    up: "Spice: you're fine with more heat than we thought.",
    down: "Spice: we'll keep the heat gentler.",
  },
  sour_citrus: { name: "Sour", up: "You're warming up to sour.", down: "Sour: we'll go easier on the sharpness." },
  sweet: { name: "Sweet", up: "You're warming up to a touch of sweetness.", down: "Sweet: we'll keep things more savory." },
  umami: { name: "Umami", up: "You're warming up to deep, savory umami.", down: "Umami: we'll keep things lighter." },
  richness: { name: "Richness", up: "You're warming up to rich, slow-cooked dishes.", down: "Richness: we'll lean lighter." },
  funky_ferment: { name: "Funk", up: "You're warming up to funky, fermented flavours.", down: "Funk: we'll keep things cleaner." },
  salty: { name: "Salt", up: "You're happy with a saltier plate.", down: "Salt: we'll go lighter on it." },
  sour_ferment: { name: "Tang", up: "You're warming up to pickles and tang.", down: "Tang: we'll ease off the pickles." },
  warm_earthy_spice: { name: "Warm spice", up: "You're warming up to warm spices.", down: "Warm spice: we'll keep it simpler." },
  herbaceous_green: { name: "Herbs", up: "You're warming up to fresh herbs.", down: "Herbs: we'll keep them on the side." },
  allium_pungent: { name: "Garlic", up: "You're warming up to garlic and onion.", down: "Garlic: we'll go easier on it." },
  fracturability: { name: "Crunch", up: "You're warming up to a good crunch.", down: "Crunch: we'll lean softer." },
  adhesiveness_viscosity: { name: "Sauce", up: "You're warming up to saucy dishes.", down: "Sauce: we'll keep things drier." },
  hardness: { name: "Bite", up: "You're happy with a firmer bite.", down: "Bite: we'll lean softer and more tender." },
  elasticity: { name: "Chew", up: "You're warming up to a bouncy chew.", down: "Chew: we'll keep textures more tender." },
};

/** Shown when no band changed meaningfully (AC-03-18). */
export const STEADY_LINE = "Your taste is steady. Your picks are still a good fit.";

export const MAX_CHANGE_LINES = 2;

const narrowerLine = (name: string) => `${name}: we're getting surer about what you like.`;
const widerLine = (name: string) => `${name}: you're open to a wider range than we thought.`;

export interface ChangeLinesOptions {
  /** Bands to compare. Default: the six My Taste rows, so every line has a band that shows "Changed". */
  readonly dimensions?: readonly FlavourDimension[];
  readonly threshold?: number;
}

export interface ChangeLinesResult {
  /** 1–2 lines, or just `STEADY_LINE`. */
  readonly lines: string[];
  readonly steady: boolean;
  /** Every band that changed, largest first: the "Changed" captions and `n_changed_dims` (AC-05-07, 03 events). */
  readonly changedDimensions: FlavourDimension[];
}

export function changeLines(
  before: ProfileSnapshot,
  after: ProfileSnapshot,
  options: ChangeLinesOptions = {},
): ChangeLinesResult {
  const dimensions = (options.dimensions ?? SHOWN_BAND_DIMENSIONS).filter((d) => CHANGE_LINE_TEMPLATES[d] !== undefined);
  const changes = compareBands(before, after, dimensions, options.threshold ?? BAND_CHANGE_THRESHOLD);
  if (changes.length === 0) return { lines: [STEADY_LINE], steady: true, changedDimensions: [] };
  const lines = changes.slice(0, MAX_CHANGE_LINES).map(({ dimension, direction }) => {
    const t = CHANGE_LINE_TEMPLATES[dimension]!;
    if (direction === "up") return t.up;
    if (direction === "down") return t.down;
    return direction === "narrower" ? narrowerLine(t.name) : widerLine(t.name);
  });
  return { lines, steady: false, changedDimensions: changes.map((c) => c.dimension) };
}
