# 11 · Data and model (internal)

| | |
|---|---|
| Status | Build in v1 |
| Source | PRD §4, §8, §10; decisions.md (catalog = master, WC/Wikidata = reference, raw data not committed, ISO codes, 13 rules, dimension gate); [`pipeline/README.md`](../../pipeline/README.md); research [17-dim audit](../research/2026-12-17-17-dim-audit.md) §6–7, [WorldCuisines overlap](../research/2026-12-17-worldcuisines-overlap.md), [Wikidata overlap](../research/2026-12-17-wikidata-overlap.md); model research E5–E14, H0–H15; old v2 schema and annotation rubric; master plan S5, S6 |
| Depends on | Nothing upstream. Feeds 01–08 and 10 (catalog, places, priors, engine) |

## Summary

Two capabilities make the product work: a **curated dish catalog** (our own 2,237 dishes, 1,680 mains, all labels
currently LLM drafts) and a **taste model** per user. This feature covers how the catalog is rebuilt with one command
(raw → staging → marts, tested before anything loads into the app), how dietary data is made complete and safe, how the
17 flavour dimensions are validated before they carry ranking weight, and how the model is compared with a region-only
model and a popular-dish baseline on real people's held-out ratings, with the decision rule written in advance.

## User stories

1. As the data owner, I want the whole catalog rebuilt from raw sources with one command, so that every number in the app can be reproduced and reviewed.
2. As the product owner, I want bad data (missing dietary status, impossible values, contradictions) stopped before it reaches users, so that the safety rule holds.
3. As the data scientist, I want each flavour dimension to earn its place with pre-registered reliability thresholds, so that the model does not rank on noise.
4. As the data scientist, I want the model compared with simple baselines on held-out real ratings with confidence intervals, so that "the model helps" is a tested claim, not a hope.
5. As a friend helping out, I want a short rating page (about 10 minutes), so that I can contribute ratings without installing anything.

## Acceptance criteria

**Pipeline: sources and layers**

- AC-11-01: Given `uv run --project pipeline flavor-pipeline run` on a clean machine with the catalog path configured, then it fetches missing external data (WorldCuisines text columns, Wikidata dishes), builds every layer, runs all tests and writes the data-quality report, with no manual step.
- AC-11-02: Given a run, then raw files are never committed; each source folder has `manifest.json` (URL, licence, row counts, sha256, fetch time) and the run report records the catalog path and sha256.
- AC-11-03: Given the same inputs, then two runs produce byte-identical staging and mart outputs (sorted rows, fixed seeds).
- AC-11-04: Given layers, then **raw** = files as fetched plus the catalog snapshot; **staging** = typed, cleaned, one row per entity (`stg_catalog_dishes`, `stg_wc_dishes`, `stg_wd_items`, aliases, `stg_places`); **intermediate** = matches and checks (`int_dish_external_matches` with tier, `int_country_conflicts`, `int_course_conflicts`, `int_near_duplicates`); **marts** = what the app loads (`dim_dish`, `dish_dietary`, `dish_ingredients`, `dish_aliases`, `dish_external_refs`, `dim_place`, `region_priors`, `dq_summary`).
- AC-11-05: Given phase 2, then staging and marts are dbt models on Postgres (local Postgres first, then Supabase), orchestrated by Dagster (default; open decision) and run by GitHub Actions weekly and on pipeline PRs.
- AC-11-06: Given external matches, then only tiers `exact`, `alias` and `fuzzy_high` count as matches; `fuzzy_review` and `related_contains` never do. External values never overwrite catalog values; disagreements go to a review queue.
- AC-11-07: Given Wikidata matches, then labels in the languages of the dish's country of origin (CC0) are loaded as `native_name` + language tag candidates for 08 and for search; dishes still without a native name get a one-time LLM draft with a spot-check gate in the pipeline; search names include generated script variants (simplified/traditional Chinese, romanisation), each with its `source`; WorldCuisines description text is never stored or shown.

**Quality gates and dbt tests**

