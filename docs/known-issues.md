# Known issues

Problems noticed but out of scope for the change that found them. Each becomes a GitHub issue once the repo is on GitHub.

| Found | Issue | Where | Planned fix |
|---|---|---|---|
| 2026-12-17 | `analysis/` scripts (`match.py`, `match_wd.py`, `dim_audit/audit.py`) read the catalog from `../_backup_2026-12-17/` directly. **Fixed for `pipeline/`** (path is configuration: `FH_CATALOG_CSV`, `pipeline/config.toml`). | `analysis/` | Point analysis scripts at `data/staging/` outputs once the pipeline loads Postgres (phase 2). |
| 2026-12-17 | The overlap scripts in `analysis/worldcuisines_overlap/` and `analysis/wikidata_overlap/` still run on the old Python 3.9 `.venv`; `analysis/` is now a uv project on 3.12 (lockfile committed) but those scripts were not migrated. | `analysis/` | Run them via `uv run --project analysis` and add their deps (rapidfuzz). |
| 2026-12-17 | All 2,237 dish labels are LLM drafts; open data-review items from the old package: candlenut allergen sign-off, 3 ingredient-flag discrepancies, duplicate rice dishes, 20 WC country conflicts, ~4 likely duplicate pairs. | catalog (backup `dishdn/`) | S5 pipeline checks + human review. |
| 2026-12-17 | The course_group migration (`dishdn/v2_0_2_course_group_partition.sql`) was never tested on a live database. | backup | Re-derive as a tested migration in `supabase/migrations/` (Sprint 1–2). |
| 2026-12-17 | Pipeline fetchers (WorldCuisines, Wikidata) are tested only against fake responses; the first real `--refresh` is their first live run. | `pipeline/src/flavor_pipeline/fetch/` | Run `flavor-pipeline run --refresh` once and compare manifests. |
| 2026-12-17 | 17-dim audit: 44 sour_ferment, 35 fracturability and 20 sour_citrus values contradict the dish's ingredient list; 7 dishes have no country. | `analysis/dim_audit/outputs/sanity_flags.csv`, `data/staging/dq_report.md` | Pipeline validation checks + human review (S5). |
| 2026-12-17 | Prototype bugs found in the design audit: calculating-overlay narration renders one word per line; four surfaces stay light in dark mode (hard-coded colours). | prototype (backup) | Do not port; DESIGN.md defines both themes. |
| 2026-12-17 | Postgres 15 cannot run on this machine (no Docker; Postgres.app ships 19), so Postgres 15 compatibility is checked only in CI. | `supabase/migrations/`, `pipeline/dbt/` | Accept; revisit if a CI-only failure appears. |
| 2026-12-17 | The migration runner does not detect edits to an already-applied migration file (it stores the SQL but compares no checksum). | `pipeline/src/flavor_pipeline/migrate.py` | Add a checksum check before the first Supabase sync. |
| 2026-12-17 | Sharing `supabase_migrations.schema_migrations` with the Supabase CLI is untested against a real Supabase project. | `pipeline/src/flavor_pipeline/migrate.py` | Test when the Supabase project exists (Sprint 1). |
