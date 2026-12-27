# supabase

Every database change is a SQL file in `migrations/`, named like the Supabase CLI expects:
`YYYYMMDDHHMMSS_description.sql` (UTC timestamp, lower-case description). Never edit the live database by hand,
and never edit a migration that has already been applied anywhere: add a new one.
RLS is enabled on every user table.

Apply them with `uv run --project pipeline flavor-pipeline migrate` (local Postgres or any `DATABASE_URL`): each
pending file runs once, in order, in its own transaction, and is recorded in
`supabase_migrations.schema_migrations`, the same table the Supabase CLI uses. See `pipeline/README.md`.

Every migration must run on Postgres 15 (the oldest Supabase major we target); CI checks this on a
`pgvector/pgvector:0.8.7-pg15` container. CI also fails when two files share a version
(`scripts/check_migration_versions.mjs`).

The local Supabase stack (`supabase/config.jsonc`, test users in `seed.sql`) applies the same files on
`npm run db:start` / `npm run db:reset`; see `apps/web/README.md`, section "Local Supabase". On plain Postgres
(Postgres.app, CI's `pipeline` job) `20261218090000_auth_stub_for_plain_postgres.sql` stands in for Supabase's `auth`
schema and roles; on Supabase it does nothing.

| Migration | What it creates |
|---|---|
| `20261217120000_enable_pgvector.sql` | schema `extensions`, extension `vector` |
| `20261217120100_raw_schema.sql` | type `public.dietary_status`; schema `raw` with one table per pipeline staging CSV |
| `20261217121400_raw_ingredient_lexicon.sql` | `raw.ingredient_lexicon`: the ingredient lexicon, one row per term (#14) |
| `20261217150000_raw_match_candidates.sql` | `raw.external_match_candidates` and `raw.wd_native_labels`: external match candidates and Wikidata native labels (#15) |
| `20261218090000_auth_stub_for_plain_postgres.sql` | minimal `auth.users`, `auth.uid()` and Supabase roles, created only on a plain Postgres that lacks them (#30) |
| `20261218090100_profiles.sql` | `public.profiles` and the five conventions every user table follows (#30) |
| `20261218103100_app_events.sql` | `public.app_events` (product events) and `profiles.my_taste_badge` (#31) |
| `20261218120000_ai_calls.sql` | `public.ai_calls`: one row per AI call, no prompt or output text (#37) |
| `20261218130000_create_profile_on_sign_up.sql` | trigger on `auth.users` that creates the `profiles` row at sign-up (#36) |
| `20261218140000_app_catalog_tables.sql` | read-only app catalog tables: `places`, `region_priors`, `dishes`, `dish_dietary`, `dish_ingredients`, `dish_aliases`, `dish_external_refs`, `engine_config` (#27) |
| `20261218150000_user_onboarding_tables.sql` | onboarding, profile and signal tables: `user_homes`, `user_favourites`, `user_rules`, `user_skip_terms`, `user_heat`, `custom_dishes`, `taste_profile_snapshots`, `user_signals` (#32) |
| `20261218160000_user_activity_tables.sql` | activity tables `today_sessions`, `swaps`, `swipe_batches`, `swipe_actions`, `meal_logs`, `feedback`, and the `stamps` view (#33) |
| `20261219150000_search_names.sql` | raw tables `wd_native_altlabels`, `native_name_drafts`, `search_name_forms`; catalog table `public.dish_search_names` (#175) |
| `20261219160000_places_flag_optional.sql` | `public.places.flag_emoji` may be null (a place may have no flag) (#179) |
| `20261219170000_ai_cache.sql` | `public.ai_cache` (shared AI answers, server-only `fh:server_only`) and `public.ai_user_cache` (per-user reasons and recipes) (#76) |
| `20261219171000_study_tables.sql` | rating study tables `study_participants`, `study_ratings`, `study_annotations`, `study_events` (`fh:study`, service role only) (#77) |
| `20261219174000_swipe_apply.sql` | function `apply_swipe_batch()` (one transaction, security invoker) and a trigger that blocks actions on an applied batch (#72) |
| `20261219180000_study_profiles.sql` | `public.study_profiles`: a rater's onboarding answers (`fh:study`) (#78) |
| `20261219191000_profile_mode_preference.sql` | `profiles.today_mode`: the remembered Cook at home / Eat out choice (#68) |
| `20261219220000_meal_logs_idempotency_key.sql` | `meal_logs.idempotency_key` and a unique index per user: a retried Eat this never logs a second meal (#193) |
| `20261219224000_feedback_signal_ids.sql` | `feedback.signal_ids`: the signals an answer wrote, so Undo reverts exactly those (#86; renumbered from 211000) |
| `20261219225000_study_annotation_dishes.sql` | `public.study_annotation_dishes`: per-dish annotation answers (eaten, how sure, note, rubric version; `fh:study`) (#95; renumbered from 213000) |
| `20261220000000_reason_reports.sql` | `public.reason_reports`: Why this reasons a user reported, never shown again (#83) |
| `20261220010000_dietary_llm_labels.sql` | `raw.dietary_llm_labels` and `llm_draft` allowed in `dish_dietary.status_source` (#96) |
| `20261220060000_metric_views.sql` | product metric views `metric_m1_…` to `metric_m9_…` and `metric_today_sessions` over `app_events` (`fh:server_only`, `service_role` only) (#112) |
| `20261220070000_recipe_state.sql` | `public.recipe_state`: servings, ticks and adjustments per user, dish and day (#101, #102) |
| `20261220090000_account_reset.sql` | `account_user_tables()`, `start_over()`, `delete_account()`, `retry_account_deletions()`; server-only `deletion_jobs` and `account_deletions` (#105, #106; renumbered from 050000) |
| `20261220120000_study_band_rank.sql` | band-and-order annotation tables `study_band_rank_dishes`, `study_band_rank_answers`, `study_band_rank_dimensions` (`fh:study`, service role only) (#211, AC-11-34) |
| `20261220130000_dish_origins.sql` | `raw.dish_origins` (curated seed and spot-checked LLM drafts) and `dishes.origin_kind`, `inspired_by`, `origin_story`, `origin_blurb` (#210, PR #217) |
| `20261224100000_answer_scale.sql` | shared answer scale and `version_id` on `swipe_actions`, `feedback` and `user_signals` (old values kept, AC-11-48); tables `user_dish_lists`, `user_hidden_tags`, `my_versions` (#247, PR #263) |
| `20261224200000_relabel_catalog.sql` | `raw.relabel_dishes`, `raw.relabel_flavour_sources`; relabelled dims with `<dim>_v1` rollback columns, layer-3 fields, `rubric_version` and `source = relabel_pending` on `public.dishes` (#258, PR #276) |
| `20261225100000_popularity.sql` | `raw.dish_popularity` and `pop_global`, `pop_source`, `pop_home_CN`, `pop_home_CN_source`, `china_tier` on `public.dishes` (no data = 0.05, `pop_source = none`) (#259) |
| `20261225200000_version_id_common_version.sql` | insert triggers on `swipe_actions`, `feedback` and `user_signals` fill a missing `version_id` with the concept's common version; a sent `version_id` is kept (#265, AC-11-48) |
| `20261225300000_meal_eligible.sql` | `meal_eligible`, `needs_advance_prep` (boolean) and `special_equipment` (jsonb array), all nullable, on `public.dishes`, filled from the relabel by the publish step; the practicality columns are filled from the relabel in dbt (#281, AC-11-42) |
| `20261225400000_family_common_version.sql` | `family` and the shown common version per concept on `public.dishes` (#284, AC-12-23, AC-12-24) |
| `20261226100000_user_version_choices.sql` | `user_version_choices`: the version a user picked for a concept, with undo, RLS own rows (#282, AC-12-05, AC-02-36) |
| `20261226235000_region_tile_hue.sql` | `public.dishes.region_tile_hue` (smallint, nullable, check 0-359), filled by the publish step from the `region_hues` seed (#235, AC-11-41) |
| `20261226250000_removal_reason.sql` | `user_dish_lists.removal_reason` (`remove`, `move`, `undo`; set exactly when `removed_at` is set), backfilled from `ledger_item_removed` events before the check is added; applied on live 2026-12-27 (#311, AC-11-58) |

**Live status (2026-12-27):** the repo has 38 migrations (counted as the `.sql` files in `supabase/migrations/`,
`ls supabase/migrations/*.sql | wc -l`). The first 27 were applied to the live Supabase project by 2026-12-20, each
through an owner-approved manual run (dates and order in `docs/sprints/sprint-5-retro.md`). `study_band_rank` (PR #211)
and `dish_origins` (PR #217) were live-database PRs the owner merged on 2026-12-21 after applying them (exact dates
not recorded). `answer_scale` (PR #263) was applied on live by the owner on 2026-12-24 before the merge: that run
reported 1 migration applied (`20261224100000`) and 29 already applied, so all 30 are live. `relabel_catalog` (PR #276) was applied on live by the owner on 2026-12-25 before the merge (1 applied, 30 already applied), so 31 are live; `popularity` (PR #277) was applied on live by the owner on 2026-12-25 before the merge, so 32 are live; `version_id_common_version` (#265) is applied by the owner before its PR merges. `meal_eligible` (#281) is applied by the owner before its PR merges. `family_common_version` (#284) and `user_version_choices` (#282) were applied on live before their PRs merged. `region_tile_hue` (#235) was applied on live on 2026-12-27 before its PR merged (owner authority v3, 2026-12-26: the coordinator session runs live steps after a backup and a read-only pre-check), and `removal_reason` (#311) on 2026-12-27 before its PR merged, so all 38 are live. Since Sprint 5, a PR whose code
needs a migration merges only after the migration is applied on live, and a migration that would sort before one
already applied is renumbered first (`flavor-pipeline migrate` refuses it). The weekly pipeline run never applies
migrations (`all --no-migrate`) and stops while any is pending.
