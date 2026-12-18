# Known issues

Problems noticed but out of scope for the change that found them. Each becomes a GitHub issue once the repo is on GitHub.

| Found | Issue | Where | Planned fix |
|---|---|---|---|
| 2026-12-17 | The catalog now comes from `data/seed/catalog/` everywhere, but three unpublished helper files are still read from `../_backup_2026-12-17/`: `near_duplicates_v2.csv` (`match.py`), `recalibration_v2.0.2_salty_hardness.csv` and the pilot CSV (`dim_audit/audit.py`). | `analysis/` | Publish or regenerate them, or drop the dependency. |
| 2026-12-17 | The overlap scripts in `analysis/worldcuisines_overlap/` and `analysis/wikidata_overlap/` still run on the old Python 3.9 `.venv`; `analysis/` is now a uv project on 3.12 (lockfile committed) but those scripts were not migrated. | `analysis/` | Run them via `uv run --project analysis` and add their deps (rapidfuzz). |
| 2026-12-17 | All 2,237 dish labels are LLM drafts; open data-review items from the old package: candlenut allergen sign-off, 3 ingredient-flag discrepancies, duplicate rice dishes, 20 WC country conflicts, ~4 likely duplicate pairs. | `data/seed/catalog/` | S5 pipeline checks + human review. |
| 2026-12-17 | The course_group migration (`dishdn/v2_0_2_course_group_partition.sql`) was never tested on a live database. | backup | Re-derive as a tested migration in `supabase/migrations/` (Sprint 1–2). |
| 2026-12-17 | Pipeline fetchers (WorldCuisines, Wikidata) are tested only against fake responses; the first real `--refresh` is their first live run. | `pipeline/src/flavor_pipeline/fetch/` | Run `flavor-pipeline run --refresh` once and compare manifests. |
| 2026-12-17 | 17-dim audit: 44 sour_ferment, 35 fracturability and 20 sour_citrus values contradict the dish's ingredient list; 7 dishes have no country. | `analysis/dim_audit/outputs/sanity_flags.csv`, `data/staging/dq_report.md` | Pipeline validation checks + human review (S5). |
| 2026-12-17 | Prototype bugs found in the design audit: calculating-overlay narration renders one word per line; four surfaces stay light in dark mode (hard-coded colours). | prototype (backup) | Do not port; DESIGN.md defines both themes. |
| 2026-12-17 | Postgres 15 cannot run on this machine (no Docker; Postgres.app ships 19), so Postgres 15 compatibility is checked only in CI. | `supabase/migrations/`, `pipeline/dbt/` | Accept; revisit if a CI-only failure appears. |
| 2026-12-17 | The migration runner does not detect edits to an already-applied migration file (it stores the SQL but compares no checksum). | `pipeline/src/flavor_pipeline/migrate.py` | Add a checksum check before the first Supabase sync. |
| 2026-12-17 | Sharing `supabase_migrations.schema_migrations` with the Supabase CLI is untested against a real Supabase project. | `pipeline/src/flavor_pipeline/migrate.py` | Test when the Supabase project exists (Sprint 1). |
| 2026-12-17 | The repo has a data licence (`data/seed/LICENSE`, CC BY 4.0) but no licence for the code. | repo root | Owner to choose a code licence (e.g. MIT). |
| 2026-12-17 | 7 catalog dishes have no country: `SEA-MCL-027/ref` has no record in `catalog-meta.json` and 6 more have no `co` value. | `data/seed/catalog/` | Human review (S5). |
| 2026-12-17 | Safe-area padding sits on `body` in `globals.css`; it belongs in the app shell (DESIGN.md §5.1). | `apps/web/src/app/globals.css` | Move it when the tab bar shell is built. |
| 2026-12-17 | CI's secret canaries and bundle scan still name `ANTHROPIC_API_KEY` / `sk-ant-` patterns; the LLM provider is now DeepSeek. | `.github/workflows/ci.yml` | Switch the canary and scan to `DEEPSEEK_API_KEY` in #37 (AI server foundation). |
