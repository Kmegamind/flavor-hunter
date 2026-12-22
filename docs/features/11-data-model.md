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
- AC-11-19: Given `region_priors`, then for each cuisine region and dimension the mart holds the mean and SD over that region's **mains** (and separately over snacks/small plates), with the dish count; regions with fewer than 10 dishes borrow from their parent region.
- AC-11-35: Given `dim_dish` (app table `dishes`), then every dish carries `origin_kind` (null = not yet labelled; `traditional`, `fusion`, `diaspora`, `modern` or `shared`), `inspired_by` (text[] of place codes from the places table; `{}` when none), `origin_story` (1–3 factual sentences, or null) and `origin_blurb` (one-line card description, or null), and error-severity tests stop the build when: the kind is not one of the five; an inspired-by code is not a place; a `shared` dish lists fewer than 2 places or leaves out its own place; a `traditional` dish lists any place or has a blurb; another kind lists its own place; an unlabelled dish has places or text. The app table repeats the row checks.
- AC-11-36: Given a reviewed seed row (`data/seed/catalog/dish_origins.csv`, source `curated`) for a dish, then its place of creation replaces the catalog place (`country_source = dish_origins`; the dish id never changes) and its kind and inspired-by places win over any draft; a draft's story and blurb are used only when the draft's kind equals the final kind. Places come only from data; no code names a place.
- AC-11-37: Given the origin drafting tool (`python -m flavor_pipeline.origin_draft draft`, run once by the owner), then the prompt carries dish facts and place names only (no user data), demands a factual food-writer tone, `shared` instead of any contested origin, no political or national-identity statement and only place codes from the places table; every answer is checked (kind rules, known codes, 1–3 sentences, one-line blurb, banned and contested terms) and kept with `source = llm_draft`, the pinned model and a prompt version.
- AC-11-38: Given origin drafts, then none reach the marts until a seeded 100-row spot-check sheet (every kind at least 10 times when it has that many) is complete with zero `wrong`; any `wrong`, an unmarked row or a sheet edited after the draft loads nothing, and the report states the 95 % upper bound of the error rate (0 of 100 → about 3 %).

**Dish visuals (added 2026-12-21, owner decision)**

- AC-11-39 (added 2026-12-21, owner decision): Given `dim_dish` (app table `dishes`), then every dish carries `dish_form` (null = not yet labelled, or one of the accepted values listed in DESIGN 4.6, about 25), with a dbt `accepted_values` test at error severity; the values come from a one-time LLM draft (dish facts only, no user data, pinned model, prompt version, `source = llm_draft`) that reaches the marts only after a seeded 100-row owner spot check (every form at least 3 times when it has that many) is complete with zero `wrong`, like AC-11-38. The draft run needs the owner's approval of its cost. A form names a shape, never a place.
- AC-11-40 (added 2026-12-21, owner decision): Given the dish image asset table `dish_images` (`dish_id`, image path, `model`, `prompt_version`, `status` draft / approved / rejected, `approved_by`, `approved_at`, `created_at`, review note; at most one approved image per dish; catalog-table rules), then the app shows only `approved` images and falls back to the dish-form icon for every other dish; an image is approved only after the review checklist of DESIGN 4.6 (ingredients match `flavour_grammar`, no conflict with dietary statuses, no cultural stereotype, no text, flags or national symbols, checked against a real photo); `approved_by` is a role name, never an email.
- AC-11-41 (added 2026-12-21, owner decision): Given the places and regions data, then each cuisine region has one tile hue (0–359) kept as seed data and published with the catalog; the app tints a dish tile with its region's hue, and no code chooses a hue for a particular region.

**17-dimension validation (before any dimension carries ranking weight)**

