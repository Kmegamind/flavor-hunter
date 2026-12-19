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

**Live status (2026-12-19):** the live Supabase project has the first 14 migrations, up to
`20261219160000_places_flag_optional.sql`. The five Sprint 4 migrations from `20261219170000_ai_cache.sql` on are
**not applied to live yet**; they wait for the owner's approval and a manual run. The weekly pipeline run never
applies migrations (`all --no-migrate`) and stops while any is pending.
