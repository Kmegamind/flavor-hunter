# Marts: what the app loads

The marts are dbt tables in the Postgres schema `marts`. They are the **column contract** between the pipeline and
the app: the app's catalog migration creates tables with these names, columns and types, and the load copies the
marts into them. A change to a column here is a change to that contract: update this file, the model's YAML
(`_dish_marts.yml`, `_place_marts.yml`) and the app migration together.

Every mart is rebuilt from scratch on each run (`flavor-pipeline all`) and is only loaded when `dbt build` passes:
any error-severity test failure stops the run (AC-11-08).

| Mart | App table | Grain | Rows (seed catalog, 2026-12-18) |
|---|---|---|---:|
| `dim_dish` | `dishes` | one row per catalog dish | 2,237 |
| `dish_dietary` | `dish_dietary` | one row per dish and dietary rule (exactly 13 per dish) | 29,081 |
| `dish_ingredients` | `dish_ingredients` | one row per flavour-grammar ingredient | 10,385 |
| `dish_aliases` | `dish_aliases` | one row per dish and normalised alias | 2,636 |
| `dish_external_refs` | `dish_external_refs` | one row per counted external match (dish × source × external id) | 1,992 |
| `dim_place` | `places` | one row per ISO 3166 alpha-2 code used anywhere | see `_place_marts.yml` |
| `region_priors` | `region_priors` | one row per cuisine region × meal group × dimension | see `_place_marts.yml` |

Alias, external-ref and native-name counts depend on the external data on disk (Wikidata, WorldCuisines); the
numbers above come from the main checkout's `data/external/`, which has no Wikidata native labels yet.

Keys: `dish_id` (text, e.g. `EA-JP-044/ref`) joins every dish mart; `country_code` / `iso2` joins places.

## `dim_dish`

