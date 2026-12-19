/**
 * Catalog rows for e2e/study-annotation.spec.ts (issue #95), added by the global setup. Annotation mode shows the 40
 * dishes of ANNOTATION_SET that are in the catalog snapshot, and the server reads the snapshot once per engine
 * version, so the rows must be there before the first request (a spec that adds rows later would need its own
 * engine_config version, which races with e2e/study-rating.spec.ts). Rows that already exist (a stack with a
 * published catalog) are left alone; only the rows added here are removed afterwards.
 *
 * Every added dish carries LLM_VALUE on every flavour dimension, so the spec can check that no catalog value reaches
 * the page. Dietary statuses follow e2e/study-rating.spec.ts: unknown for the rules the catalog-coverage footnote
 * names, compatible otherwise, so onboarding's footnote stays as it is.
 */
import type pg from "pg";

import { DIETARY_RULES, FLAVOUR_DIMENSIONS } from "../src/engine/types";
import { ANNOTATION_SET } from "../src/features/study/annotation/annotation-set";
import { FALLBACK_INCOMPLETE_RULES } from "../src/features/rules/rules";

/** The value every flavour dimension of an added dish carries; it must never appear on the annotation page. */
export const LLM_VALUE = 0.37;
/** Names of the added dishes: "Annotation test dish 00" ... in ANNOTATION_SET order. */
export const annotationTestName = (i: number) => `Annotation test dish ${String(i).padStart(2, "0")}`;
/** Places the global setup adds (or the stack already has). */
const COUNTRIES = ["JP", "NL", "IT", "MX", "KR"] as const;
const RICE = { base: [], body: [{ ingredient: "rice", prominence: 0.9, drives: [] }], accent: [] };

/** Adds the annotation dishes the catalog lacks; returns the ids added. */
export async function seedAnnotationDishes(db: pg.Client): Promise<string[]> {
  const added: string[] = [];
  for (const [i, { dishId }] of ANNOTATION_SET.entries()) {
    const { rowCount } = await db.query(
      `insert into public.dishes (
          dish_id, concept_id, source, catalog_source, batch, canonical_name, variant_label, name_norm, region,
          subregion, country_code, meal_role, course_group, is_gated, is_eligible_after_consensus, rating_source,
          label_version, ${FLAVOUR_DIMENSIONS.join(", ")}, hidden_ingredient_risks, flavour_grammar, numbing_level,
          numbing_is_optional, numbing_ingredients, numbing_level_source, numbing_level_version, make_time_min,
          make_time_min_source, home_make_difficulty, home_make_difficulty_source, eat_out_us, eat_out_us_source,
          native_name_candidates)
       values ($1, $1, 'catalog', 'flavor_hunter_catalog', 'test', $2, null, lower($2), 'Test', null, $3,
               $4, case when $4 = 'dessert' then 'sweet' else 'main' end, false, true, 'llm_draft', 'test',
               ${FLAVOUR_DIMENSIONS.map((_, k) => `$${k + 5}`).join(", ")}, null, $${FLAVOUR_DIMENSIONS.length + 5}::jsonb,
               0, false, array[]::text[], 'ingredient_lexicon', 'test', 20, 'test', 1, 'test', null, 'unlabelled',
               '[]'::jsonb)
       on conflict do nothing`,
      [
        dishId,
        annotationTestName(i),
        COUNTRIES[i % COUNTRIES.length],
        i % 4 === 3 ? "dessert" : "main",
        ...FLAVOUR_DIMENSIONS.map(() => LLM_VALUE),
        JSON.stringify(RICE),
      ],
    );
    if (!rowCount) continue;
    added.push(dishId);
    for (const rule of DIETARY_RULES) {
      const status = (FALLBACK_INCOMPLETE_RULES as readonly string[]).includes(rule) ? "unknown" : "compatible";
      await db.query(
        `insert into public.dish_dietary (dish_id, rule, status, status_source, derived_from, labelled_status)
         values ($1, $2, $3, 'label', 'test', $3)`,
        [dishId, rule, status],
      );
    }
  }
  return added;
}

export async function removeAnnotationDishes(db: pg.Client, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.query("delete from public.dish_dietary where dish_id = any ($1::text[])", [ids]);
  await db.query("delete from public.dishes where dish_id = any ($1::text[])", [ids]);
}
