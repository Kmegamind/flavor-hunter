# Flavor Hunter rebuild master plan (2026-12-17, pending approval)

> Translated from the Chinese original, 2026-12-17.

## 1. Why rebuild
The old version left a rich design, a single-file prototype and 2,237 LLM-labelled dishes. But it has several problems:
- No trustworthy external data source
- Neither the data nor the taste model has been validated with real people
- The model exists only as a design, not as code
- The PRD is only a v1 draft

This rebuild has two goals, both of which must hold:
1. **Product**: a mobile web app that friends can actually use (first in Next.js with an iOS-native look; once all tests pass, a native version in SwiftUI).
2. **Portfolio**: use the same project to demonstrate **Data Engineer** skills (re-runnable pipeline + dbt + scheduling + CI) and **Data Scientist** skills (dimension validation, annotation agreement α, model comparison against baselines, formal statistical tests).

All old material is in `../_backup_2026-12-17/`, for reference only; it is **no longer treated as the answer key**.

## 2. Goals / non-goals / anti-goals
- **Goals**:
  - Our own dish catalog is the master data; external sources (WorldCuisines, Wikidata) are a reference layer: attach external IDs and aliases, run country/type consistency checks, supply expansion candidates; our schema and human checks sit on top
  - The taste model is written as code, and real-people data proves it beats a popular-dishes baseline (or honestly shows that it does not)
  - Simplified design, back to an iOS-native style
  - One master PRD plus one PRD per feature
- **Non-goals** (not in this round): native SwiftUI app, restaurant/delivery integration, multiple languages, monetisation
- **Anti-goals** (counts as failure even if it runs):
  - Dietary restrictions violated (target violation rate 0)
  - The pipeline can only be run once, by hand
  - Statistical conclusions without confidence intervals
  - Piling on tools to collect résumé keywords (no Kafka, no Spark)
  - Interviewee personal information or secrets in the public repo

## 3. Tech stack (my decision; you can overrule it)
| Layer | Choice | Reason |
|---|---|---|
| App | Next.js (App Router) + TypeScript, deployed on Vercel, mobile layout, iOS look | Decided |
| Backend | Supabase: Auth (email + Google), Postgres + pgvector, RLS on every user table | Decided |
| LLM | DeepSeek API (changed from Anthropic on 2026-12-17) called only from server-side route handlers; key stored in Vercel environment variables | Decided |
| Data pipeline | Python 3.12 + uv, for fetching, matching, labelling, validation | Shared by DS/DE |
| Data transformation | **dbt-core + dbt-postgres**, three layers raw → staging → marts, every model with tests | Core of the DE pitch |
| Scheduling | **Dagster** (official dbt integration; the asset lineage graph is itself a showcase); a weekly scheduled run via GitHub Actions | Lighter than Airflow, maintainable by one person; "knows Dagster" is equally recognised in interviews. Can switch if the Airflow keyword is wanted |
| CI | GitHub Actions: every PR runs lint, unit tests, `dbt build` (including tests) | |
| Analysis | Python notebooks (pandas, scipy/statsmodels, krippendorff); results written to `docs/research/` | DS pitch |
| Testing | Vitest (engine and logic) + Playwright (key user flows) + dbt tests + pytest | |
| Visualisation | Tableau Public (done last, reads exported marts data) | Low priority |

**Repository**: public `Kmegamind/flavor-hunter`, monorepo layout:
```
flavor-hunter/
  CLAUDE.md            Project memory: tech stack, rules, document priority
  docs/
    PRD.md             Master PRD
    features/*.md      One PRD per feature
    DESIGN.md          Visual and interaction spec (simplified, iOS style)
    decisions.md       Decision log
    plans/  research/  specs/
  apps/web/            Next.js
  pipeline/            Python fetching and labelling, dbt project, Dagster definitions
  analysis/            Notebooks and statistics scripts
  supabase/migrations/ All database changes
  data/                Small seed data; external/ holds raw external data
```

