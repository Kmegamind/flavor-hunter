import "server-only";

/**
 * Place search (AC-01-05): filter the single `places` table by display name and alternative names
 * ("Korea" finds South Korea). Results carry only the table's display name and flag (AC-06-12); alternative names
 * are search keys, never shown. Pure function; src/server/places/places.ts loads the rows.
 */
import { norm, startsAtWord } from "./text";

/** The `places` columns the search reads. */
export interface PlaceRow {
  iso2: string;
  display_name: string;
  /** Null when the places table gives the place no flag. */
  flag_emoji: string | null;
  alt_names: readonly string[];
}

export interface PlaceHit {
  iso2: string;
  displayName: string;
  flag: string | null;
}

/**
 * Rank of a name against the typed text: 0 equal, 1 starts with it, 2 a later word starts with it, null no match.
 * Spacing is ignored, so "southkorea" finds "South Korea" and "korea" finds it from a later word; never from the
 * middle of a word (issue 173).
 */
function rankName(name: string, q: string): number | null {
  const n = norm(name);
  if (n === q || n.replaceAll(" ", "") === q.replaceAll(" ", "")) return 0;
  if (n.startsWith(q) || n.replaceAll(" ", "").startsWith(q.replaceAll(" ", ""))) return 1;
  if (startsAtWord(n, q)) return 2;
  return null;
}

const byDisplayName = (a: PlaceRow, b: PlaceRow) => {
  const x = norm(a.display_name);
  const y = norm(b.display_name);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** A place row as `{ iso2, displayName, flag }`, unchanged; screens show it with the UI kit's PlaceMark. */
export const placeHitOf = (p: PlaceRow): PlaceHit => ({ iso2: p.iso2, displayName: p.display_name, flag: p.flag_emoji });
const hit = placeHitOf;

/**
 * Places matching the typed text, best first: an equal name, then a name that starts with the text, then one with
 * a later word that does; the display name beats an alternative name at the same rank; ties by display name.
 * Empty text lists every place by display name (the full home picker list).
 */
export function searchPlaces(places: readonly PlaceRow[], text: string): PlaceHit[] {
  const q = norm(text);
  if (q === "") return [...places].sort(byDisplayName).map(hit);
  const ranked: { p: PlaceRow; rank: number }[] = [];
  for (const p of places) {
    const display = rankName(p.display_name, q);
    const alts = p.alt_names.map((a) => rankName(a, q)).filter((r): r is number => r !== null);
    // display name at rank r sorts as 2r, an alternative name as 2r + 1
    const scores = [...(display === null ? [] : [2 * display]), ...alts.map((r) => 2 * r + 1)];
    if (scores.length > 0) ranked.push({ p, rank: Math.min(...scores) });
  }
  ranked.sort((a, b) => a.rank - b.rank || byDisplayName(a.p, b.p));
  return ranked.map((r) => hit(r.p));
}
