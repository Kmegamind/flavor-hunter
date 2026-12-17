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
| 2026-12-17 | v1 supports 13 dietary rules: the existing 10 (vegetarian, vegan, gluten, dairy, peanut, tree nut, sesame, fish, pork, halal) plus shellfish, egg and soy, completing the US big-9 allergens. "No raw fish" is a candidate for the next round. | The catalog had no shellfish/egg/soy status, so a "no seafood" user would still see shrimp. Unlabelled = unknown = hidden, so the gap is safe while the pipeline fills it. Owner choice (B). |

## Open (decide in the named step/session)
1. Which of the 17 flavour dimensions to keep (S2 audit).
2. Taste model: prototype heuristic vs Bayesian ordinal model (S6).
3. Dagster vs Airflow (default Dagster).
4. Whether to add ~600 main-like WC dishes to the catalog (S5).
