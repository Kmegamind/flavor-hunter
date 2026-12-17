# Decisions log

One line of context per decision: date, decision, why. Newest at the bottom.
Do not re-open a decision without the owner. Open questions are listed at the end.

| Date | Decision | Why |
|---|---|---|
| 2026-12-17 | Our own dish catalog is the master data; WorldCuisines `food-kb` is the first external **reference** source, Wikidata the second. | Only 27.8% of our dishes (23% of mains) exist in WC; WC has no flavour or course data and no stated licence. See `research/2026-12-17-worldcuisines-overlap.md`. |
| 2026-12-17 | External raw data is never committed. Git holds fetch scripts and `SOURCE.md`; the pipeline fetches data at run time. WC names/countries are used only as matching keys and review flags; WC text is not shown to users without attribution. | Public repo + unclear (likely CC BY-SA) licence; ingestion should be reproducible, not a stored copy. |
| 2026-12-17 | Monorepo layout from master plan §3 (`apps/web`, `pipeline`, `analysis`, `supabase/migrations`, `data`, `docs`). Existing `analysis/` and `data/` files are not moved. | One repo shows product, DE and DS work together. |
| 2026-12-17 | Lean scaffold: no AGENTS.md, Cursor/Copilot rules or guardrail hooks; one `docs/decisions.md` instead of one file per decision; design spec at `docs/DESIGN.md`. | Owner uses only Claude Code; fewer files are easier to own. |
| 2026-12-17 | Repo files (CLAUDE.md, code, comments, build log) in English; chat explanations to the owner in Chinese; the plan docs were translated to English on 2026-12-17. | Public repo and résumé use; Claude follows English rules most reliably. |
| 2026-12-17 | Order: repo skeleton (Step 1) before PRD (Step 2). | The skeleton only fixes folders and tooling, which the master plan already decides; git then tracks every PRD revision. Only the CLAUDE.md scope section waits for the PRD (Step 3). |
| 2026-12-17 | Keep a Q&A build log (`docs/build-log.md`), updated after every major action, with before/after numbers. | Owner will reuse it for résumé and interview stories. |
| 2026-12-17 | Pins: Node 24 (installed v24.22.2), Python 3.12 via uv (uv 0.13.5; 3.12.15 available). | Pin what this machine runs. |

