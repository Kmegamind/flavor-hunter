// Words on the comfort-zone band rows (feature 05, AC-05-05, AC-05-08, AC-05-10; DESIGN 5.13). Pure data and text:
// no numbers ever reach the screen or the spoken label. The six My Taste rows use the end labels of AC-05-05; the
// other weighted dimensions (shown only under "Show all flavors", AC-05-11) reuse the change-line names.
// THE WORDS FOR THE NON-DEFAULT DIMENSIONS AND THE MIDDLE WORDS ARE FOR OWNER REVIEW.
import type { FlavourDimension } from "../../engine/types";

export interface BandWords {
  /** Row title, e.g. "Heat". */
  readonly name: string;
  /** End labels under the track, left and right (AC-05-05). */
  readonly ends: readonly [string, string];
  /** Spoken words for the low, middle and high third of the 0-1 scale (AC-05-08). */
  readonly scale: readonly [string, string, string];
}

export const BAND_WORDS: Readonly<Partial<Record<FlavourDimension, BandWords>>> = {
  chili_heat: { name: "Heat", ends: ["mild", "hot"], scale: ["mild", "medium", "hot"] },
  sour_citrus: { name: "Sour", ends: ["gentle", "puckery"], scale: ["gentle", "tangy", "puckery"] },
  sweet: { name: "Sweet", ends: ["barely", "very"], scale: ["barely sweet", "lightly sweet", "very sweet"] },
  umami: { name: "Umami", ends: ["light", "deep"], scale: ["light", "savory", "deep"] },
  richness: { name: "Richness", ends: ["light", "rich"], scale: ["light", "hearty", "rich"] },
  funky_ferment: { name: "Funk", ends: ["clean", "funky"], scale: ["clean", "a little funky", "funky"] },
  salty: { name: "Salt", ends: ["light", "salty"], scale: ["lightly salted", "well seasoned", "salty"] },
  sour_ferment: { name: "Tang", ends: ["fresh", "pickled"], scale: ["fresh", "lightly pickled", "pickled"] },
  warm_earthy_spice: { name: "Warm spice", ends: ["plain", "spiced"], scale: ["plain", "lightly spiced", "warmly spiced"] },
  herbaceous_green: { name: "Herbs", ends: ["few", "lots"], scale: ["few herbs", "some herbs", "lots of herbs"] },
  allium_pungent: { name: "Garlic", ends: ["mellow", "pungent"], scale: ["mellow", "garlicky", "pungent"] },
  fracturability: { name: "Crunch", ends: ["soft", "crunchy"], scale: ["soft", "a little crunch", "crunchy"] },
  adhesiveness_viscosity: { name: "Sauce", ends: ["dry", "saucy"], scale: ["dry", "lightly sauced", "saucy"] },
  hardness: { name: "Bite", ends: ["tender", "firm"], scale: ["tender", "medium", "firm"] },
  elasticity: { name: "Chew", ends: ["tender", "bouncy"], scale: ["tender", "springy", "bouncy"] },
};

/** The word for a point on the 0-1 display scale: low, middle or high third. */
export function scaleWord(dimension: FlavourDimension, value: number): string {
  const words = BAND_WORDS[dimension]!.scale;
  if (value < 1 / 3) return words[0];
  if (value < 2 / 3) return words[1];
  return words[2];
}

export interface BandShape {
  readonly low: number;
  readonly high: number;
  readonly sweetSpot: number;
  readonly uncertain: boolean;
}

export const STILL_LEARNING = "Still learning";
export const CHANGED = "Changed";

/** The row's spoken label (AC-05-08): "Heat: you enjoy mild to medium, sweet spot is medium. Still learning." */
export function bandLabel(dimension: FlavourDimension, band: BandShape, changed: boolean): string {
  const from = scaleWord(dimension, band.low);
  const to = scaleWord(dimension, band.high);
  const range = from === to ? from : `${from} to ${to}`;
  const status = changed ? ` ${CHANGED}.` : band.uncertain ? ` ${STILL_LEARNING}.` : "";
  return `${BAND_WORDS[dimension]!.name}: you enjoy ${range}, sweet spot is ${scaleWord(dimension, band.sweetSpot)}.${status}`;
}

/** The "What do these mean?" sheet (AC-05-10). */
export const BANDS_HELP_TITLE = "What do these mean?";
export const BANDS_HELP_TEXT =
  "The shaded band is your comfort zone — dishes inside it are ones you're likely to enjoy. The dot is your sweet spot. To change it, tell us how dishes taste to you — tap Too spicy or Not for me on any pick.";