- AC-11-20: Given the LLM self-consistency study (sample `planned_llm_consistency_sample_100.csv`, 3 independent runs with the production prompt and pinned model, plus 1 paraphrased-prompt run reported separately), then per dimension interval Krippendorff's α with a 95 % bootstrap CI (2,000 resamples of dishes) is reported, and the pre-registered rule applies: **pass** α ≥ 0.80 and CI lower bound ≥ 0.667; **coarse only** 0.667 ≤ α < 0.80 (use in 3–4 bins); **fail** α < 0.667 (no ranking weight unless rescued by human data).
- AC-11-21: Given the human annotation study v2 (sample `analysis/annotation_v2/outputs/annotation_sample_20.csv`: 20 dishes, 3–5 raters per dish who have eaten it, band + order per dimension with definitions and frozen anchors, 0–10 scores derived from band and position, serving temperature as 5 categories; protocol `docs/research/2026-12-20-annotation-v2-protocol.md`), then per dimension the report gives human–human α (95 % CI), Spearman ρ between the LLM 3-run mean and the human mean (bootstrap CI), and the change in α when the LLM is added as a rater; as a method check it also reports, for the owner, Spearman ρ (bootstrap CI) between the band + order scores and the owner's earlier 0–10 scores on the same dishes.
- AC-11-22: Given the human results, then the pre-registered consequences apply: human α < 0.667 → drop or coarsen; human α ≥ 0.667 but ρ CI lower bound < 0.5 → keep the concept, relabel; human ρ ≥ 0.8 within umami/funky/salty or chili/allium → merge; hardness numeric only if human α ≥ 0.8 and within-class SD ≥ 0.1; bitter restored only if human α ≥ 0.8 and ≥ 3 of 20 dishes rated ≥ 5/10.
- AC-11-23: Given the engine configuration, then a single list of weighted dimensions exists; a dimension is on it only with a recorded pass (or coarse) result; serving temperature and bitter are off the vector until owner decision (audit §6); the list's version is stored with every pick (`engine_version`).

**Model comparison**

- AC-11-24: Given three rankers with identical eligibility filters (07): **full** (region prior + favourites + heat + in-app signals, as shipped), **region-only** (region prior + heat, no favourites or signals), **popular** (leave-one-user-out share of "Loved" among raters who ate the dish, smoothed toward the global mean; ties broken by Wikidata language-edition count), then each scores every held-out rated dish for every evaluation user.
- AC-11-25: Given held-out data, then the primary set is the rating tool: each user's onboarding answers are the only input, and all their dish ratings are held out; a secondary, temporal split of in-app feedback (signals before a cut-off date as input, later post-meal feedback as target) is reported only if at least 15 users have ≥ 5 later feedback answers.
- AC-11-26: Given metrics, then the primary metric is NDCG@6 per user over dishes the user has eaten and rated (gains: Loved 2, Fine 1, Not for me 0 — a ranking convention, not a rating scale), for users with ≥ 6 such dishes; secondary metrics are hit rate@3 (≥ 1 Loved in the top 3) and, separately, ranking of "would try" answers for uneaten dishes (interest, never counted as dislike).
- AC-11-27: Given statistics, then per-user paired differences (full − region-only, full − popular) are summarised with 95 % bootstrap CIs over users (10,000 resamples, seeded), with a Wilcoxon signed-rank test as a secondary check and Holm correction across the two primary comparisons.
- AC-11-28: Given the decision rule, then it is committed to `docs/research/model-evaluation-plan.md` before any evaluation-set result is computed, with a minimum useful improvement (MUI, Q23): **useful** — CI lower bound > 0 and point estimate ≥ MUI → ship the full model; **equivalent** — CI inside (−MUI, +MUI) → ship the simpler ranker; **harm** — CI upper bound < 0 → reject the full model; **inconclusive** → collect up to the planned maximum (30 raters), then ship the simpler ranker on cost grounds and report "inconclusive", never "no effect". Users are split into development (≈ ⅓, for any tuning or the heuristic vs Bayesian choice) and evaluation (≈ ⅔, scored once).

**Rating tool (20–30 people)**

