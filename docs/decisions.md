# Decisions log

One line of context per decision: date, decision, why. Newest at the bottom.
Do not re-open a decision without the owner. Open questions are listed at the end.

| Date | Decision | Why |
|---|---|---|
| 2026-12-17 | Our own dish catalog is the master data; WorldCuisines `food-kb` is the first external **reference** source, Wikidata the second. | Only 27.8% of our dishes (23% of mains) exist in WC; WC has no flavour or course data and no stated licence. See `research/2026-12-17-worldcuisines-overlap.md`. |
| 2026-12-17 | External raw data is never committed. Git holds fetch scripts and `SOURCE.md`; the pipeline fetches data at run time. WC names/countries are used only as matching keys and review flags; WC text is not shown to users without attribution. | Public repo + unclear (likely CC BY-SA) licence; ingestion should be reproducible, not a stored copy. |
| 2026-12-17 | Monorepo layout from master plan §3 (`apps/web`, `pipeline`, `analysis`, `supabase/migrations`, `data`, `docs`). Existing `analysis/` and `data/` files are not moved. | One repo shows product, DE and DS work together. |
| 2026-12-17 | Lean scaffold: no AGENTS.md, Cursor/Copilot rules or guardrail hooks; one `docs/decisions.md` instead of one file per decision; design spec at `docs/DESIGN.md`. | Owner uses only Claude Code; fewer files are easier to own. |
| 2026-12-17 | Repo files (CLAUDE.md, code, comments, build log) in English; chat explanations to the owner in Chinese; existing Chinese plan docs stay as they are. | Public repo and résumé use; Claude follows English rules most reliably. |
| 2026-12-17 | Order: repo skeleton (Step 1) before PRD (Step 2). | The skeleton only fixes folders and tooling, which the master plan already decides; git then tracks every PRD revision. Only the CLAUDE.md scope section waits for the PRD (Step 3). |
| 2026-12-17 | Keep a Q&A build log (`docs/build-log.md`), updated after every major action, with before/after numbers. | Owner will reuse it for résumé and interview stories. |
| 2026-12-17 | Pins: Node 24 (installed v24.22.2), Python 3.12 via uv (uv 0.13.5; 3.12.15 available). | Pin what this machine runs. |

## Open (decide in the named step/session)
1. Group recommendations: keep or cut; Swipe and Passport in MVP or not (Step 2, PRD).
2. Decision-time target: 1 minute (PRD v1) vs 45 s (design.md v2.1); platform wording (Step 2).
3. Which of the 17 flavour dimensions to keep (S2 audit).
4. Taste model: prototype heuristic vs Bayesian ordinal model (S6).
5. Dagster vs Airflow (default Dagster).
6. Whether to add ~600 main-like WC dishes to the catalog (S5).
