import "server-only";

import { TASTE_CONSTANTS as K } from "../../engine/config/taste-constants";
import { createProfile, replay } from "../../engine/taste";
import { MAIN_LABELS, TAG_RULES, hideTag, mainTagId, mainTagRule, tagsFor, type TagRule } from "../../engine/taste/tags";
import type { StartingDishView, TasteProfileView } from "../../features/my-taste/model";
import { tileHue, tileSeed } from "../../features/onboarding/favourites/card";
import { getEligibleDishes, type EligibilityDeps } from "../eligibility/service";
import type { PlaceIndex } from "../places/places";
import { placeHitOf } from "../search/places";
import { engineCatalog, tasteEvents, type TasteRows } from "../taste/taste-input";

export type { TasteProfileView } from "../../features/my-taste/model";

/**
 * The Taste profile section's data (issue 253; docs/features/05-my-taste.md AC-05-28, AC-05-29; 12 AC-12-19, AC-12-20;
 * DESIGN 6.8 row 2).
 *
 * The profile is replayed from the same rows Swipe and Today replay (`tasteEvents`, AC-12-08), the user's hidden tags
 * (`user_hidden_tags`) are applied (AC-12-20), and the engine's tags (src/engine/taste/tags, issue 245) are read off
 * it. The dietary floor is the one shared eligibility entry point (getEligibleDishes on the `eat_this` surface, 07): a
 * dish it refuses (a broken rule, unknown composition, over the user's heat) still counts as tag evidence but is never
 * an example, and a tag with too few showable examples is hidden (AC-12-19). With no tag, the user's starting dishes
 * (onboarding favourites and Crave answers, DESIGN 6.8 row 2) are listed, again only eligible ones.
 *
 * Only tag ids, tag names and dish names leave the server: no layer-1 value, score, band, sweet spot or evidence count
 * (AC-05-29, AC-12-03). Tags change only when the stored answers or hidden tags change (AC-05-03): this is a pure
 * replay of stored rows.
 */

export interface TasteProfileDeps {
  /** The user's taste rows, the same reader Swipe and Today replay (supabaseTasteRows). */
  tasteRows(userId: string): Promise<TasteRows>;
  /** Live `user_hidden_tags.tag_id` rows. */
  hiddenTagIds(userId: string): Promise<readonly string[]>;
  /** getEligibleDishes; its catalog() is the catalog snapshot the profile is replayed against. */
  readonly eligibility: EligibilityDeps;
  places(): Promise<PlaceIndex>;
}

/** The tag rule a stored tag id names: a listed rule, or a standalone main tag (Appendix A group F). */
export function tagRuleById(tagId: string): TagRule | undefined {
  const listed = TAG_RULES.find((r) => r.tag_id === tagId);
  if (listed) return listed;
  const main = Object.keys(MAIN_LABELS).find((m) => mainTagId(m) === tagId);
  return main ? mainTagRule(main) : undefined;
}

export async function loadTasteProfile(deps: TasteProfileDeps, userId: string): Promise<TasteProfileView> {
  const [rows, hidden, eligible, snapshot, places] = await Promise.all([
    deps.tasteRows(userId),
    deps.hiddenTagIds(userId),
    getEligibleDishes(userId, "eat_this", deps.eligibility),
    deps.eligibility.catalog(),
    deps.places(),
  ]);
  const engine = engineCatalog(snapshot);
  const events = tasteEvents(rows, snapshot);
  let profile = replay(createProfile({ home_countries: [...rows.homes] }), events.map((e) => e.event), engine.rows);
  for (const id of hidden) {
    const rule = tagRuleById(id);
    if (rule) profile = hideTag(profile, rule);
  }

  // Only dishes the shared eligibility function hands out are ever named (07, AC-12-19).
  const showable = (id: string) => eligible.dishById.has(id);
  const nameOf = (id: string) => snapshot.dishById.get(id)?.canonicalName;

  const tags = tagsFor(profile, engine.rows, { isEligible: (d) => showable(d.version_id) }).flatMap((t) => {
    const examples = t.examples.flatMap((id) => {
      const name = nameOf(id);
      return name && showable(id) ? [{ dishId: id, name, crave: profile.answers[id] === K.V_CRAVE }] : [];
    });
    return examples.length >= K.TAG_EXAMPLES_MIN ? [{ tagId: t.tag_id, name: t.name, examples }] : [];
  });
  // Starting dishes: the onboarding favourites in their order, then any Crave answers in answer order. Always sent
  // (round 3; AC-05-28, AC-05-03): the client shows them when no tag is left, also right after "Not right" hides the
  // last one, so the screen matches a reload.
  const ids: string[] = [];
  for (const e of events) {
    const v = e.event.version_id;
    if (e.event.kind === "favourite" && !ids.includes(v)) ids.push(v);
  }
  for (const [v, value] of Object.entries(profile.answers)) {
    if (value === K.V_CRAVE && !ids.includes(v)) ids.push(v);
  }
  const startingDishes = ids.flatMap((id): StartingDishView[] => {
    const dish = snapshot.dishById.get(id);
    if (!dish || !showable(id)) return [];
    const row = dish.countryCode ? places.byCode.get(dish.countryCode) : undefined;
    const hit = row ? placeHitOf(row) : null;
    return [
      {
        dishId: id,
        name: dish.canonicalName,
        place: hit ? { name: hit.displayName, flag: hit.flag } : { name: dish.region, flag: null },
        tileHue: tileHue(tileSeed(dish.countryCode, dish.canonicalName)),
      },
    ];
  });
  return { tags, startingDishes };
}