- AC-11-29: Given a rater opens the study link, then a consent screen states what is collected, that results use a random study id only, and how to withdraw; nothing is stored before "I agree".
- AC-11-30: Given consent, then the rater answers the onboarding questions (home, 3 favourites, rules, heat) with the same components as 01, so the models get exactly the input a real user gives.
- AC-11-31: Given the rating step, then about 30 dishes are shown one at a time — 10 from the rater's home region, 10 widely known, 10 random — all eligible under the rater's rules, never their favourites, shuffled with a recorded seed.
- AC-11-32: Given a dish, then the rater chooses "Loved it / It was fine / Not for me" if they have eaten it, or "Haven't had it" followed by "Would you try it? Yes / Maybe / No"; each answer saves on tap, progress shows "{n} of 30", and the session resumes where it stopped.
- AC-11-33: Given a rater withdraws (link on every screen), then all their study rows are deleted and excluded from analysis.
- AC-11-34: Given annotation mode (20-dish study v2), then the rater first marks once, for all 20 dishes, which ones they haven't eaten (those are left out of every later step); then, one dimension at a time, the tool shows the dimension's definition with its two frozen anchors as band examples, the rater puts each dish (name, variant, place, neutral one-line description) into one of 5 bands (none 0 / a little 1–3 / clear 4–6 / strong 7–9 / extreme 10) and then orders the dishes within each band from least to most (no order step for the none and extreme bands); serving temperature is 5 categories with no order step; the 0–10 score is derived from band and position (spread evenly over the band's range, a band with one dish gets the band middle, none = 0 and extreme = 10); a "how sure" 1–3 and a note field are kept, once per dimension; dish order in the band step is randomised per rater and LLM values are never shown.

## Out of scope (v1)

- Adding new mains from WorldCuisines or Wikidata (open decision 4; candidates are listed, not loaded).
- Online A/B tests, calibrated probabilities shown to users (research E11 gate), Tableau dashboards (later wave).
- Free-text explanation parsing and texture-geometry arms (research H4, H7).

## Data dependencies

- Inputs: catalog CSV + per-dish country JSON (configured paths), WorldCuisines `food-kb` text columns, Wikidata SPARQL results, ingredient lexicon, place overrides.
- App tables loaded from marts: `dishes`, `dish_dietary`, `dish_ingredients`, `dish_aliases`, `dish_external_refs`, `places`, `region_priors`, `engine_config` (weighted dims, constants, version).
- Study tables: `study_participants` (study_id, consent_at, withdrawn_at), `study_ratings` (study_id, dish_id, eaten, rating, would_try, created_at), `study_annotations` (study_id, dish_id, dimension, value, sure 1–3, note).
- Analysis: `analysis/` (uv, Python 3.12) reads exports with study ids only; outputs to `docs/research/`.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `pipeline_run` (run report, not app_events) | rows per layer, tests passed/warned/failed, unknown share per rule, sha256s | data quality |
| `study_started` / `study_completed` | `study_id`, `n_rated`, `duration_ms` | evaluation sample size |
| `study_rating` | `study_id`, `dish_id`, `eaten`, `rating`, `would_try` | model comparison |
| uses `eat_this`, `feedback_submitted`, `swipe_action`, `picks_shown` | — | M6, secondary temporal evaluation |

## Open questions

1. **Popular baseline and MUI** (Q23). *Default: leave-one-user-out Loved rate; MUI = 0.05 NDCG@6; both fixed in the plan before unblinding.*
2. Dagster vs Airflow (decisions open 3). *Default: Dagster.*
3. Heuristic vs Bayesian ordinal model (decisions open 2). *Default: ship the prototype heuristic in TypeScript; compare the Bayesian model on the development users only, switch only if it passes the same decision rule.*
4. With 20–30 raters the CI on NDCG differences will be wide (likely ± 0.05–0.10). *Default: report as a pilot; do not extend recruitment beyond 30 in v1.*
5. Legacy `fish_status` covers shellfish (Q11). *Default: keep for the fish rule until relabelled.*
6. **Implied statuses** (Q26). *Default: apply, recorded as `implied` (see the dietary completeness criteria).*
7. Who annotates the 40 dishes, and are raters paid? *Default: friends and willing interviewees, unpaid, recruited by the owner; nobody's identity leaves the study tables.*