- AC-11-08: Given **error**-severity tests, then any failure stops the load into the app database and the run exits non-zero: `dish_id` unique and not null; `meal_role` in the 6 accepted values; every flavour dimension in [0, 1] and not null; each of the 13 dietary statuses not null and in the 5-value enum; `country_code` either null or present in `dim_place`; flavour grammar valid JSON with ≥ 1 body item; the dietary logic tests below.
- AC-11-09: Given dietary logic tests (error), then the v2 schema's constraints hold (order `not_compatible` < `variant_only` < `unknown` < `omit_on_request` < `compatible`): when vegetarian, vegan or halal is `omit_on_request` or `compatible`, it is no stronger than each prerequisite (vegetarian: fish, pork; vegan: vegetarian, dairy, fish, pork; halal: pork), extended to shellfish and egg once those rules are labelled; peanut, tree nut and sesame are never `variant_only`; any `unknown` or `omit_on_request` allergen status has `hidden_ingredient_risks` text; no status is `compatible` when a non-optional ingredient in the grammar matches that rule's lexicon. **[safety]**
- AC-11-10: Given **warn**-severity tests, then failures are listed in `dq_summary` and the report but do not block: chili ingredient present with chili heat 0; Sichuan pepper driving chili heat; grammar driver with prominence ≥ 0.3 but value 0 (sour_ferment, fracturability, sour_citrus); value off the 0.05 grid; country or course conflict with a counted external match; near-duplicate pairs; dishes without a country; row counts changing more than 10 % from the previous run.
- AC-11-11: Given a pipeline PR, then CI runs pytest, ruff and `dbt build` (models + tests) on a small fixture catalog and must pass.

**Dietary data completeness**

- AC-11-12: Given every run, then `dq_summary` reports per rule and per meal role the count and share of each status, highlighting the share `unknown` for mains. **[safety]**
- AC-11-13: Given shellfish, egg and soy before labelling, then the pipeline sets `not_compatible` where a non-optional grammar ingredient matches the rule's lexicon, and `unknown` everywhere else; ingredient evidence never sets `compatible` (Q10). **[safety]**
- AC-11-14: Given implied statuses that follow from definitions (Q26), then the pipeline sets: vegan `compatible` ⇒ dairy, egg, shellfish `compatible`; vegetarian `compatible` ⇒ shellfish `compatible`; legacy fish `compatible` (which meant no fish and no shellfish) ⇒ shellfish `compatible`; each with source `implied` and the rule it came from, listed in the report. An implied value never overrides a `not_compatible`. **[safety]**
- AC-11-15: Given LLM labelling of a rule (first: shellfish, egg, soy; then a relabel of fish without shellfish), then it uses the grammar and hidden risks as input, stores `rating_source = llm_draft` and a label version, and a human spot-check of 100 stratified mains per rule finds **zero** false `compatible`; otherwise that rule's `compatible` labels are not loaded (they stay `unknown`). The report states that 0 of 100 bounds the error rate below about 3 % (95 % upper bound), not at zero. **[safety]**
- AC-11-16: Given derived attributes, then the pipeline adds `numbing_level` (0/1/2 from Sichuan pepper, timur, sansho and similar, by prominence and optional flag) and, once labelled, practicality fields `make_time_min`, `home_make_difficulty` (0–3) and `eat_out_us` (1–5), each with its source and version; today these practicality fields are empty for every dish.
- AC-11-17: Given the ingredient lexicon (rule → terms, including hidden forms such as fish sauce, shrimp paste, lard, ghee, whey, tahini, miso, seitan, peanut oil, and skip-term synonyms), then it is a versioned file in the repo with unit tests, shared by the pipeline, the recipe checker (08) and the eligibility tests (07).

**Places and priors**

- AC-11-18: Given `dim_place`, then each ISO alpha-2 code used anywhere has one display name (ISO short name with the overrides confirmed in 06) and flag; contested or ambiguous source labels stay unmapped and are listed in the report.
- AC-11-19 (revised 2026-12-23): Given `region_priors`, then for each cuisine region and dimension the mart holds the mean and SD over that region's **mains** (and separately over snacks/small plates), with the dish count; regions with fewer than 10 dishes borrow from their parent region. These priors are a **reference baseline only** (12, `region_baseline`): they are never averaged into a user's profile or score.
- AC-11-35: Given `dim_dish` (app table `dishes`), then every dish carries `origin_kind` (null = not yet labelled; `traditional`, `fusion`, `diaspora`, `modern` or `shared`), `inspired_by` (text[] of place codes from the places table; `{}` when none), `origin_story` (1–3 factual sentences, or null) and `origin_blurb` (one-line card description, or null), and error-severity tests stop the build when: the kind is not one of the five; an inspired-by code is not a place; a `shared` dish lists fewer than 2 places or leaves out its own place; a `traditional` dish lists any place or has a blurb; another kind lists its own place; an unlabelled dish has places or text. The app table repeats the row checks.
- AC-11-36: Given a reviewed seed row (`data/seed/catalog/dish_origins.csv`, source `curated`) for a dish, then its place of creation replaces the catalog place (`country_source = dish_origins`; the dish id never changes) and its kind and inspired-by places win over any draft; a draft's story and blurb are used only when the draft's kind equals the final kind. Places come only from data; no code names a place.
- AC-11-37: Given the origin drafting tool (`python -m flavor_pipeline.origin_draft draft`, run once by the owner), then the prompt carries dish facts and place names only (no user data), demands a factual food-writer tone, `shared` instead of any contested origin, no political or national-identity statement and only place codes from the places table; every answer is checked (kind rules, known codes, 1–3 sentences, one-line blurb, banned and contested terms) and kept with `source = llm_draft`, the pinned model and a prompt version.
- AC-11-38: Given origin drafts, then none reach the marts until a seeded 100-row spot-check sheet (every kind at least 10 times when it has that many) is complete with zero `wrong`; any `wrong`, an unmarked row or a sheet edited after the draft loads nothing, and the report states the 95 % upper bound of the error rate (0 of 100 → about 3 %).

