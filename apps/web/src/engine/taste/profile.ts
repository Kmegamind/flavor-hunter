// Profile state (AC-12-01) and the catalog lookups every rule shares.
import type { TasteCatalog, TasteDish, TasteProfile } from "./types";

export interface CreateProfileInput {
  readonly home_countries: readonly string[];
  readonly region_baseline?: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

/** A new, empty profile (AC-12-01). region_baseline is stored as given and never moves another field. */
export function createProfile(input: CreateProfileInput): TasteProfile {
  const baseline: Record<string, Record<string, number>> = {};
  for (const [country, offsets] of Object.entries(input.region_baseline ?? {})) baseline[country] = { ...offsets };
  return {
    home_countries: [...input.home_countries],
    region_baseline: baseline,
    anchors: [],
    answers: {},
    ceilings: {},
    avoid_ingredients: [],
    downranked: [],
    excluded: [],
    p_eaten_adj: {},
    version_choice: {},
    hidden_tags: [],
  };
}

/** The version row for `id`; throws when `id` is not one (a concept id, an unknown id; AC-12-02). */
export function versionRow(catalog: TasteCatalog, id: string): TasteDish {
  const dish = catalog.get(id);
  if (!dish) throw new Error(`taste: "${id}" is not a version row in the catalog`);
  return dish;
}