| 2026-12-17 | v1 audience is the owner and a small circle of friends; success = the owner is satisfied. PRD metrics are recorded, with no numeric targets. | First version; broad-user validation comes later. Events are still logged because the model evaluation needs real behaviour data. |
| 2026-12-17 | Decision-time target (1 min in PRD v1 vs 45 s in design.md): no target in v1; time-to-"Eat this" is logged. | Follows from the decision above. |
| 2026-12-17 | Platform wording: mobile web with an iOS-native look; SwiftUI app later as a separate project. | Master plan §1. |
| 2026-12-17 | Keep every feature that exists in design.md v2.1 and the prototype: hunger levels, Cook/Eat out toggle with 3 + 3 picks, swaps, Swipe with 10-card batches and the Picks Refreshed moment, My Taste (identity card, level, tolerance bands, ledger), Passport, AI lookup and recipes, account. | Owner: these are what users see and what builds trust; unvalidated data is improved behind the scenes, not hidden. |
| 2026-12-17 | Eat out stays as dish recommendations. Only the restaurant layer is deferred: distance, open status, "Find a spot", price band, and the restaurant-based hunger filters (under $10, within 15 min). | Restaurant integration is a non-goal this round. |
| 2026-12-17 | Group recommendations remain a core product idea: full feature PRD now, built in the next round after the single-user loop works. Not in the prototype. | Owner choice (option B). |
| 2026-12-17 | Passport stays in v1, in its own feature PRD. Place names follow Olympic (IOC) usage, e.g. "Chinese Taipei", "Hong Kong, China"; exact list confirmed in the Passport PRD. | Owner values it; a neutral, internationally accepted naming rule avoids disrespecting any region. Also gives the WorldCuisines country check a product use. |
| 2026-12-17 | How the Picks Refreshed moment and other motion look is decided in DESIGN (Step 4), weighing "keep it intuitive" against "fewer custom animations". The PRD only requires that the change is clearly shown. | Separates what (PRD) from how (DESIGN). |
| 2026-12-17 | Development docs (PRD, feature PRDs, DESIGN, code docs) are written in English. | Owner instruction. |
| 2026-12-17 | Today recommends main dishes only, except at the Peckish hunger level, where snacks and small plates are eligible. Sides and desserts are never Today picks; Swipe may show any course. | Keeps the hunger levels meaningful while holding the main-dish rule everywhere else. Owner choice (A). |
| 2026-12-17 | v1 supports 13 dietary rules: the existing 10 (vegetarian, vegan, gluten, dairy, peanut, tree nut, sesame, fish, pork, halal) plus shellfish, egg and soy, completing the US big-9 allergens. "No raw fish" is a candidate for the next round. | Completes the big-9 allergens. Correction (2026-12-17): the legacy fish status already covered fish and shellfish, so the gain is that a shellfish-only allergy no longer hides all fish. Unlabelled = unknown = hidden, so the gap is safe while the pipeline fills it. Owner choice (B). |
| 2026-12-17 | Web stack pins: Next.js 16.5.3, React 19.3.1, TypeScript 5.9.3 (not 7.x: the Next 16.5 template targets ^5), ESLint 10.17.0, Vitest 5.1.2, Playwright 1.66.0 (Chromium, 390×844), @types/node 24.x; exact pins + committed lockfile. Tailwind v4 kept only because create-next-app includes it; whether to use it is decided in DESIGN (Step 4). | Latest stable on the day, reproducible builds. My call. |
| 2026-12-17 | CI: GitHub Actions `web` job (npm ci, lint, test, build, e2e) on PRs and pushes to main; actions pinned to major v7. `pipeline` job (pytest + dbt build) added in phase 2. | Same commands locally and in CI. My call. |
| 2026-12-17 | Pipeline phase 1 writes staging CSVs to git-ignored `data/staging/`; Postgres/dbt load is phase 2, practised on a local Postgres (Postgres.app) before syncing to Supabase. | No database yet when phase 1 was built; owner wants local Postgres practice first. |
| 2026-12-17 | Catalog path is configuration (`FH_CATALOG_CSV`, `FH_CATALOG_COUNTRIES_JSON`, `pipeline/config.toml`); the catalog is not copied into the repo; runs record its path and sha256. | Fixes the backup-folder issue without publishing the catalog (publishing is an open owner decision). |
| 2026-12-17 | Countries stored as ISO 3166 alpha-2; historic/sub-national names map to the modern country; contested or ambiguous ones stay unmapped and are reported; display names for HK/MO/TW follow Olympic usage. `pycountry` (pinned) provides the ISO table. | One key across sources; no silent guessing on contested places. My call. |
| 2026-12-17 | WorldCuisines alias parsing drops multi-key "record" dicts and junk keys; WC `text_description` is not carried into staging. | 205 generated junk aliases found; WC text licence unclear. My call. |
| 2026-12-17 | `analysis/` is a uv project (Python 3.12: numpy, pandas, scipy, scikit-learn, matplotlib; pytest). factor-analyzer rejected (broken with scikit-learn 1.10); scikit-learn FactorAnalysis with varimax used instead. | Needed for the 17-dim audit. My call. |
| 2026-12-17 | Rule for the model: no flavour dimension gets ranking weight until it passes the validation thresholds fixed in `research/2026-12-17-17-dim-audit.md` §7. | No independent re-labelling exists yet. Proposed; confirm with owner. |
| 2026-12-17 | Design reference screenshots stored at 1× (390 px wide). | Keeps the public repo small; enough for side-by-side checks. |
| 2026-12-17 | Feature PRDs 01–11 approved; all proposed defaults Q1–Q26 in `features/README.md` accepted as decisions (e.g. right swipe "Want to try"; ledger Loved / Want to try / Not for me; 5 heat levels + numbing; sign in before onboarding; identity tags from a fixed phrase list; `omit_on_request` shown only for vegetarian, vegan, no pork; no opt-in for unknown composition; model must beat the popular baseline by ≥ 0.05 NDCG@6). | Owner accepted all defaults. |

## Open (decide in the named step/session)
1. Which of the 17 flavour dimensions to keep (S2 audit).
2. Taste model: prototype heuristic vs Bayesian ordinal model (S6).
3. Dagster vs Airflow (default Dagster).
4. Whether to add new mains from external sources: ~600 from WorldCuisines, ~1,000–1,300 from Wikidata (S5). Also: make Wikidata the primary external source? (its overlap is 57% vs 28%).
5. 17-dim audit recommendations: serving_temp and bitter out of the vector; 5 dims to human check (decide after validation).
6. Picks Refreshed moment: option A / B / C from `design/prototype-audit.md` (Step 4).
7. Publish our catalog in the public repo, or keep it private and configured by path?
