# Known issues

Problems noticed but out of scope for the change that found them. Each becomes a GitHub issue once the repo is on GitHub.

| Found | Issue | Where | Planned fix |
|---|---|---|---|
| 2026-12-17 | `match.py` reads our catalog and country codes from `../_backup_2026-12-17/` (outside the repo), so the overlap analysis cannot be re-run from a fresh clone. | `analysis/worldcuisines_overlap/match.py` | S5: catalog enters the pipeline's raw layer; matcher reads from there. |
| 2026-12-17 | `analysis/.venv` was created with the system Python 3.9, not the pinned 3.12; there is no lockfile for the analysis scripts. | `analysis/` | Move analysis deps into a uv project on Python 3.12 (Sprint 1). |
| 2026-12-17 | All 2,237 dish labels are LLM drafts; open data-review items from the old package: candlenut allergen sign-off, 3 ingredient-flag discrepancies, duplicate rice dishes, 20 WC country conflicts, ~4 likely duplicate pairs. | catalog (backup `dishdn/`) | S5 pipeline checks + human review. |
| 2026-12-17 | The course_group migration (`dishdn/v2_0_2_course_group_partition.sql`) was never tested on a live database. | backup | Re-derive as a tested migration in `supabase/migrations/` (Sprint 1–2). |
