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
| `dish_search_names` | `dish_search_names` | one row per dish and normalised search name | 6,813 (with native labels) |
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
| `source` | text | no | `catalog`, or `relabel_pending` for a dish new after the relabel load (#258, AC-11-49): its composition is not reviewed yet, so the app drops it from the catalog snapshot and the search index and no user sees it. The app's own `llm_lookup` dishes never come from the pipeline |
| `catalog_source` | text | no | Catalog release the row came from (`flavor_hunter_catalog`; `flavor_hunter_relabel` for a dish new after the relabel load, #258), for attribution |
| `batch` | text | yes | Labelling batch |
| `canonical_name` | text | no | English display name |
| `variant_label` | text | yes | The specific version rated, e.g. `anko`. #258 (AC-11-44): a non-empty relabelled label replaces the catalog one; an empty one keeps it |
| `name_norm` | text | no | Normalised name for search (lower case, no accents or punctuation) |
| `region` | text | no | Cuisine region (internal grouping for priors; shown only when there is no country) |
| `subregion` | text | yes | Finer origin, e.g. `Sichuan` |
| `country_code` | text | yes | ISO 3166 alpha-2, references `places.iso2`; null when the dish has no single country |
| `meal_role` | text | no | `main`, `snack`, `dessert`, `side`, `small plate`, `seasonal` |
| `course_group` | text | no | `main` (every main, however sweet; #141), `sweet` (dessert, or `sweet` ≥ 0.6 in any other role), `savory_other` (the rest). Retrieval partition; replaces the untested v2.0.2 `course_group` migration |
| `is_gated` | boolean | no | Acquired-taste dish, shown only after the user signals openness |
| `is_eligible_after_consensus` | boolean | no | Catalog flag carried over |
| `rating_source` | text | no | How the labels were made (`llm_draft` today) |
| `label_version` | text | no | Label schema / calibration version of the row |
| `sweet` … `bitter` | float8 | no | The 17 flavour/texture dimensions, each in [0, 1]: `sweet`, `salty`, `sour_citrus`, `sour_ferment`, `umami`, `richness`, `chili_heat`, `warm_earthy_spice`, `herbaceous_green`, `allium_pungent`, `hardness`, `elasticity`, `fracturability`, `adhesiveness_viscosity`, `serving_temp`, `funky_ferment`, `bitter`. Which carry ranking weight is decided by the dimension gate (AC-11-23), not here |
| `hidden_ingredient_risks` | text | yes | Free-text note, e.g. "curry paste may contain shrimp" (also on every `dish_dietary` row). A dish new after the relabel load says its composition is not reviewed yet (#258) |
| `flavour_grammar` | jsonb | no | `{"base": [...], "body": [...], "accent": [...]}`; each item `{ingredient, prominence, drives, optional?}`. Same content as `dish_ingredients`. The catalog grammar only, unchanged by the relabel (#258); a dish new after the relabel load has no catalog grammar, so all three tiers are empty (it is `relabel_pending`, with no `dish_ingredients` rows and 13 `unknown` dietary rules). The relabel's grammar is in `flavour_grammar_relabel` |
| `numbing_level` | smallint | no | 0 none, 1 a little (or only optional), 2 strongly numbing |
| `numbing_is_optional` | boolean | no | Every numbing ingredient is optional ("Skip the {ingredient}.") |
| `numbing_ingredients` | text[] | no | Grammar ingredients that matched a numbing term; empty if none |
| `numbing_level_source`, `numbing_level_version` | text | no | `ingredient_lexicon`, and rule + lexicon version |
| `make_time_min` | smallint | yes | Minutes to make at home, from the relabel row (#281, AC-11-42, AC-12-17; newest rubric version); null without one |
| `home_make_difficulty` | smallint | yes | 0 easy … 3 a project, from the relabel row (#281); null without one |
| `eat_out_us` | smallint | yes | 1 hard to find in the US … 5 everywhere, from the relabel row (#281); null without one |
| `*_source`, `*_version` | text | source no, version yes | Provenance of each practicality field: `relabel` and the row's `rubric_version` (`v2.3` or `v2.4`) when the relabel delivers the dish; `unlabelled` and null otherwise (never a guess, AC-11-16) |
| `native_name_candidates` | jsonb | no | Array of `{"lang", "name", "qid"}` from the dish's best counted Wikidata match (CC0), sorted by `lang`, `name`; `[]` when none. Candidates only: feature 08 picks what to show |
| `origin_kind` | text | yes | #210: `traditional`, `fusion`, `diaspora`, `modern` or `shared`; null = not yet labelled. From `int_dish_origins`: the reviewed seed (`data/seed/catalog/dish_origins.csv`) wins over the spot-checked LLM draft |
| `inspired_by` | text[] | no | Place codes (`places.iso2`) the dish draws on; for `shared`, the places it is eaten across (≥ 2, including its own place when it has one). `{}` for `traditional` and when unlabelled. Never the dish's own place for the other kinds. Gives no Passport stamp (AC-06-17) |
| `origin_story` | text | yes | 1–3 factual sentences for the detail sheet's Origin block (AC-03-25); null when none |
| `origin_blurb` | text | yes | One-line card description of a non-traditional dish; when set it takes precedence over every other description (AC-02-34). Always null for `traditional` |
| `is_common_version` | boolean | no | #258 (AC-11-44): the version a concept is shown as by default, as the relabel delivered it; true for an unsplit dish. At most one per `concept_id`. Version rows and dishes new after the relabel load are their own rows (`<concept>/<variant>` ids) |
| `rubric_version` | text | yes | #258 (AC-11-45, AC-11-50): `v2.3` or `v2.4`, the rubric of the relabelled values on the row (the newer wins); null for a dish the relabel did not cover |
| `sweet_v1` … `bitter_v1` | float8 | yes | #258 (AC-11-45): the pre-relabel value of each of the 17 dimensions, the rollback (the dimension columns above hold the relabelled values). Null only for a dish new after the relabel load (all 17 or none) |
| `pattern`, `carrier`, `crisp_element`, `main_ingredient`, `main_seasoned`, `eat_format`, `funk_type` | text | yes | #258 (AC-11-42): the relabel's layer-3 enums, as delivered (values in `docs/features/11-data-model.md`); null for a catalog dish the relabel did not deliver |
| `sauce_amount`, `sauce_thickness`, `crisp_strength` | float8 | yes | #258 (AC-11-42): layer-3 scales, 0..1; null when not delivered |
| `numbing` | smallint | yes | #258 (AC-11-42): the relabel's numbing, 0, 1 or 2; null when not delivered. `numbing_level` above is unchanged and is what the personal limits read |
| `eaten_with` | jsonb | yes | #258 (AC-11-42): JSON array of what the dish is eaten with; null when not delivered |
| `flavour_sources` | jsonb | yes | #258 (AC-11-42): one object with the 16 flavour-source families, each 0..1; null when not delivered |
| `flavour_grammar_relabel` | jsonb | yes | #258 (AC-11-43): the relabel's flavour grammar, after the ingredient removals of AC-11-112 (#428, seed `relabel_ingredient_removals`; `raw.relabel_dishes` keeps the delivered text), display only; never read by the catalog `dish_ingredients`, the dietary models or the limits; for a `relabel_pending` dish it is the input of the draft composition (AC-11-55); null when not delivered |
| `version_note` | text | yes | #258 (AC-11-44): the relabel's note on this version; null when not delivered or empty (never `''`) |
| `pop_global` | float8 | no | #259 (AC-11-42): popularity 0..1 from the pop-v1 load (`stg_popularity__dishes`). No data → 0.05 with `pop_source` `none` (every dish before the first load). A version row the file does not list inherits its concept's row (the concept's common version first) |
| `pop_source` | text | no | #259: `wikimedia`, `wikimedia_parent_x0.8` or `none` |
| `pop_home_cn` | float8 | yes | #259 (AC-11-42): popularity among people from China, 0..1; only for a dish whose own `region` is `China` (Hong Kong and Taiwan subregions count), null elsewhere and never filled with 0 |
| `pop_home_cn_source` | text | yes | #259: where `pop_home_cn` comes from; null exactly when `pop_home_cn` is null |
| `china_tier` | text | yes | #259 (AC-11-42, AC-12-09): the China home_tier, `everyday`, `well_known`, `regional` or `rare`; same region rule as `pop_home_cn` |
| `pop_version`, `pop_computed_at` | text, date | yes | #259: provenance of the popularity row the values come from (`version`, `computed_at`); null without a row |
| `meal_eligible` | boolean | yes | #281 (AC-11-52, AC-02-05): whether the dish is a meal on its own, from the relabel row (newest rubric version, AC-11-50); null for a dish the relabel does not deliver (never guessed). A split input for Today, not a dietary field |
| `needs_advance_prep` | boolean | yes | #281 (AC-11-52): needs prep ahead of the cooking day, as delivered by the relabel row; null without one |
| `special_equipment` | jsonb | yes | #281 (AC-11-52): JSON array of equipment needed at home, as delivered by the relabel row (a one-item `["none"]` stays as is); null without one |
| `family` | text | yes | #284 (AC-12-23): `eat_format` + "·" (U+00B7) + `main_ingredient`, or `eat_format` alone when `main_ingredient` is `varies` (`mixed` keeps the suffix); null when `eat_format` is null (no relabel row). Ranking input only, not a dietary field |
| `shown_common_version` | boolean | no | #284 (AC-11-53): derived on every build; true on the concept's delivered `is_common_version` row when it is a catalog row, else on the concept's catalog `<concept>/ref` row; false elsewhere and for a concept with no catalog row. The version Today and Swipe show without a `version_choice` (AC-12-24) and the `version_id` fill (AC-11-48); `is_common_version` stays as delivered |
| `country_source` | text | yes | #264 (AC-11-56): how `country_code` was set: the catalog staging rule, `dish_origins`, `concept`, `region`, or the side file's `concept`, `version`, `curated`, `subregion`, `shared` (`shared`: no single country, code null); null when the dish has neither a code nor a side-file row |
| `region_tile_hue` | smallint | no | #235 (AC-11-41): tile hue (degrees 0-359) of the dish's cuisine `region`, from the seed `region_hues` (`data/seed/places/region_hues.csv`); every region has a seed row (error test). Display only: the app tints the dish tile with it |
| `native_name_none` | boolean | no | #365 (AC-11-63): true when `data/seed/native_name_corrections.json` has a `null` entry for the dish (it has no native name); its labels and drafts are published as aliases and no surface shows a native name (AC-08-27). Null rate 0 and "no native row on such a dish" are error tests |

## `dish_dietary`

Exactly 13 rows per dish. `unknown` is never treated as compatible: the app hides those dishes from users with
that rule. The status is the one `int_dietary_derived` decided, unchanged (a dbt test checks every row).

| Column | Type | Null | Meaning |
|---|---|---|---|
| `dish_id` | text | no | References `dishes.dish_id` |
| `rule` | text | no | `vegetarian`, `vegan`, `halal`, `pork_free`, `dairy_free`, `egg_free`, `fish_free`, `shellfish_free`, `tree_nut_free`, `peanut_free`, `gluten_free`, `soy_free`, `sesame_free`. `fish_free` is the legacy status covering fish and shellfish (Q11) |
| `status` | `public.dietary_status` | no | `compatible`, `omit_on_request`, `unknown`, `variant_only`, `not_compatible` |
| `status_source` | text | no | `label` (catalog value), `ingredients` (a required grammar ingredient matches the rule's lexicon: `not_compatible`), `implied` (follows from a definition, Q26: `compatible`), `llm_draft` (a shellfish / egg / soy LLM label that passed its spot-check gate, #96) |
| `derived_from` | text | no | `label`: the catalog column; `ingredients`: the matching ingredients; `implied`: the rule(s) it follows from; `llm_draft`: the label version |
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

## `dish_search_names`

Every name a dish is found by in search (#175, AC-11-07, AC-01-10): its English name, its native names in their
own script, its aliases, and generated spellings of the native names. Wikidata and WorldCuisines names come only
through the dish's **best counted** match per source. When several names share a key, the stronger kind wins:
hand correction (`native`, source `catalog`, #365) > `english` (catalog) > `native` (Wikidata label > Wikidata alt
label > approved LLM draft) > `alias` (Wikidata label and English aliases > WorldCuisines name and aliases) >
`variant` > failing native names (`alias`, see below).

- **Native names**: Wikidata labels and alt labels in the language family of an official language of the dish's
  country (CC0), kept only when the script matches the language tag and the name differs from the English one
  (AC-08-22, `flavor_pipeline/scripts.py`; checked again by `tests/marts/assert_search_names_script_matches_lang.sql`).
  #365 (AC-11-62): a label, alt label or draft counts as `native` only when its primary language subtag is an
  allowed language of the dish (seed `country_languages` for its `country_code`, plus every `region_countries`
  country of its region, plus `zh` for a Chinese-diaspora dish; `intermediate.int_dish_native_names`); a failing
  name stays searchable as kind `alias` (source unchanged, after every other name on a shared key) and generates no
  variants. Hand corrections (`data/seed/native_name_corrections.json`, AC-11-63) are kind `native`, source
  `catalog`, ahead of every other name; a `null` entry turns every native name of the dish into an alias and sets
  `dishes.native_name_none`. A correction marked `pinned` is native even when its language fails the rule (that name
  only; an error test checks every such row comes from a pinned entry).
  Dishes with none get a one-time LLM draft (`python -m flavor_pipeline.native_draft draft`), loaded only after a
  person marks every row of a 100-row spot-check sample (stratified by region, seeded) and none is wrong.
- **Variants** (`flavor_pipeline/variants.py`, source `generated`): simplified <-> traditional Chinese (OpenCC),
  Mandarin pinyin without tones (pypinyin), Japanese kana in Hepburn, Korean Hangul in Revised Romanization.
  Names with kanji are not romanised (that needs a reading dictionary).

| Column | Type | Null | Meaning |
|---|---|---|---|
| `dish_id` | text | no | References `dishes.dish_id` |
| `name` | text | no | The name as written, any script |
| `name_norm` | text | no | `flavor_pipeline.normalize.norm(name)`, the same rule as the app's search `norm()` |
| `lang` | text | yes | BCP 47 tag (`en`, `zh-Hant`, `ja`, `zh-Latn-pinyin`, `ko-Latn` ...); null when unknown |
| `kind` | text | no | `english`, `native`, `alias`, `variant` |
| `source` | text | no | `catalog`, `wikidata`, `worldcuisines`, `generated` (exactly the variants), `llm_draft` |
| `native_rank` | smallint | yes | #365 (AC-11-63, AC-08-27): 1, 2, ... on the kind `native` rows of a dish in display order (the correction; then names in the main language of the dish's country; then the other allowed languages; within each group labels, alt labels, drafts; then language tag and name by code point); null on every other kind. The app shows the lowest rank. Set exactly on native rows, unique per dish, 1..n (error tests) |

Primary key: (`dish_id`, `name_norm`).

Coverage, share of catalog dishes with at least one native name, by cuisine region (`flavor-pipeline all` on a
throwaway database, Wikidata native labels and alt labels fetched 2026-12-18, no LLM drafts yet):

| Cuisine region | Dishes | With a native name | Share |
|---|---:|---:|---:|
| **All** | **2,237** | **645** | **28.8 %** |
| China | 168 | 64 | 38.1 % |
| India | 156 | 40 | 25.6 % |
| Italy | 121 | 27 | 22.3 % |
| United States | 117 | 38 | 32.5 % |
| Japan | 97 | 72 | 74.2 % |
| Mexico | 93 | 18 | 19.4 % |
| Korea | 83 | 25 | 30.1 % |
| France | 81 | 21 | 25.9 % |
| Central/Eastern Europe & Balkans | 80 | 36 | 45.0 % |
| Iberia | 74 | 17 | 23.0 % |
| Malaysia, Singapore, Indonesia | 73 | 24 | 32.9 % |
| Brazil & Southern Cone | 67 | 17 | 25.4 % |
| North Africa | 65 | 22 | 33.8 % |
| Other South Asia | 64 | 10 | 15.6 % |
| Thailand | 60 | 26 | 43.3 % |
| Turkey | 60 | 17 | 28.3 % |
| West Africa | 59 | 6 | 10.2 % |
| Vietnam | 55 | 7 | 12.7 % |
| Andean | 54 | 7 | 13.0 % |
| German-speaking | 54 | 21 | 38.9 % |
| Levant | 52 | 13 | 25.0 % |
| UK & Ireland | 51 | 8 | 15.7 % |
| Caribbean | 47 | 5 | 10.6 % |
| East Africa | 41 | 6 | 14.6 % |
| Greece & Cyprus | 41 | 22 | 53.7 % |
| Philippines | 41 | 0 | 0.0 % |
| Iran | 40 | 15 | 37.5 % |
| Central Asia & Caucasus | 39 | 20 | 51.3 % |
| Nordic | 34 | 9 | 26.5 % |
| Southern & Central Africa | 33 | 10 | 30.3 % |
| Gulf, Iraq, Yemen | 31 | 6 | 19.4 % |
| Myanmar, Cambodia, Laos | 30 | 10 | 33.3 % |
| Oceania & Pacific | 28 | 0 | 0.0 % |
| Central America | 27 | 1 | 3.7 % |
| Canada | 14 | 4 | 28.6 % |
| (no place) | 7 | 1 | 14.3 % |

Rows by kind on that run: 2,237 `english`, 1,720 `native` (Wikidata), 2,367 `alias` (1,308 Wikidata, 1,059
WorldCuisines), 489 `variant`; 6,813 in all. Dishes with no Wikidata match have no native name until the LLM draft
passes its spot check.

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