**Dish visuals (added 2026-12-21, owner decision)**

- ~~AC-11-39~~ Retired 2026-12-24 (owner): the separate `dish_form` field and its LLM draft are replaced by `eat_format` from the one relabel run (frozen field list, AC-11-42); dish-form icons key on `eat_format`.
- AC-11-40 (added 2026-12-21, owner decision): Given the dish image asset table `dish_images` (`dish_id`, image path, `model`, `prompt_version`, `status` draft / approved / rejected, `approved_by`, `approved_at`, `created_at`, review note; at most one approved image per dish; catalog-table rules), then the app shows only `approved` images and falls back to the dish-form icon for every other dish; an image is approved only after the review checklist of DESIGN 4.6 (ingredients match `flavour_grammar`, no conflict with dietary statuses, no cultural stereotype, no text, flags or national symbols, checked against a real photo); `approved_by` is a role name, never an email.
- AC-11-41 (added 2026-12-21, owner decision): Given the places and regions data, then each cuisine region has one tile hue (0–359) kept as seed data and published with the catalog; the app tints a dish tile with its region's hue, and no code chooses a hue for a particular region.

**17-dimension validation (before any dimension carries ranking weight)**

- AC-11-20: Given the LLM self-consistency study (sample `planned_llm_consistency_sample_100.csv`, 3 independent runs with the production prompt and pinned model, plus 1 paraphrased-prompt run reported separately), then per dimension interval Krippendorff's α with a 95 % bootstrap CI (2,000 resamples of dishes) is reported, and the pre-registered rule applies: **pass** α ≥ 0.80 and CI lower bound ≥ 0.667; **coarse only** 0.667 ≤ α < 0.80 (use in 3–4 bins); **fail** α < 0.667 (no ranking weight unless rescued by human data).
- AC-11-21: Given the human annotation study v2 (sample `analysis/annotation_v2/outputs/annotation_sample_20.csv`: 20 dishes, 3–5 raters per dish who have eaten it, band + order per dimension with definitions and frozen anchors, 0–10 scores derived from band and position, serving temperature as 5 categories; protocol `docs/research/2026-12-20-annotation-v2-protocol.md`), then per dimension the report gives human–human α (95 % CI), Spearman ρ between the LLM 3-run mean and the human mean (bootstrap CI), and the change in α when the LLM is added as a rater; as a method check it also reports, for the owner, Spearman ρ (bootstrap CI) between the band + order scores and the owner's earlier 0–10 scores on the same dishes.
- AC-11-22: Given the human results, then the pre-registered consequences apply: human α < 0.667 → drop or coarsen; human α ≥ 0.667 but ρ CI lower bound < 0.5 → keep the concept, relabel; human ρ ≥ 0.8 within umami/funky/salty or chili/allium → merge; hardness numeric only if human α ≥ 0.8 and within-class SD ≥ 0.1; bitter restored only if human α ≥ 0.8 and ≥ 3 of 20 dishes rated ≥ 5/10.
- AC-11-23 (revised 2026-12-23): Given the engine configuration, then a single list records each dimension's layer-1 role (12): a dimension with a recorded pass (or coarse) result may set ceilings and count in layer-1 closeness; salty sets a wide-margin ceiling only (AC-12-14); bitter sets a ceiling only (AC-12-15); serving temperature has no role until an owner decision. The list's version is stored with every pick (`engine_version`).

**Catalog fields for the taste model (frozen 2026-12-23)**

The field list below is **frozen as of this commit** (rubric v2.3 + v2.4 (2026-12-24)). Any later change to it needs a `docs/decisions.md`
entry first. Coverage is the share of the 120-dish relabel pilot, times 2,237 for a catalog estimate. Every new split
or field must be a scale with two extreme anchor dishes and a stated coverage (owner rule, 2026-12-23).

