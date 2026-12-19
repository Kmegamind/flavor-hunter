import "server-only";

import type { PlaceIndex } from "../places/places";
import { placeHitOf, type PlaceHit } from "../search/places";

/**
 * The Passport, computed on the server so every screen agrees (issue #69, docs/features/06-passport.md).
 * Pure functions: stamps in, stamps grouped by place, places counted and the level out.
 *
 * - One stamp per eaten dish, with the number of meals (AC-06-02); stamps come from the `stamps` view over meal logs
 *   that were not undone, so an undone meal no longer counts (AC-06-03).
 * - A place is an ISO code from the dish's catalog row that the `places` table knows; each code counts once
 *   (AC-06-13). Names and flags come only from the places table (AC-06-12).
 * - A dish with no country (or a code the places table lacks) is grouped under its cuisine region and does not count
 *   toward places or the level (AC-06-11). A dish that left the catalog is grouped as unknown and does not count.
 */

export interface Level {
  readonly level: number;
  readonly name: string;
  /** Stamped places needed to reach this level. */
  readonly minPlaces: number;
}

/** Levels by number of stamped places (AC-06-14, Q8). */
export const LEVELS: readonly Level[] = Object.freeze([
  { level: 1, name: "Homebody", minPlaces: 0 },
  { level: 2, name: "Taster", minPlaces: 2 },
  { level: 3, name: "Explorer", minPlaces: 4 },
  { level: 4, name: "Wanderer", minPlaces: 7 },
  { level: 5, name: "Navigator", minPlaces: 11 },
  { level: 6, name: "Cartographer", minPlaces: 16 },
]);

export interface NextLevel {
  readonly level: number;
  readonly name: string;
  /** How many more places the progress caption names (AC-06-14). */
  readonly placesMissing: number;
}

export interface LevelStatus {
  readonly level: number;
  readonly name: string;
  /** Null at the top level. */
  readonly next: NextLevel | null;
}

/** The level for `places` stamped places, and the gap to the next one. */
export function levelFor(places: number): LevelStatus {
  let i = 0;
  while (i + 1 < LEVELS.length && places >= LEVELS[i + 1].minPlaces) i += 1;
  const current = LEVELS[i];
  const upcoming = LEVELS[i + 1];
  return {
    level: current.level,
    name: current.name,
    next: upcoming ? { level: upcoming.level, name: upcoming.name, placesMissing: upcoming.minPlaces - places } : null,
  };
}

/** One stamp with the place facts of its dish (from the catalog; null when the dish left the catalog). */
export interface StampRecord {
  readonly dishId: string;
  /** Meals not undone ("x{n}" badge). */
  readonly count: number;
  readonly firstEatenAt: string;
  readonly lastEatenAt: string;
  /** The dish's ISO 3166-1 alpha-2 code, or null when the catalog has none. */
  readonly placeCode: string | null;
  /** The dish's cuisine region, or null when the dish is no longer in the catalog. */
  readonly region: string | null;
}

export type PassportGroup =
  | { readonly kind: "place"; readonly place: PlaceHit; readonly count: number; readonly dishIds: readonly string[] }
  | { readonly kind: "region"; readonly region: string; readonly count: number; readonly dishIds: readonly string[] }
  | { readonly kind: "unknown"; readonly count: number; readonly dishIds: readonly string[] };

export interface PassportSummary {
  readonly stamps: readonly StampRecord[];
  /** One group per place (or region, for dishes with no known place), most stamps first, then by name. */
  readonly groups: readonly PassportGroup[];
  /** Stamped dishes. */
  readonly nDishes: number;
  /** Stamped places (AC-06-13): the only number the level is computed from. */
  readonly nPlaces: number;
  readonly level: LevelStatus;
}

/** The place of a stamp that counts, or null when it is grouped by region (or unknown). */
export function countedPlace(stamp: Pick<StampRecord, "placeCode">, places: PlaceIndex): PlaceHit | null {
  const row = stamp.placeCode ? places.byCode.get(stamp.placeCode) : undefined;
  return row ? placeHitOf(row) : null;
}

const groupName = (g: PassportGroup) => (g.kind === "place" ? g.place.displayName : g.kind === "region" ? g.region : "");

export function summarizePassport(records: readonly StampRecord[], places: PlaceIndex): PassportSummary {
  const stamps = records.filter((s) => s.count >= 1);
  const byKey = new Map<string, { group: Omit<PassportGroup, "count" | "dishIds">; dishIds: string[] }>();
  for (const s of stamps) {
    const place = countedPlace(s, places);
    const key = place ? `place:${place.iso2}` : s.region !== null ? `region:${s.region}` : "unknown";
    let entry = byKey.get(key);
    if (!entry) {
      const group = place
        ? { kind: "place" as const, place }
        : s.region !== null
          ? { kind: "region" as const, region: s.region }
          : { kind: "unknown" as const };
      entry = { group, dishIds: [] };
      byKey.set(key, entry);
    }
    entry.dishIds.push(s.dishId);
  }
  const groups = [...byKey.values()]
    .map(({ group, dishIds }) => ({ ...group, count: dishIds.length, dishIds }) as PassportGroup)
    .sort((a, b) => {
      if ((a.kind === "unknown") !== (b.kind === "unknown")) return a.kind === "unknown" ? 1 : -1;
      return b.count - a.count || groupName(a).localeCompare(groupName(b), "en");
    });
  const nPlaces = groups.filter((g) => g.kind === "place").length;
  return { stamps, groups, nDishes: stamps.length, nPlaces, level: levelFor(nPlaces) };
}

/** The stamps as they were before one more meal of `dishId` (used to tell what an Eat this changed). */
export function withoutOneMeal(stamps: readonly StampRecord[], dishId: string): StampRecord[] {
  return stamps.flatMap((s) => (s.dishId !== dishId ? [s] : s.count > 1 ? [{ ...s, count: s.count - 1 }] : []));
}
