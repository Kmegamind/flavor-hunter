import type { Segment } from "../../engine/today/rank-today";
import type { TodayPickView } from "../../server/today/picks";
import type { DishCardModel } from "../dish-card/dish-card";
import { metaLine } from "../dish-card/meta";
import { cardOrigin } from "../dish-card/origin-model";
import { dishTileHue } from "../onboarding/favourites/card";

/**
 * A Today pick as a dish card model (issue #66). The pick comes from POST /api/today/picks (only eligible dishes);
 * the place name and flag come from the places table, read on the server by the Today page and passed in as-is
 * (AC-06-12). A dish with no country, or a code the table lacks, shows its cuisine region and the map-pin mark.
 *
 * Description, native name and the reason are not in the catalog yet (enrichment and Why this come with their own
 * issues), so they are empty here and the card's reason slot is filled by src/features/reasons/.
 */

/** One places-table row as the server sends it (src/server/search/places.ts PlaceHit). */
export interface TodayPlace {
  readonly iso2: string;
  readonly displayName: string;
  readonly flag: string | null;
}

export function todayCardModel(pick: TodayPickView, places: readonly TodayPlace[]): DishCardModel {
  const { dish } = pick;
  const place = dish.countryCode ? places.find((p) => p.iso2 === dish.countryCode) : undefined;
  return {
    name: dish.name,
    nativeName: null,
    description: "",
    emoji: null,
    // The tile's dish-form icon (AC-02-38); null (plate icon) when the pick does not carry it.
    eatFormat: dish.eatFormat ?? null,
    // The cuisine region's hue (AC-11-41), else the per-place hash.
    tileHue: dishTileHue(dish.regionTileHue, dish.countryCode, dish.name),
    place: place ? { name: place.displayName, flag: place.flag } : { name: dish.region, flag: null },
    tag: pick.tag,
    meta: metaLine(pick.segment, {
      makeTimeMin: dish.makeTimeMin,
      homeMakeDifficulty: dish.homeMakeDifficulty,
      eatOutUs: dish.eatOutUs,
      // The pick carries no flavour grammar yet, so a Cook card without practicality data has no meta line.
      flavourGrammar: { base: [], body: [], accent: [] },
    }),
    reason: "",
    flavourRows: [],
    // The version line (AC-02-14): only for a concept with more than one version.
    version: dish.version ?? null,
    // Origin (option B): all null until the catalog labels it; inspiring places named from the same places list.
    ...cardOrigin(dish.origin, (code) => {
      const p = places.find((row) => row.iso2 === code);
      return p ? { name: p.displayName, flag: p.flag } : null;
    }),
  };
}

export const SLOTS_PER_SEGMENT = 3;

/** The three slots of a segment in order (1-3 Cook at home, 4-6 Eat out); null where no pick arrived (yet). */
export function segmentSlots(picks: readonly TodayPickView[] | null, segment: Segment): (TodayPickView | null)[] {
  const first = segment === "cook" ? 1 : SLOTS_PER_SEGMENT + 1;
  return Array.from({ length: SLOTS_PER_SEGMENT }, (_, i) => picks?.find((p) => p.slot === first + i) ?? null);
}