| Field | Type / scale | Low anchor | High anchor | Coverage | Source rule |
|---|---|---|---|---|---|
| 17 taste dims (sweet … bitter) | 0–1, step 0.05, per-field confidence | per rubric (e.g. sweet: congee 0) | (e.g. sweet: gulab jamun 1.0) | all | LLM with anchors; a taste dim is 0 unless the flavour grammar drives it. **salty: confidence fixed at `l`** |
| flavour_grammar | JSON base / body / accent items {ingredient, prominence, drives} | — | — | all | LLM; `drives` must be complete |
| flavour_sources (16 families) | 0–1 each | absent 0 | numbing: mala xiang guo 0.8 | all | LLM from the grammar |
| pattern | enum, 14 values (incl. `funky_savoury`, `sour_savoury`) | clean_savoury: steamed fish | mala: water-boiled fish | all | LLM; consistency checks (funky_savoury needs funky_ferment ≥ 0.5; sweet_salty needs sweet ≥ 0.25; the sour_spicy heat test counts pepper-driven heat, white or black pepper as the stated heat source, and pepper heat counts in no other pattern test) |
| sauce_amount | 0–1 | dry-fried green beans 0.05 | tom yum 1.0 | all | LLM |
| sauce_thickness | 0–1 | clear broth 0.05 | cheese fondue 1.0 | all | LLM |
| carrier | enum, 10 values (incl. `rice_cooked_dry`, `porridge`) | dry_stirfry: beef chow fun | broth: tom yum | all | LLM; checked against the sauce scales (porridge needs sauce_thickness ≥ 0.5; rubric v2.4 C1–C3, added 2026-12-24, owner decision: broth needs sauce_amount ≥ 0.85; thick_sauce needs sauce_thickness ≥ 0.5; a dry carrier (dry_stirfry, rice_cooked_dry, dry_grill_roast, fried_dry) needs sauce_amount ≤ 0.35) |
| crisp_element | enum, 7 values | none: stew | fried_coating: guo bao rou | ≈ 28 % have one | LLM |
| crisp_strength | 0–1 | stew 0 | tempura / cochinillo 0.9 | same ≈ 28 % | LLM; tied to the element (rubric v2.4 C4, added 2026-12-24, owner decision: crisp_element `none` exactly when crisp_strength is 0) |
| main_ingredient | enum, 17 values (incl. `cheese_dairy`, `game`, `insect`, `varies`) | — | — | all | LLM; diner-assembled dishes (hot pot, mala xiang guo) = `varies` |
| main_seasoned | `carried` / `plain` | white-cut chicken: plain | red-braised pork: carried | all (plain ≈ 5 %) | LLM |
| eat_format | enum, 14 values (incl. `rice_roll`) | — | — | all | LLM |
| numbing | 0 / 1 / 2 | none 0 | mala xiang guo 2 | ≈ 4 % non-zero | LLM; tied to the numbing source (rubric v2.4 C6, added 2026-12-24, owner decision: numbing > 0 needs the `numbing` flavour source > 0, and a `numbing` flavour source ≥ 0.3 needs numbing > 0) |
| funk_type | enum, 6 values | none | pungent_stinky: luosifen | ≈ 21 % non-none | LLM |
| eaten_with | list (not scored) | — | — | all | LLM (side pickles, lime and similar go here, not into the dish's taste) |
| version fields | `variant_label`, `version_note`, `is_common_version`; dish id `<concept>/<variant>` | — | — | all; 96 split concepts in the first batch | LLM plus the reviewed split list |
| meal_eligible | bool | dip: false | jianbing: true | all | LLM plus the owner rule (30 snacks made meal-eligible) |
| make_time_min | int minutes, multiple of 5, 2 servings incl. prep | fried rice 15 | braises 150 | all | LLM, median of 3 runs |
| home_make_difficulty | 0–3 | grilled cheese 0 | xiaolongbao 3 | all | LLM |
| needs_advance_prep, special_equipment | bool, enum list | — | — | all | LLM |
| eat_out_us | 1–5 | home-only 1 | pizza 5 | all | LLM; low priority |
| home_tier | `everyday` / `well_known` / `regional` / `rare` | dongpo pork: regional | mapo tofu: everyday | China mains first | Owner-reviewed list; for China, tier only (no Wikipedia) |
| pop_global | 0–1 composite | no data → 0.05 (`pop_source` = `none`) (rewritten 2026-12-24, owner decision) | top ~150 | all | Multi-language pageviews, breadth and sitelinks (separate step); no data = obscure; a value outside [0, 1] is refused, never truncated |
| pop_source (added 2026-12-24, owner decision) | text enum `wikimedia` / `wikimedia_parent_x0.8` / `none` | — | — | all | popularity step; `none` means no data, and then pop_global is 0.05 |
| pop_home_CN (added 2026-12-24, owner decision) | 0–1 | — | — | dishes of China; null for dishes outside China, never filled with 0 | popularity step; a value outside [0, 1] is refused, never truncated |
| pop_home_CN_source (added 2026-12-24, owner decision) | text | — | — | same as pop_home_CN; null exactly when pop_home_CN is null | popularity step |
| provenance | `rubric_version`, `instruction_sha256`, `model_id`, `run_id`, `labelled_at`, per-field `conf` (h / m / l), `human_edited` | — | — | all | merge step |

Patterns: `sour_savoury` (v2.4) is sour-led with little heat (e.g. sinigang, sarma). Bitter-led dishes have no pattern of their own; they are found by bitter ≥ `BITTER_LED_MIN` (12, constants table).

- AC-11-42 (rewritten 2026-12-24, owner decision): Given the catalog after the relabel, then every dish row has every field in the table above with its type and range enforced by error-severity tests, and the field list matches this table; a change to the list without a decisions.md entry fails review. Given the #258 migration and load, then `public.dishes` has the layer-3 fields as columns, named as in the table above and in `stg_relabel__dishes`: `pattern`, `carrier`, `sauce_amount`, `sauce_thickness`, `crisp_element`, `crisp_strength`, `main_ingredient`, `main_seasoned`, `eat_format`, `numbing`, `funk_type`, `eaten_with` (array), and `flavour_sources` (one object keyed by the 16 family names of `stg_relabel__flavour_sources`, each 0–1), with the same enums and ranges as the raw relabel tables; a value outside them is refused by the table checks. The app reads these fields from `public.dishes` and the engine (#243–#245) uses them. A catalog dish the relabel does not deliver has them null. The existing `numbing_level` column (from the grammar, read by the personal limits, 07) is unchanged; the layer-3 `numbing` does not replace it.
- AC-11-43: Given the relabel, then dietary statuses, allergens, composition and `hidden_ingredient_risks` are **unchanged and out of scope**: current values are never overwritten; any draft goes to a separate `*_draft` column for the safety flow (07, AC-11-15). The relabel's `flavour_grammar` is stored for reference and display only: it never feeds `dish_ingredients`, composition or any dietary model, and a test checks that composition and dietary rows are byte-identical before and after the load (rewritten 2026-12-24, owner decision). **[safety]**
- AC-11-44: Given dishes with more than one mainstream version, then each version is its own row `<concept>/<variant>`, fully labelled, with one `is_common_version`; every user event references a version id (12, AC-12-02). The first batch is the 96 reviewed concepts; the 99 approved missing dishes are added in the same run. Version rows and new dishes are their own rows in `public.dishes` with `<concept>/<variant>` ids (the id scheme the catalog already uses, e.g. `/ref`), with `is_common_version` as delivered; there is no separate versions table (rewritten 2026-12-24, owner decision).
- AC-11-45: Given the new 17-dim values load, then the pre-relabel value of each of the 17 dimensions is kept on the same dish row in its own `<dim>_v1` column (17 columns), and each row has one `rubric_version` column (`v2.3` or `v2.4`), not one per dimension; from this load on the app reads the relabelled values, and the `<dim>_v1` columns are the rollback: a later per-dimension decision can point one dimension back at its `<dim>_v1` column without another load. This is a requirement, and the #258 migration adds these columns (rewritten 2026-12-24, owner decision). Given a dish that is new in the catalog after the relabel load, then it has no pre-relabel value and all 17 of its `<dim>_v1` columns are empty (null); a row has either all 17 filled or all 17 empty (rewritten 2026-12-24, owner decision, #258 round 2).
- AC-11-46: Given the one full relabel run, then: the rubric never changes mid-run; batches are mixed-region, carry anchors, and stop on anchor drift > 0.05; the run is resumable by dish id plus rubric version; a 60-dish subset is labelled twice to measure agreement; output is staged CSVs keyed by dish id with a column diff against `data/seed/catalog/dishes.csv`, and rubric, anchors, instructions and rules files are kept with them; nothing is written to the repo or a database by the run; no `.env` file is read; the human-approved benchmark diffs and the alarm checks pass before anything is loaded.
- AC-11-47: Given the run report, then it states these known limitations: the labeller (Claude subagents with rubric v2.x) is not the DeepSeek prompt that the self-consistency study (AC-11-20) tested; the salty gates failed and stay on record (pilot D1 57 %, D2 0.60; v2.2 replacements D1′ 53 %, D2′a 0.47, D2′b CV 0.15), so salty is stored with confidence `l` and used only as a wide-margin ceiling (12, AC-12-14); and one tester's (the owner's) blind spot check did not show the new 17-dim orderings beating the old ones (n = 7–10 per list, within noise), sweet being the weakest (Spearman +0.52 vs old +0.62).
- AC-11-49 (added 2026-12-24, owner decision; rewritten 2026-12-24, owner decision): Given a dish that is new in the catalog after the relabel load (a version row or an added dish), then:
  - no dietary data is derived from the relabel: the dish has a row for each of the 13 rules and none is `compatible`, `omit_on_request` or `variant_only`;
  - it is published with `source = relabel_pending` (catalog dishes keep `source = catalog`). The shared eligibility function recommends only `source = catalog` (07), so the dish is hidden from every user, with or without dietary rules, on Swipe and Today; search is not filtered by eligibility (an input surface, AC-01-16), so the search index loads only `source = catalog` dishes and the dish is not found by search either. A test checks that a user with no rules never sees a `relabel_pending` dish on Swipe, Today or search. The 13 dietary rows alone are not enough: a status that is not acceptable for a rule hides the dish only from users who set that rule. The eligibility core does not change;
  - its relabel grammar is stored in `flavour_grammar` for display on these dishes only; it never feeds composition or a dietary model (AC-11-43), and while the dish is `relabel_pending` no personal-limit check (07) sees it, because eligibility excludes the dish before any limit runs;
  - its `hidden_ingredient_risks` is the fixed note "Composition not reviewed yet: ask about every allergen.", not derived from the relabel;
  - it stays `relabel_pending` until the follow-up issue #264 has reviewed its composition and dietary rows and passed its spot check; only then does #264 set `source = catalog`.
  The #258 PR description states how many dishes are `relabel_pending`. **[safety]**
