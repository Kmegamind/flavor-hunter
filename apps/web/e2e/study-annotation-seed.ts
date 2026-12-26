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

/**
 * Sets the taste-model columns (#258 layer 3, #259 popularity, #281 meal_eligible) on an added row. Since #266 a dish
 * without them has no taste row and is hidden on Swipe and Today (owner answer 3, AC-11-42), so without this the
 * flows that sign up and open Today or Swipe would find no dish at all. Distinct (eat_format, main_ingredient) per
 * index, so no two added dishes share a family (AC-12-23); mains are meal-eligible, desserts are not (AC-02-05).
 * Values come from the allowed lists of supabase/migrations/20261224200000_relabel_catalog.sql, as in
 * tests/taste/route-fixtures.ts `tasteColumns` (not imported: that file loads server-only modules). Main ingredients
 * are plant-based so no layer-3 value hints at a dietary rule; the rules themselves come from `dish_dietary` below.
 */
const EAT_FORMATS = [
  "rice_plate",
  "rice_cooked_in",
  "noodle_soup",
  "noodles_tossed",
  "soup_stew_bowl",
  "wrap_bread",
  "dumpling_bun",
  "shared_pot",
  "pancake",
  "rice_roll",
  "skewer_handheld",
  "salad",
  "plate",
  "porridge",
] as const;
const MAINS = ["vegetable", "legume", "grain_noodle", "mixed"] as const;
const PATTERNS = ["clean_savoury", "rich_savoury", "herb_fresh", "sour_savoury", "spicy_savoury"] as const;
const CARRIERS = ["light_sauce", "broth", "thick_sauce", "dry_stirfry", "plain"] as const;
const SOURCE_FAMILIES = [
  "citrusy",
  "fruity",
  "herbal",
  "roasted_smoky",
  "spicy_warm",
  "nutty",
  "mushroom",
  "caramel",
  "cheesy",
  "dairy_cream",
  "coconut",
  "numbing",
  "marine",
  "fermented_bean",
  "pickled",
  "pungent_funk",
] as const;

function tasteColumns(i: number, mealRole: string): Record<string, unknown> {
  const sources: Record<string, number> = Object.fromEntries(SOURCE_FAMILIES.map((f) => [f, 0]));
  sources.citrusy = 0.8;
  sources.herbal = 0.6;
  return {
    is_common_version: true,
    // Each added dish is its own single-row concept and a catalog row, so the pipeline derives it as the shown
    // common version (AC-11-53); with the column default (false) Today and Swipe would find no dish.
    shown_common_version: true,
    meal_eligible: mealRole === "main",
    pattern: PATTERNS[i % PATTERNS.length],
    carrier: CARRIERS[i % CARRIERS.length],
    sauce_amount: 0.5,
    sauce_thickness: 0.5,
    crisp_element: "none",
    crisp_strength: 0,
    main_ingredient: MAINS[Math.floor(i / EAT_FORMATS.length) % MAINS.length],
    main_seasoned: "carried",
    eat_format: EAT_FORMATS[i % EAT_FORMATS.length],
    numbing: 0,
    funk_type: "none",
    eaten_with: [],
    flavour_sources: sources,
    pop_global: 0.9,
    pop_source: "wikimedia",
    pop_home_cn: null,
    pop_home_cn_source: null,
    china_tier: null,
  };
}

async function seedTaste(db: pg.Client, dishId: string, index: number, mealRole: string): Promise<void> {
  const columns = Object.entries(tasteColumns(index, mealRole));
  const assignments = columns.map(([column, value], k) =>
    typeof value === "object" && value !== null ? `${column} = $${k + 2}::jsonb` : `${column} = $${k + 2}`,
  );
  await db.query(`update public.dishes set ${assignments.join(", ")} where dish_id = $1`, [
    dishId,
    ...columns.map(([, value]) => (typeof value === "object" && value !== null ? JSON.stringify(value) : value)),
  ]);
}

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
    await seedTaste(db, dishId, i, i % 4 === 3 ? "dessert" : "main");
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