## 4. Does the PRD need more work? Yes, and it comes first
Right now there is only the hw2 v1 draft. Problems:
- Conflicts with design.md: the platform is described inconsistently; the decision-time target is 1 minute in one and 45 seconds in the other; the group recommendation feature disappeared from design.md
- Swipe, Passport, My Taste and Taste of home are not in the PRD at all
- No data or model requirements: data quality thresholds, allergen violation rate of 0, model validation criteria

CLAUDE.md, DESIGN.md, the data schema and feature development all depend on the PRD's feature list, so **the PRD is the first gate**.

**PRD structure**:
- Master PRD: problem, users, interview evidence, goals and metrics, scope, feature map, non-functional requirements, data and model requirements, risks
- Feature PRDs: one file each, same template, covering user stories, acceptance criteria, data dependencies, analytics metrics, open questions. Initial list below, to be confirmed with you in the PRD session:
  1. Onboarding and taste initialisation
  2. Today recommendations (3 cook-at-home + 3 eat-out, with the Taste of home guarantee)
  3. Swipe discovery (profile updated after every batch of 10 cards)
  4. Feedback and learning (Loved / Fine / Not for me, feedback tags, "Eat this")
  5. My Taste (profile, ledger, Passport)
  6. Dietary rules and safety (strict exclusion; dishes with unknown ingredients hidden by default)
  7. AI dish lookup and recipes (server-side calls; recipes re-checked against dietary rules after generation)
  8. Accounts and data privacy
  9. Group recommendations (previously Should-level: decide in the PRD whether to keep or cut)
  10. **Data and model** (internal feature: data sources, labelling thresholds, validation criteria)

## 5. Phases and session split
Each session is a separate conversation. At the start of a session, write its own small plan with `superpowers:writing-plans`, then execute with TDD or subagents; before finishing, check with `superpowers:verification-before-completion`.

### Wave 0: in progress
- **S0 · WorldCuisines overlap check** ✅ Done. Report: `docs/research/2026-12-17-worldcuisines-overlap.md`.
  - Conclusion: 623 of 2,237 dishes (27.8%) match; only 23% of mains. Exact-name matches were 100% correct in a manual spot check.
  - WorldCuisines has no flavour data, so it cannot validate the 17 dimensions; its data page also states no licence.
  - Decision: **do not use it as the master data source**; use it as the first external reference source (spot checks of country, type and aliases on about 620 dishes). Side findings: 20 country disagreements and about 4 groups of duplicate dishes inside our catalog, handed to S5.

### Wave 1: run in parallel as soon as the plan is approved (no dependencies between them)
- **S1 · PRD rewrite**. Skill: `superpowers:brainstorming` (needs dialogue with you to make decisions).
  - Inputs: the PRD draft in the backup, User Stories, interview notes (**read locally only, never put in the public repo**), design.md section 17, research documents.
  - Outputs: `docs/PRD.md` and `docs/features/*.md`; decisions on conflicts go into `docs/decisions.md`.
  - **This session needs the most input from you.**
- **S2 · 17-dimension statistical audit (DS)**. Skill: `dataviz`.
  - Using the existing 2,237 rows: distributions, correlation matrix, factor analysis/PCA, redundant dimensions, per-dimension discriminability.
  - Then design an LLM self-consistency experiment (label the same dishes 3 times and compute α) and a small human annotation plan (40 dishes × 3–5 people).
  - Output: `docs/research/17-dim-audit.md`, with recommendations on which dimensions to keep, merge or drop; **you make the final decision**.
- **S3 · Design spec**. Skill: `design-from-prototype`.
  - Audit the prototype's animations and components and list what to cut; simplify according to the iOS Human Interface Guidelines (system font, standard navigation bar and tab bar, standard sheets, few custom animations).
  - Output: `docs/DESIGN.md`. The feature list follows the old design.md for now and is aligned again once S1 is final.

### Wave 2: after S1's feature list is settled
- **S4 · Repo skeleton + first deploy** (the original Phase 1, in this session or a new one). Skill: `scaffolding-project-repo`.
  - Contents: monorepo directories, `CLAUDE.md` (rewritten for the new stack), `.env.example`, GitHub Actions CI, issue templates, and putting the PRD and DESIGN into the repo.
  - Deploy a Next.js Hello page to Vercel (you need to click through the Vercel authorisation in the browser).
  - Break each feature PRD into GitHub issues.