| Column | Type | Null | Meaning |
|---|---|---|---|
| `dish_id` | text | no | Primary key. `<area>-<country/region>-<nnn>/<variant>` |
| `concept_id` | text | no | The dish concept (part before `/`); variants of one concept share it |
| `source` | text | no | Always `catalog`. The app's own `llm_lookup` dishes never come from the pipeline |
| `catalog_source` | text | no | Catalog release the row came from (`flavor_hunter_catalog`), for attribution |
| `batch` | text | yes | Labelling batch |
| `canonical_name` | text | no | English display name |
| `variant_label` | text | yes | The specific version rated, e.g. `anko` |
| `name_norm` | text | no | Normalised name for search (lower case, no accents or punctuation) |
| `region` | text | no | Cuisine region (internal grouping for priors; shown only when there is no country) |
| `subregion` | text | yes | Finer origin, e.g. `Hong Kong` |
| `country_code` | text | yes | ISO 3166 alpha-2, references `places.iso2`; null when the dish has no single country |
| `meal_role` | text | no | `main`, `snack`, `dessert`, `side`, `small plate`, `seasonal` |
| `course_group` | text | no | `main` (every main, however sweet; #141), `sweet` (dessert, or `sweet` ≥ 0.6 in any other role), `savory_other` (the rest). Retrieval partition; replaces the untested v2.0.2 `course_group` migration |
| `is_gated` | boolean | no | Acquired-taste dish, shown only after the user signals openness |
| `is_eligible_after_consensus` | boolean | no | Catalog flag carried over |
| `rating_source` | text | no | How the labels were made (`llm_draft` today) |
| `label_version` | text | no | Label schema / calibration version of the row |
| `sweet` … `bitter` | float8 | no | The 17 flavour/texture dimensions, each in [0, 1]: `sweet`, `salty`, `sour_citrus`, `sour_ferment`, `umami`, `richness`, `chili_heat`, `warm_earthy_spice`, `herbaceous_green`, `allium_pungent`, `hardness`, `elasticity`, `fracturability`, `adhesiveness_viscosity`, `serving_temp`, `funky_ferment`, `bitter`. Which carry ranking weight is decided by the dimension gate (AC-11-23), not here |
| `hidden_ingredient_risks` | text | yes | Free-text note, e.g. "curry paste may contain shrimp" (also on every `dish_dietary` row) |
| `flavour_grammar` | jsonb | no | `{"base": [...], "body": [...], "accent": [...]}`; each item `{ingredient, prominence, drives, optional?}`. Same content as `dish_ingredients` |
| `numbing_level` | smallint | no | 0 none, 1 a little (or only optional), 2 strongly numbing |
| `numbing_is_optional` | boolean | no | Every numbing ingredient is optional ("Skip the {ingredient}.") |
| `numbing_ingredients` | text[] | no | Grammar ingredients that matched a numbing term; empty if none |
| `numbing_level_source`, `numbing_level_version` | text | no | `ingredient_lexicon`, and rule + lexicon version |
| `make_time_min` | smallint | yes | Minutes to make at home; null until labelled |
| `home_make_difficulty` | smallint | yes | 0 easy … 3 a project; null until labelled |
| `eat_out_us` | smallint | yes | 1 hard to find in the US … 5 everywhere; null until labelled |
| `*_source`, `*_version` | text | source no, version yes | Provenance of each practicality field (`unlabelled` and null today) |
| `native_name_candidates` | jsonb | no | Array of `{"lang", "name", "qid"}` from the dish's best counted Wikidata match (CC0), sorted by `lang`, `name`; `[]` when none. Candidates only: feature 08 picks what to show |

## `dish_dietary`

Exactly 13 rows per dish. `unknown` is never treated as compatible: the app hides those dishes from users with
that rule. The status is the one `int_dietary_derived` decided, unchanged (a dbt test checks every row).

| Column | Type | Null | Meaning |
|---|---|---|---|
| `dish_id` | text | no | References `dishes.dish_id` |
| `rule` | text | no | `vegetarian`, `vegan`, `halal`, `pork_free`, `dairy_free`, `egg_free`, `fish_free`, `shellfish_free`, `tree_nut_free`, `peanut_free`, `gluten_free`, `soy_free`, `sesame_free`. `fish_free` is the legacy status covering fish and shellfish (Q11) |
| `status` | `public.dietary_status` | no | `compatible`, `omit_on_request`, `unknown`, `variant_only`, `not_compatible` |
| `status_source` | text | no | `label` (catalog value), `ingredients` (a required grammar ingredient matches the rule's lexicon: `not_compatible`), `implied` (follows from a definition, Q26: `compatible`) |
| `derived_from` | text | no | `label`: the catalog column; `ingredients`: the matching ingredients; `implied`: the rule(s) it follows from |
| `labelled_status` | `public.dietary_status` | no | The catalog status before derivation |
| `hidden_ingredient_risks` | text | yes | The dish's hidden-ingredient-risk note (same on all 13 rows) |

Primary key: (`dish_id`, `rule`).

## `dish_ingredients`

| Column | Type | Null | Meaning |
|---|---|---|---|
| `dish_id` | text | no | References `dishes.dish_id` |
| `tier` | text | no | `base` (sauce, broth), `body` (main components), `accent` (garnish, finish) |
| `position` | bigint | no | 1-based position within the tier, as in the grammar |
| `ingredient` | text | no | As written in the grammar |
| `ingredient_norm` | text | no | Normalised like the ingredient lexicon's terms (for skip terms and lexicon checks) |
| `prominence` | float8 | yes | 0–1; null if the grammar has none |
| `drives` | text[] | no | Flavour dimensions the ingredient drives, in grammar order; empty if none |
| `is_optional` | boolean | no | True only for an explicit `"optional": true`; anything else counts as required |

Primary key: (`dish_id`, `tier`, `position`).

## `dish_aliases`

Other names a dish is searched by (onboarding favourites search, catalog-first lookup). Taken only from the dish's
**best counted** match per source (`exact`, `alias`, `fuzzy_high`), so a weaker second match never adds names.
Names that normalise to the dish's own name are left out; duplicates keep the first source in the order of the
`source` list below.

| Column | Type | Null | Meaning |
|---|---|---|---|
| `dish_id` | text | no | References `dishes.dish_id` |
| `alias` | text | no | The name as the source writes it |
| `alias_norm` | text | no | Normalised for matching (native-script labels only lower-cased and trimmed) |
| `language` | text | yes | Wikidata: language code (`en` for labels and aliases, e.g. `ja` for native labels); WorldCuisines: the language name it gives, or null |
| `source` | text | no | `wikidata_label`, `wikidata_alias`, `wikidata_native_label`, `worldcuisines_name`, `worldcuisines_alias` |
| `external_id` | text | no | Wikidata QID or WorldCuisines row index |
| `match_tier` | text | no | Tier of the match the alias came through |
| `licence` | text | no | `CC0 1.0` (Wikidata) or `unstated` (WorldCuisines, see its `SOURCE.md`) |
| `is_displayable` | boolean | no | True only for Wikidata. WorldCuisines names are search keys and are never shown to users |

Primary key: (`dish_id`, `alias_norm`).

## `dish_external_refs`

Counted external matches only (`exact`, `alias`, `fuzzy_high`; AC-11-06). Reference data: nothing here changes a
catalog value.

| Column | Type | Null | Meaning |
|---|---|---|---|
| `ref_key` | text | no | Primary key, `source:dish_id:external_id` |
| `dish_id` | text | no | References `dishes.dish_id` |
| `source` | text | no | `wikidata` (primary reference) or `worldcuisines` (secondary) |
| `external_id` | text | no | Wikidata QID or WorldCuisines row index |
| `external_name` | text | no | Name of the external item |
| `tier`, `tier_rank` | text, smallint | no | Match tier (1 `exact`, 2 `alias`, 3 `fuzzy_high`) |
| `score` | numeric | no | Match score 0–100 |
| `via` | text | no | What matched, e.g. `name=name`, `alias:gyoza`, `fuzzy` |
| `country_agree` | text | no | `same_country`, `global`, `unknown`, `different` |
| `is_best_for_dish`, `is_best_for_external` | boolean | no | Best match of the dish (per source) / of the external item |
| `matcher_version` | text | no | Matcher version that produced the pair |
| `external_url` | text | yes | Wikidata item URL; null for WorldCuisines |
| `enwiki_url` | text | yes | English Wikipedia article, when Wikidata has one |
| `wd_sitelinks` | integer | yes | Number of Wikipedia language editions (popular baseline tie-break, AC-11-24) |
| `licence` | text | no | `CC0 1.0` or `unstated` |

## Tests

Column tests (keys, relationships, accepted values, ranges) are in `_dish_marts.yml`, with dbt unit tests for
the course group, native-name candidates, dietary pass-through, ingredient rows, counted-only refs and alias
selection. Invariants over the whole catalog are singular tests in `pipeline/dbt/tests/marts/`: every catalog dish
once in `dim_dish`, 13 dietary rows per dish, dietary statuses equal to `int_dietary_derived`, every grammar item
in `dish_ingredients`, and aliases only from best counted matches. `pipeline/tests/test_dish_marts.py` builds the
marts on the fixture catalog and checks the row counts against raw.