- AC-11-50 (added 2026-12-24, owner decision): Given relabel raw rows for one dish id from two rubric versions, then the catalog uses the newer one (`v2.4` over `v2.3`); given the delivered file, then the loader asserts it has exactly one row per dish id and refuses the file otherwise.
- AC-11-51 (added 2026-12-24, owner decision): Given the real relabel delivery, then before the live migration the dbt relabel tests run locally on the real file (passed as a path argument, never committed) and only counts and pass / fail are reported, no data rows; if any real row fails a gate, the load stops and is reported to the owner, and the check is not loosened.

**User rows from before the shared answer scale (added 2026-12-24)**

- AC-11-48 (added 2026-12-24, owner decision): Given `swipe_actions`, `feedback` and `user_signals` rows written before the shared answer scale (03, 04, 12), then every reader (the engine in 12, the lists in 05, eligibility in 07) interprets them **at read time** through the one table below (wiring this reader into eligibility and the engine is a separate eligibility-core change that the owner merges; the migration itself changes no eligibility), and the migration that adds the shared scale deletes no row, rewrites no old value and writes no new row for an old one: no `feedback.answer` is filled in, no `user_dish_lists` row and no `user_signals` row is created. The old values (`nope`, `curious`, `want`, `eat`; `loved`, `fine`, `not_for_me`; the reasons `too_spicy`, `too_mild`, `too_heavy`, `too_sour`, `not_my_thing`; signal kinds `positive`, `neutral`, `negative`, `too_much`, `too_little`) stay stored and stay accepted by the table checks. The new `version_id` column stays null on old rows (old rows are not changed; revised 2026-12-24, owner decision); on read, a null `version_id` resolves to the common version (`is_common_version`, AC-11-44) of the row's `dish_id`. If that `dish_id` is no longer a catalog row (a concept split into versions), it resolves to the common version of its concept (the `<concept>` prefix) once #258 provides the version rows; until then it resolves to the `dish_id` itself (dependency on #258, revised 2026-12-24). Rows written after the migration always carry a `version_id` (AC-12-02). A test seeds old rows, runs the migration, and checks that row counts and every old column are unchanged and that the readers return the "Read as" column below.

  | Old row (live, `undone_at` null) | Read as | Taste effect (12) | List (05) |
  |---|---|---|---|
  | `swipe_actions.action` `nope`, with the `negative` signal (source `swipe`) it wrote | Wouldn't order | down-rank only (AC-12-05) | none; never Not for me (AC-05-30) |
  | `swipe_actions.action` `want`, with its `positive` signal (source `swipe`) | Want to eat entry | none | Want to eat |
  | `swipe_actions.action` `curious` (already undone) | nothing | none | none |
  | `swipe_actions.action` `eat`, with its `positive` signal (source `card`) | Eat this from Swipe (unchanged meaning) | as Eat this (AC-12-06) | none |
  | `feedback.rating` `loved`, with its `positive` signal (source `feedback`) | Crave | anchor (AC-12-04) | Liked, marked ★ |
  | `feedback.rating` `fine`, with its `neutral` signal | no answer | none | none |
  | `feedback.rating` `not_for_me`, with its `negative` signal | Wouldn't order | down-rank only | none; never Not for me |
  | `feedback.reasons` `too_spicy` on a `not_for_me` row, with its `too_much` `chili_heat` signal | reason chip Too spicy | heat ceiling (AC-12-05) | none |
  | `feedback.reasons` `too_mild`, `too_heavy`, with their scoped signals | no chip (row kept) | none beyond the row's answer | none |
  | `feedback.reasons` `too_sour`, `not_my_thing`, with their scoped signals | no chip (row kept) | none beyond the row's answer (coordinator default, pending the owner) | none |
  | `user_signals` source `card`, kind `negative` (old Today ⋯ "Not for me") | Wouldn't order + Don't show again | dish and twins excluded (AC-12-05, AC-07-13) | Not for me |
  | `user_signals` source `card`, `too_much` `chili_heat` (old card "Too spicy") | Wouldn't order + reason chip Too spicy | down-rank + heat ceiling | none |
  | old card or feedback chip `too_sweet` (no old row carries it; kept for completeness) | Wouldn't order + reason chip Too sweet | down-rank + sweet ceiling (AC-12-05) | none |
  | old card or feedback chip `has_avoided` (no old row carries it; kept for completeness) | Wouldn't order + reason chip Has something I don't eat | down-rank + avoid ingredient (AC-12-05) | none |
  | old card or feedback chip `other_version` (no old row carries it; kept for completeness) | Wouldn't order + reason chip Not the version I know | down-rank + version switch (AC-12-05) | none |
  | `user_signals` source `card`, `too_little` `chili_heat` (old "Too mild") or `too_much` `richness` (old "Too heavy") | nothing (row kept) | none | none |
  | `user_signals` source `card`, kind `positive` (old Today ⋯ "Save", not written by a swipe `eat`) | Want to eat entry | none | Want to eat |

  Rules for the table (rules b and e revised 2026-12-24 to follow PRD rule 4; rule g added 2026-12-24 as a coordinator default): (a) an undone old row reads as nothing; (b) each old answer counts once: a `feedback` or `swipe_actions` row and the signals it wrote (`feedback.signal_ids`, or for feedback rows written before `signal_ids` existed the `feedback` signals of the same dish and kind; for a swipe row, the `swipe` signal of the same dish and kind, and for `eat` the `card` `positive` one) are one answer, not two. The old answer stands only while those signals are live: when they exist and are all undone (the user removed or undid it in the old app), the old answer reads as nothing even though the `swipe_actions` or `feedback` row itself stays live; a row that never wrote a signal follows its own `undone_at`; (c) on one dish, a Liked reading wins over a Want to eat reading; (d) any record on the shared scale for the same user and `version_id` (an answer, chip, Eat this or list row written after the migration) replaces every old reading of that dish; (e) moving a dish read from an old row writes the new record (rule d); removing it sets `undone_at` on the entry's live `user_signals` rows (rule b); `undone_at` is set directly on a `swipe_actions` row only when that row has no signal (its batch is still open), and a row in an applied batch is never updated (AC-03-14); neither deletes nor rewrites an old value; (f) no old row carries `too_sweet`, `has_avoided`, `other_version` or `dont_show` (the old checks never allowed them); the three rows for them above are kept on purpose so the table stays complete if such a row ever appears; (g) an old swipe in a batch that was never applied (`completed_at` null) reads as nothing, as in the old app, which wrote no signal before apply (coordinator default, pending the owner).