- **S5 · Data pipeline (DE)**. Depends on S0's conclusions; until S2 delivers its dimension conclusions, dimensions are kept configurable.
  - Flow: our dish catalog (master) plus WorldCuisines and Wikidata (reference sources) → raw layer → entity matching (formalise S0's `analysis/worldcuisines_overlap/match.py`, attach external IDs and aliases) → country/type consistency checks (the 20 conflicts S0 found) → LLM labelling of the 17 dimensions and ingredient structure → validation (dietary conflicts, CHECK rules) → deduplication (near_duplicates) → recalibration → load into Supabase.
  - dbt with staging and marts layers, with tests; Dagster orchestration; GitHub Actions for scheduled runs plus CI. All database changes go through `supabase/migrations`.
  - Outputs: a complete dish table and regional priors online, `dbt build` all green, and the pipeline re-runnable from scratch with one command.

### Wave 3
- **S6 · Taste model + evaluation (DS)**. Depends on S2, S5.
  - First choose the model: the prototype's heuristic rules vs the Bayesian ordinal model from the research doc, compared on the same data.
  - Write it as code. I lean towards **writing the engine only once, in TypeScript**, used by the app, plus a command-line tool that outputs rankings for Python to evaluate, so we avoid maintaining two implementations. If the Bayesian model wins, reconsider using Python.
  - Human data: build a small rating tool and ask 20–30 people to rate about 30 dishes each; also annotate 40 dishes and compute Krippendorff's α.
  - Comparison: full model vs region-only vs popular-dishes baseline. Use NDCG@k or hit rate on a held-out set, with bootstrap confidence intervals and paired tests, and **write the decision rule in advance**.
  - Output: `docs/research/model-evaluation.md`.
- **S7 · App feature development**. Depends on S1, S3, S4, S5; S6's engine is plugged in once its interface is settled. Skill: `shipping-backlog-issues`, one PR per issue.
  - Order: Auth and user data tables (RLS) → Onboarding → Today → Swipe → Feedback → My Taste → server-side AI features (rate limiting, fallback on errors).
  - Playwright covers the main flow: sign up → initialise taste → swipe 10 cards → see Today.

### Wave 4
- **S8 · Launch to friends**: PR preview deployments, analytics (matching the PRD metrics), privacy notice, feedback button.
- **S9 · Tableau dashboard**: data quality, coverage, model comparison results.
- Later: native SwiftUI version (separate project).

### Dependency overview
```
S0 ─┐
S1 ─┼─► S4 ─► S7 ─► S8
S2 ─┼─► S5 ─► S6 ─┘     S9
S3 ─┘
```
Rule for avoiding file conflicts: at any one time each session writes only to the directories it owns (S1 writes `docs/PRD.md` and `docs/features/`; S2 writes `analysis/` and `docs/research/`; S3 writes `docs/DESIGN.md`). There is no git repository before S4, so Wave 1 sessions **do not touch git at all**; S4 commits everything together.

## 6. Still open, for you to decide (in the corresponding session)
1. Whether to keep or how to adjust the 17 dimensions (S2 provides evidence, you decide)
2. Which taste model to use (S6)
3. Keep or cut group recommendations; whether Swipe and Passport are in the MVP (S1)
4. Dagster or Airflow for scheduling (default Dagster)
5. Where to recruit human raters and how many (S6, default 20–30 friends and interviewees)
6. Wikidata (CC0) as the second reference source: S0's conclusions support adding it, done in S5; whether to expand the catalog with WorldCuisines' ~600 "main-like" new dishes is also decided in S5

## 7. Common definition of "done" for every session
- Outputs are in the agreed location, with real numbers, no "should work"
- Where there are tests, run them and paste the results
- Decisions are written to `docs/decisions.md` (date, decision, reason)
- Summarise for you in plain language