**Model comparison**

- AC-11-24 (revised 2026-12-23): Given three rankers with identical eligibility filters (07): **full** (the taste model in 12, as shipped), **region-only** (home-country familiarity and popularity, no answers), **popular** (leave-one-user-out share of Crave among raters who know the dish, smoothed toward the global mean; ties broken by `pop_global`), then each scores every held-out rated dish for every evaluation user.
- AC-11-25: Given held-out data, then the primary set is the rating tool: each user's onboarding answers are the only input, and all their dish ratings are held out; a secondary, temporal split of in-app feedback (signals before a cut-off date as input, later post-meal feedback as target) is reported only if at least 15 users have ≥ 5 later feedback answers.
- AC-11-26 (revised 2026-12-23): Given metrics, then the primary metric is NDCG@6 per user over dishes the user answered on the shared scale (gains: Crave 2, Would order 1, Wouldn't order 0; Crave is the top grade), for users with ≥ 6 such dishes; secondary metrics are hit rate@3 (≥ 1 Crave in the top 3) and, separately, ranking of Want to eat answers for No impression dishes (interest, never counted as dislike). No impression answers carry no gain.
- AC-11-27: Given statistics, then per-user paired differences (full − region-only, full − popular) are summarised with 95 % bootstrap CIs over users (10,000 resamples, seeded), with a Wilcoxon signed-rank test as a secondary check and Holm correction across the two primary comparisons.
- AC-11-28: Given the decision rule, then it is committed to `docs/research/model-evaluation-plan.md` before any evaluation-set result is computed, with a minimum useful improvement (MUI, Q23): **useful** — CI lower bound > 0 and point estimate ≥ MUI → ship the full model; **equivalent** — CI inside (−MUI, +MUI) → ship the simpler ranker; **harm** — CI upper bound < 0 → reject the full model; **inconclusive** → collect up to the planned maximum (30 raters), then ship the simpler ranker on cost grounds and report "inconclusive", never "no effect". Users are split into development (≈ ⅓, for any tuning or the heuristic vs Bayesian choice) and evaluation (≈ ⅔, scored once).

**Rating tool (20–30 people)**

- AC-11-29: Given a rater opens the study link, then a consent screen states what is collected, that results use a random study id only, and how to withdraw; nothing is stored before "I agree".
- AC-11-30: Given consent, then the rater answers the onboarding questions (home, 3 favourites, rules, heat) with the same components as 01, so the models get exactly the input a real user gives.
- AC-11-31: Given the rating step, then about 30 dishes are shown one at a time — 10 from the rater's home region, 10 widely known, 10 random — all eligible under the rater's rules, never their favourites, shuffled with a recorded seed.
- AC-11-32 (revised 2026-12-23): Given a dish, then the rater answers on the shared scale: Crave, Would order, Wouldn't order or No impression (Crave and Would order are collected separately), and for No impression "Want to eat? Yes / No"; each answer saves on tap, progress shows "{n} of 30", and the session resumes where it stopped. The provisional constants in 12 are recalibrated from this data (development users only, AC-11-28).
- AC-11-33: Given a rater withdraws (link on every screen), then all their study rows are deleted and excluded from analysis.
- AC-11-34: Given annotation mode (20-dish study v2), then the rater first marks once, for all 20 dishes, which ones they haven't eaten (those are left out of every later step); then, one dimension at a time, the tool shows the dimension's definition with its two frozen anchors as band examples, the rater puts each dish (name, variant, place, neutral one-line description) into one of 5 bands (none 0 / a little 1–3 / clear 4–6 / strong 7–9 / extreme 10) and then orders the dishes within each band from least to most (no order step for the none and extreme bands); serving temperature is 5 categories with no order step; the 0–10 score is derived from band and position (spread evenly over the band's range, a band with one dish gets the band middle, none = 0 and extreme = 10); a "how sure" 1–3 and a note field are kept, once per dimension; dish order in the band step is randomised per rater and LLM values are never shown.

## Out of scope (v1)

- Adding new mains from WorldCuisines or Wikidata (open decision 4; candidates are listed, not loaded).
- Online A/B tests, calibrated probabilities shown to users (research E11 gate), Tableau dashboards (later wave).
- Free-text explanation parsing and texture-geometry arms (research H4, H7).

## Data dependencies

- Inputs: catalog CSV + per-dish country JSON (configured paths), WorldCuisines `food-kb` text columns, Wikidata SPARQL results, ingredient lexicon, place overrides.
- App tables loaded from marts (taste-model fields in the frozen field list above; `<dim>_v1` snapshots kept): `dishes`, `dish_dietary`, `dish_ingredients`, `dish_aliases`, `dish_external_refs`, `places`, `region_priors`, `engine_config` (weighted dims, constants, version).
- Study tables: `study_participants` (study_id, consent_at, withdrawn_at), `study_ratings` (study_id, dish_id, version_id, answer `crave`/`would_order`/`wouldnt_order`/`no_impression`, want_to_eat, created_at), `study_annotations` (study_id, dish_id, dimension, value, sure 1–3, note).
- Analysis: `analysis/` (uv, Python 3.12) reads exports with study ids only; outputs to `docs/research/`.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `pipeline_run` (run report, not app_events) | rows per layer, tests passed/warned/failed, unknown share per rule, sha256s | data quality |
| `study_started` / `study_completed` | `study_id`, `n_rated`, `duration_ms` | evaluation sample size |
| `study_rating` | `study_id`, `dish_id`, `answer`, `want_to_eat` | model comparison |
| uses `eat_this`, `feedback_submitted`, `swipe_action`, `picks_shown` | — | M6, secondary temporal evaluation |

## Open questions

1. **Popular baseline and MUI** (Q23). *Default: leave-one-user-out Crave rate; MUI = 0.05 NDCG@6; both fixed in the plan before unblinding.*
2. Dagster vs Airflow (decisions open 3). *Default: Dagster.*
3. Heuristic vs Bayesian ordinal model (decisions open 2). *Default: ship the prototype heuristic in TypeScript; compare the Bayesian model on the development users only, switch only if it passes the same decision rule.*
4. With 20–30 raters the CI on NDCG differences will be wide (likely ± 0.05–0.10). *Default: report as a pilot; do not extend recruitment beyond 30 in v1.*
5. Legacy `fish_status` covers shellfish (Q11). *Default: keep for the fish rule until relabelled.*
6. **Implied statuses** (Q26). *Default: apply, recorded as `implied` (see the dietary completeness criteria).*
7. Who annotates the 40 dishes, and are raters paid? *Default: friends and willing interviewees, unpaid, recruited by the owner; nobody's identity leaves the study tables.*
