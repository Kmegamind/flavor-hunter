# Sprint plan (Step 6)

| | |
|---|---|
| Status | Draft for owner review (2026-12-17) |
| Inputs | `docs/PRD.md`, `docs/features/01–11` (owner accepted the default answers Q1–Q26), `docs/decisions.md`, `docs/plans/terminal-kickoff-prompt.md` Step 6 |
| Backlog | [`backlog.yaml`](backlog.yaml) (one entry per GitHub issue) · coverage map [`coverage.md`](coverage.md) |
| Creating issues | `scripts/create_github_backlog.py` (dry run by default; see the end of this file) |

Six one-week sprints take the rebuild from today's state (web skeleton on Vercel, pipeline raw + staging with dbt, 17-dimension audit designed) to a v1 the owner launches to friends, with the data-science evaluation running alongside. A seventh milestone, **Later**, holds the group-recommendations epic (feature 10) and low-priority items.

## Overview

| Sprint | Week of | Theme | Issues | Size (S/M/L) | Effort (agent-days) | Longest in-sprint chain | Owner issues |
|---|---|---|---:|---|---:|---:|---|
| 1 | 2026-12-21 | Foundations | 14 | 3/7/4 | 16.5 | 3.5 d | B-001, B-002, B-003, B-005, B-013 |
| 2 | 2026-12-28 | Catalog in the database, accounts, UI kit | 20 | 4/12/4 | 22 | 5 d | B-021, B-028, B-033 |
| 3 | 2027-01-04 | Rankers and onboarding | 18 | 2/11/5 | 22 | 4.5 d | B-035, B-039 |
| 4 | 2027-01-11 | Today and Swipe | 20 | 3/15/2 | 20.5 | 4.5 d | B-053, B-071 |
| 5 | 2027-01-18 | Learning loop | 17 | 1/12/4 | 20.5 | 3.5 d | B-088 |
| 6 | 2027-01-25 | Recipes, account controls, studies, launch | 17 | 4/10/3 | 18 | 5 d | B-100, B-101, B-105 |
| Later | — | Group epic, Tableau, follow-ups | 4 | — | — | — | B-108, B-109 |
| **Total v1** | | | **106** | | **119.5** | | |

Sizes: **S** ≤ half a day, **M** ≤ 1 day, **L** ≤ 2 days of one agent's work; nothing bigger is planned. Effort is the sum of sizes; with 4–5 agents working in parallel a sprint fits in a week when its longest in-sprint dependency chain is ≤ 5 days, which holds for every sprint (the chain includes the half-day sprint-close issue). Week dates are suggestions; holidays may shift them.

## Already done (not planned again)

- Next.js 16 skeleton with Vitest, Playwright and CI; Vercel connected with preview deploys.
- Pipeline phase 1: fetch WorldCuisines + Wikidata with manifests, staging CSVs, data-quality report (153 tests).
- Pipeline phase 2: local Postgres migrations for the `raw` schema, transactional loader, dbt staging layer (73 tests), CI on Postgres 15 + pgvector.
- 17-dimension audit (analysis done; the LLM self-consistency and human annotation studies are designed, not run).
- Design audit: `docs/design/prototype-audit.md`, reference screenshots, measured tokens.

Not done, and planned here: DESIGN.md (Step 4), Supabase project, app-facing tables, auth, every screen, the taste engine, matching into the database, Dagster, the studies and the model comparison.

## Ordering principles

1. **Design and Supabase first.** DESIGN.md (B-001, B-002) and the Supabase project (B-003) are in Sprint 1 because the UI shell, sign-in and every user table depend on them.
2. **Safety before screens.** The shared eligibility function (B-012), personal limits (B-030), the 8,192 rule-set test (B-031), the single server entry point (B-042) and the synthetic-user suite (B-040) are all merged before any screen that shows dishes. Every dish-showing issue (onboarding favourites, dish card, Today, Swipe, rating tool) depends on them, directly or through its API issue.
3. **Catalog before engine before UI.** Marts pass error-severity gates and are published to Supabase in Sprint 2; rankers are built and tested in Sprint 3; screens use them from Sprint 4.
4. **Evaluation data needs time.** The evaluation plan is committed in Sprint 2 (before any rating exists), the rating tool goes live in Sprint 4, and the comparison runs in Sprint 6, giving about two weeks of collection.
5. **Restaurant layer and group picks stay out** (decisions.md, PRD §4). Feature 10 is one placeholder epic in Later.

## Rules for parallel agents

Several agents can work at once when their issues are in the same sprint, in the same or different **wave**, and neither depends on the other. Each issue lists the files it may touch and the issues it can run beside. When the backlog was generated, every pair of issues that can run at the same time was checked: none list the same file or folder.

| Shared file or folder | Only edited by | Everyone else |
|---|---|---|
| `apps/web/src/app/layout.tsx`, `globals.css`, `(tabs)/layout.tsx` | B-026 | renders inside the shell |
| `apps/web/src/ui/` (UI kit) | B-027 | adds components under `src/features/<feature>/` |
| `apps/web/package.json` + lockfile | B-004, B-005, B-022, B-029 (a chain, never parallel) | asks for a dependency in the PR; the coordinator adds it in a small chore PR |
| `.github/workflows/ci.yml` | B-004, B-005, B-053 | — |
| `pipeline/src/flavor_pipeline/cli.py` | B-006 → B-007 (S1), B-020 (S2), B-050 (S3) | adds dbt models only |
| `pipeline/pyproject.toml` | B-007, B-051, B-088 (different sprints) | — |
| `apps/web/src/engine/types.ts` | B-012 defines the full catalog contract | engine issues add types in their own folder |
| `docs/decisions.md`, `docs/build-log.md`, `docs/known-issues.md`, `supabase/README.md`, `CLAUDE.md` | the sprint-close issue of each sprint | write decisions and numbers in the PR description |

**Stub-first composition.** A page issue (Today, Swipe, My Taste, Settings, dish card) creates the page and an empty stub component for every slot (`features/eat-this/`, `features/card-menu/`, `features/swaps/`, `features/reasons/`, `features/bands/`, …). The slot's own issue then edits only its folder, so issues that share a screen do not share a file.

**Migrations.** Each issue adds its own file `supabase/migrations/<UTC timestamp>_<name>.sql` and never edits an existing one. Every user table follows the conventions from B-022: `user_id uuid references auth.users on delete cascade`, RLS with `auth.uid() = user_id` policies, and a table comment `fh:user_data reset=delete|keep` that Start over reads. The RLS and isolation tests discover tables automatically, so a new table without RLS fails CI.

**Branches and PRs.** One issue → one branch (`feat/<issue#>-<slug>`, `chore/…`, `docs/…`, `test/…`) → one PR. Failing test first; run the checks named in the issue and paste their output before asking for review. Agents never merge.

## Sprint 1 · Foundations (week of 2026-12-21)

**Goal.** Design spec written and confirmed, Supabase project live, the shared eligibility function exists, and the catalog's derived data (lexicon, matches, dietary derivations, numbing, places) is built in dbt.

14 issues, 16.5 agent-days; longest in-sprint chain 3.5 days (B-001 → B-002 → B-014).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-001 | docs(design): DESIGN.md part 1 — foundations (type, colour, spacing, components) | docs | L | — | yes |  |
| 1 | B-003 | chore(web): create the Supabase project and set keys in Vercel and GitHub | web | S | — | yes |  |
| 1 | B-006 | feat(data): versioned ingredient lexicon shared by pipeline, engine and recipe checker | data | M | — |  |  |
| 1 | B-010 | feat(data): place marts — stg_places, dim_place with Olympic overrides, region_priors | data | M | — |  |  |
| 1 | B-011 | chore(data): first live --refresh run and manifest comparison | data | S | — |  |  |
| 1 | B-012 | feat(model): shared eligibility function — 13 rule statuses, omit-on-request notes, custom dishes | model | L | — |  | yes |
| 1 | B-013 | research(model): LLM self-consistency study — 100 dishes × 3 runs plus a paraphrase run | model | L | — | yes |  |
| 2 | B-002 | docs(design): DESIGN.md part 2 — screens, states, motion and the Picks Refreshed option | docs | M | B-001 | yes |  |
| 2 | B-004 | feat(web): Supabase clients, env validation, server-only guard and CI secret scan | web | M | B-003 |  |  |
| 2 | B-007 | feat(data): external dish matching with tiers and Wikidata native-name candidates | data | L | B-006 |  |  |
| 2 | B-008 | feat(data): derived dietary statuses — shellfish, egg, soy from ingredients; implied statuses; legacy fish | data | M | B-006 |  | yes |
| 2 | B-009 | feat(data): numbing level and empty practicality fields with source and version | data | M | B-006 |  |  |
| 3 | B-005 | chore(web): local Supabase stack for development and CI, with seeded test users | web | M | B-004 | yes |  |
| 4 | B-014 | docs(sprints): close Sprint 1 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-001, B-003, B-006, B-010, B-011, B-012, B-013
- Wave 2: B-002, B-004, B-007, B-008, B-009
- Wave 3: B-005
- Wave 4: B-014

**Exit criteria**

- [ ] DESIGN.md parts 1 and 2 confirmed by the owner (Picks Refreshed option chosen)
- [ ] Supabase project exists; keys in Vercel and GitHub; preview deploy reads its URL
- [ ] Local Supabase stack runs in dev and CI
- [ ] `eligible()` passes its status tests; ingredient lexicon versioned and tested
- [ ] dbt builds `int_dish_external_matches`, `int_dietary_derived`, `int_dish_derived_attributes`, `dim_place`, `region_priors` on fixtures in CI
- [ ] LLM self-consistency results written up with α and CIs

**Dependency graph** (solid: inside the sprint; dashed: from an earlier sprint)

```mermaid
flowchart LR
  B001["B-001 DESIGN.md part 1 — foundations (type, colour… (L)"]
  B002["B-002 DESIGN.md part 2 — screens, states, motion and… (M)"]
  B003["B-003 create the Supabase project and set keys in Ve… (S)"]
  B004["B-004 Supabase clients, env validation, server-only… (M)"]
  B005["B-005 local Supabase stack for development and CI, w… (M)"]
  B006["B-006 versioned ingredient lexicon shared by pipelin… (M)"]
  B007["B-007 external dish matching with tiers and Wikidata… (L)"]
  B008["B-008 derived dietary statuses — shellfish, egg, soy… (M)"]
  B009["B-009 numbing level and empty practicality fields wi… (M)"]
  B010["B-010 place marts — stg_places, dim_place with Olymp… (M)"]
  B011["B-011 first live --refresh run and manifest comparison (S)"]
  B012["B-012 shared eligibility function — 13 rule statuses… (L)"]
  B013["B-013 LLM self-consistency study — 100 dishes × 3 ru… (L)"]
  B014["B-014 close Sprint 1 — retro, build log, decisions… (S)"]
  B001 --> B002
  B003 --> B004
  B004 --> B005
  B006 --> B007
  B006 --> B008
  B006 --> B009
  classDef ext fill:#eee,stroke:#999,color:#333
  %% B-014 (sprint close) depends on every issue above
```

## Sprint 2 · Catalog in the database, accounts, UI kit (week of 2026-12-28)

**Goal.** Gated marts published to Supabase, sign-in works, every user table is protected by tested RLS, the UI kit exists, and the taste profile engine replays signals.

20 issues, 22 agent-days; longest in-sprint chain 5 days (B-016 → B-019 → B-020 → B-021 → B-034).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-015 | feat(data): intermediate checks — country and course conflicts, near-duplicates, review queue | data | M | B-007 |  |  |
| 1 | B-016 | feat(data): dish marts — dim_dish, dish_dietary, dish_ingredients, dish_aliases, dish_external_refs | data | L | B-007, B-008, B-009, B-010 |  |  |
| 1 | B-022 | feat(web): profiles table, RLS conventions, migration RLS check and two-user isolation test | web | M | B-005 |  |  |
| 1 | B-030 | feat(model): eligibility personal limits — heat ceiling, numbing, skip terms, Not for me | model | M | B-012, B-006 |  |  |
| 1 | B-032 | feat(model): taste profile — region priors, favourites, heat seed, signal replay, snapshots | model | L | B-010, B-012 |  |  |
| 1 | B-033 | research(model): pre-register the model evaluation plan | model | S | — | yes |  |
| 2 | B-017 | test(data): error-severity quality gates and dietary logic tests | data | M | B-016 |  | yes |
| 2 | B-018 | feat(data): warn-severity checks, dq_summary mart and per-rule coverage report | data | M | B-016, B-015 |  | yes |
| 2 | B-019 | feat(data): migration — app catalog tables with read-only RLS | data | M | B-016, B-010, B-022 |  |  |
| 2 | B-023 | feat(web): app_events table, server logEvent helper and My Taste badge flag | web | S | B-022 |  |  |
| 2 | B-024 | feat(web): migration and repositories — onboarding, profile and signal tables | web | M | B-022 |  |  |
| 2 | B-025 | feat(web): migration — activity tables (Today sessions, swaps, Swipe, meal logs, stamps, feedback) | web | M | B-022 |  |  |
| 2 | B-029 | feat(web): AI server foundation — Anthropic client, session check, timeouts, schema validation, call log | web | M | B-004, B-022 |  |  |
| 2 | B-031 | test(model): exhaustive 8,192 rule-set eligibility test on fixture, synthetic and full catalogs | model | M | B-012, B-016 |  | yes |
| 3 | B-020 | feat(data): gated load from marts into the app tables | data | M | B-019, B-017 |  |  |
| 3 | B-026 | feat(web): design tokens, light and dark themes and the tab-bar app shell | web | M | B-002, B-023 |  |  |
| 4 | B-021 | chore(data): first catalog load into Supabase (owner approves the live change) | data | S | B-020, B-003 | yes |  |
| 4 | B-027 | feat(web): UI kit — list rows, segmented control, sheet, toast with Undo, buttons, states | web | L | B-026 |  |  |
| 4 | B-028 | feat(web): welcome screen and sign-in with Google and email link | web | L | B-026, B-005 | yes |  |
| 5 | B-034 | docs(sprints): close Sprint 2 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-015, B-016, B-022, B-030, B-032, B-033
- Wave 2: B-017, B-018, B-019, B-023, B-024, B-025, B-029, B-031
- Wave 3: B-020, B-026
- Wave 4: B-021, B-027, B-028
- Wave 5: B-034

**Exit criteria**

- [ ] `flavor-pipeline all` builds marts, error gates block a broken fixture, `publish` loads the app tables; catalog live in Supabase (owner-approved)
- [ ] Sign in with Google and email link works on a preview deploy
- [ ] RLS coverage and two-user isolation tests green in CI
- [ ] UI kit page passes axe; shell renders light and dark
- [ ] 8,192 rule-set test green on fixture and synthetic catalogs; full-catalog run clean locally
- [ ] Model evaluation plan committed before any rating exists

**Dependency graph** (solid: inside the sprint; dashed: from an earlier sprint)

```mermaid
flowchart LR
  B015["B-015 intermediate checks — country and course confl… (M)"]
  B016["B-016 dish marts — dim_dish, dish_dietary, dish_ingr… (L)"]
  B017["B-017 error-severity quality gates and dietary logic… (M)"]
  B018["B-018 warn-severity checks, dq_summary mart and per… (M)"]
  B019["B-019 migration — app catalog tables with read-only… (M)"]
  B020["B-020 gated load from marts into the app tables (M)"]
  B021["B-021 first catalog load into Supabase (owner approv… (S)"]
  B022["B-022 profiles table, RLS conventions, migration RLS… (M)"]
  B023["B-023 app_events table, server logEvent helper and M… (S)"]
  B024["B-024 migration and repositories — onboarding, profi… (M)"]
  B025["B-025 migration — activity tables (Today sessions, s… (M)"]
  B026["B-026 design tokens, light and dark themes and the t… (M)"]
  B027["B-027 UI kit — list rows, segmented control, sheet… (L)"]
  B028["B-028 welcome screen and sign-in with Google and ema… (L)"]
  B029["B-029 AI server foundation — Anthropic client, sessi… (M)"]
  B030["B-030 eligibility personal limits — heat ceiling, nu… (M)"]
  B031["B-031 exhaustive 8,192 rule-set eligibility test on… (M)"]
  B032["B-032 taste profile — region priors, favourites, hea… (L)"]
  B033["B-033 pre-register the model evaluation plan (S)"]
  B034["B-034 close Sprint 2 — retro, build log, decisions… (S)"]
  B007 -.-> B015
  B007 -.-> B016
  B008 -.-> B016
  B009 -.-> B016
  B010 -.-> B016
  B016 --> B017
  B016 --> B018
  B015 --> B018
  B016 --> B019
  B010 -.-> B019
  B022 --> B019
  B019 --> B020
  B017 --> B020
  B020 --> B021
  B003 -.-> B021
  B005 -.-> B022
  B022 --> B023
  B022 --> B024
  B022 --> B025
  B002 -.-> B026
  B023 --> B026
  B026 --> B027
  B026 --> B028
  B005 -.-> B028
  B004 -.-> B029
  B022 --> B029
  B012 -.-> B030
  B006 -.-> B030
  B012 -.-> B031
  B016 --> B031
  B010 -.-> B032
  B012 -.-> B032
  B002(["B-002 (Sprint 1)"])
  B008(["B-008 (Sprint 1)"])
  B012(["B-012 (Sprint 1)"])
  B006(["B-006 (Sprint 1)"])
  B007(["B-007 (Sprint 1)"])
  B009(["B-009 (Sprint 1)"])
  B010(["B-010 (Sprint 1)"])
  B004(["B-004 (Sprint 1)"])
  B005(["B-005 (Sprint 1)"])
  B003(["B-003 (Sprint 1)"])
  classDef ext fill:#eee,stroke:#999,color:#333
  class B002,B008,B012,B006,B007,B009,B010,B004,B005,B003 ext
  %% B-034 (sprint close) depends on every issue above
```

## Sprint 3 · Rankers and onboarding (week of 2027-01-04)

**Goal.** Today and Swipe rankers with the synthetic-user safety suite, the single server entry point for eligible dishes, onboarding steps 1–4, and a scheduled, reproducible pipeline under Dagster.

18 issues, 22 agent-days; longest in-sprint chain 4.5 days (B-036 → B-037 → B-040 → B-052).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-035 | feat(model): weighted-dimension list in engine_config from validation results | model | S | B-013, B-019 | yes |  |
| 1 | B-036 | feat(model): rankToday — 3 + 3 picks, course rules, hunger bias, no repeats, Taste of home | model | L | B-032, B-030 |  | yes |
| 1 | B-038 | feat(model): buildBatch and applyBatch for Swipe | model | L | B-032, B-030 |  | yes |
| 1 | B-039 | feat(model): comfort-band derivation and fixed templates for change lines and identity tags | model | M | B-032 | yes |  |
| 1 | B-041 | feat(web): server catalog snapshot for the engine, cached per engine_version | web | M | B-019, B-012 |  |  |
| 1 | B-044 | feat(web): dish and place search endpoints | web | M | B-019 |  |  |
| 1 | B-046 | feat(web): onboarding flow — progress, Back, per-step server save, resume, completion guard | web | M | B-027, B-028, B-024 |  |  |
| 1 | B-050 | feat(data): reproducible one-command run — byte-identical outputs and run report | data | M | B-020 |  |  |
| 2 | B-037 | feat(model): swap options and context tags | model | M | B-036 |  |  |
| 2 | B-042 | feat(web): one server entry point for eligible dishes on every surface | web | M | B-041, B-030, B-031 |  | yes |
| 2 | B-043 | feat(web): profile service — load user inputs, replay signals, store snapshots | web | M | B-032, B-024, B-041 |  |  |
| 2 | B-045 | feat(web): AI dish lookup for favourites — candidates, not found, provisional custom dish | web | M | B-044, B-029, B-024 |  | yes |
| 2 | B-047 | feat(web): onboarding step 1 — Where's home? | web | M | B-046, B-044 |  |  |
| 2 | B-049 | feat(web): onboarding steps 3–4 — rules, skips, heat and numbing controls | web | L | B-046, B-018 |  | yes |
| 2 | B-051 | feat(data): Dagster assets for every pipeline step | data | L | B-050 |  |  |
| 3 | B-040 | test(model): synthetic-user safety suite over seeded Today, swaps and Swipe | model | M | B-036, B-037, B-038 |  | yes |
| 3 | B-048 | feat(web): onboarding step 2 — your top 3 dishes with search and AI lookup | web | L | B-046, B-045, B-042 |  |  |
| 4 | B-052 | docs(sprints): close Sprint 3 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-035, B-036, B-038, B-039, B-041, B-044, B-046, B-050
- Wave 2: B-037, B-042, B-043, B-045, B-047, B-049, B-051
- Wave 3: B-040, B-048
- Wave 4: B-052

**Exit criteria**

- [ ] `rankToday`, swaps, tags, `buildBatch`/`applyBatch` merged; synthetic-user safety suite green
- [ ] `getEligibleDishes` is the only catalog path for surfaces (boundary test)
- [ ] A new user can complete onboarding steps 1–4 on a preview deploy (finish screen comes in Sprint 4)
- [ ] Two pipeline runs are byte-identical; Dagster graph materialises on fixtures; weekly workflow scheduled

**Dependency graph** (solid: inside the sprint; dashed: from an earlier sprint)

```mermaid
flowchart LR
  B035["B-035 weighted-dimension list in engine_config from… (S)"]
  B036["B-036 rankToday — 3 + 3 picks, course rules, hunger… (L)"]
  B037["B-037 swap options and context tags (M)"]
  B038["B-038 buildBatch and applyBatch for Swipe (L)"]
  B039["B-039 comfort-band derivation and fixed templates fo… (M)"]
  B040["B-040 synthetic-user safety suite over seeded Today… (M)"]
  B041["B-041 server catalog snapshot for the engine, cached… (M)"]
  B042["B-042 one server entry point for eligible dishes on… (M)"]
  B043["B-043 profile service — load user inputs, replay sig… (M)"]
  B044["B-044 dish and place search endpoints (M)"]
  B045["B-045 AI dish lookup for favourites — candidates, no… (M)"]
  B046["B-046 onboarding flow — progress, Back, per-step ser… (M)"]
  B047["B-047 onboarding step 1 — Where's home? (M)"]
  B048["B-048 onboarding step 2 — your top 3 dishes with sea… (L)"]
  B049["B-049 onboarding steps 3–4 — rules, skips, heat and… (L)"]
  B050["B-050 reproducible one-command run — byte-identical… (M)"]
  B051["B-051 Dagster assets for every pipeline step (L)"]
  B052["B-052 close Sprint 3 — retro, build log, decisions… (S)"]
  B013 -.-> B035
  B019 -.-> B035
  B032 -.-> B036
  B030 -.-> B036
  B036 --> B037
  B032 -.-> B038
  B030 -.-> B038
  B032 -.-> B039
  B036 --> B040
  B037 --> B040
  B038 --> B040
  B019 -.-> B041
  B012 -.-> B041
  B041 --> B042
  B030 -.-> B042
  B031 -.-> B042
  B032 -.-> B043
  B024 -.-> B043
  B041 --> B043
  B019 -.-> B044
  B044 --> B045
  B029 -.-> B045
  B024 -.-> B045
  B027 -.-> B046
  B028 -.-> B046
  B024 -.-> B046
  B046 --> B047
  B044 --> B047
  B046 --> B048
  B045 --> B048
  B042 --> B048
  B046 --> B049
  B018 -.-> B049
  B020 -.-> B050
  B050 --> B051
  B029(["B-029 (Sprint 2)"])
  B020(["B-020 (Sprint 2)"])
  B019(["B-019 (Sprint 2)"])
  B028(["B-028 (Sprint 2)"])
  B018(["B-018 (Sprint 2)"])
  B012(["B-012 (Sprint 1)"])
  B031(["B-031 (Sprint 2)"])
  B030(["B-030 (Sprint 2)"])
  B013(["B-013 (Sprint 1)"])
  B032(["B-032 (Sprint 2)"])
  B027(["B-027 (Sprint 2)"])
  B024(["B-024 (Sprint 2)"])
  classDef ext fill:#eee,stroke:#999,color:#333
  class B029,B020,B019,B028,B018,B012,B031,B030,B013,B032,B027,B024 ext
  %% B-052 (sprint close) depends on every issue above
```

## Sprint 4 · Today and Swipe (week of 2027-01-11)

**Goal.** The core loop works end to end for one user: onboarding reveal → Today picks with cards, toggle, Eat this and card menu → Swipe batches applied at 10; the rating study goes live.

20 issues, 20.5 agent-days; longest in-sprint chain 4.5 days (B-056 → B-065 → B-066 → B-072).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-053 | chore(data): weekly pipeline workflow and pipeline PR checks for all layers | data | M | B-051 | yes |  |
| 1 | B-054 | feat(web): onboarding finish — build profile, reveal with identity tags, land on Today | web | M | B-047, B-048, B-049, B-043, B-039 |  |  |
| 1 | B-055 | feat(web): Today picks API — build, persist per session, partial results | web | M | B-036, B-040, B-042, B-043, B-025 |  |  |
| 1 | B-056 | feat(web): dish card — origin, context tag, names, meta line, flavour rows | web | M | B-027, B-044, B-042 |  |  |
| 1 | B-061 | feat(web): meal logs, stamps and level on the server | web | M | B-025, B-010 |  |  |
| 1 | B-064 | feat(web): Swipe batch API — build, persist, resume, pending actions, undo, apply at 10 | web | M | B-038, B-040, B-042, B-043, B-025 |  |  |
| 1 | B-068 | feat(web): AI rate limits and shared / per-user cache | web | M | B-029 |  |  |
| 1 | B-069 | feat(web): rating study — study tables, consent screen and withdraw | web | M | B-022, B-026 |  |  |
| 2 | B-057 | feat(web): diet tags and safety notes on dish cards | web | M | B-056 |  | yes |
| 2 | B-058 | feat(web): Today screen — hunger control, Show my picks, placeholders and refresh | web | M | B-055, B-056 |  |  |
| 2 | B-065 | feat(web): Swipe card stack — gestures, buttons, keyboard and Reduce Motion | web | L | B-056, B-064 |  |  |
| 2 | B-067 | feat(web): re-check stored Today picks and Swipe cards against current rules on every read | web | S | B-055, B-064 |  | yes |
| 2 | B-070 | feat(web): rating study — onboarding answers and the 30-dish rating flow | web | L | B-069, B-047, B-048, B-049, B-042 |  |  |
| 3 | B-059 | feat(web): Today empty, no-home-dish and error states | web | M | B-058 |  | yes |
| 3 | B-060 | feat(web): Cook at home / Eat out toggle and Taste of home marker | web | M | B-058 |  |  |
| 3 | B-062 | feat(web): Eat this on Today — state, stamp toasts, Undo, level-up and badge | web | M | B-061, B-058 |  |  |
| 3 | B-063 | feat(web): Today card menu — Not for me, Too spicy, Too mild, Too heavy, Save for later, Share | web | M | B-058, B-024 |  |  |
| 3 | B-066 | feat(web): Swipe progress, Undo and states | web | M | B-065 |  | yes |
| 3 | B-071 | research(model): recruit 20–30 raters and run the rating study | model | S | B-070, B-033 | yes |  |
| 4 | B-072 | docs(sprints): close Sprint 4 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-053, B-054, B-055, B-056, B-061, B-064, B-068, B-069
- Wave 2: B-057, B-058, B-065, B-067, B-070
- Wave 3: B-059, B-060, B-062, B-063, B-066, B-071
- Wave 4: B-072

**Exit criteria**

- [ ] Onboarding ends on Today with real picks in ≤ 2 s on preview
- [ ] Eat this stamps and undoes correctly; card menu signals and Undo work
- [ ] A 10-card batch can be swiped by gesture, button and keyboard and is applied atomically
- [ ] Adding a rule removes violating picks and cards on the next read
- [ ] Rating study link live; owner has started recruiting

**Dependency graph** (solid: inside the sprint; dashed: from an earlier sprint)

```mermaid
flowchart LR
  B053["B-053 weekly pipeline workflow and pipeline PR check… (M)"]
  B054["B-054 onboarding finish — build profile, reveal with… (M)"]
  B055["B-055 Today picks API — build, persist per session… (M)"]
  B056["B-056 dish card — origin, context tag, names, meta l… (M)"]
  B057["B-057 diet tags and safety notes on dish cards (M)"]
  B058["B-058 Today screen — hunger control, Show my picks… (M)"]
  B059["B-059 Today empty, no-home-dish and error states (M)"]
  B060["B-060 Cook at home / Eat out toggle and Taste of hom… (M)"]
  B061["B-061 meal logs, stamps and level on the server (M)"]
  B062["B-062 Eat this on Today — state, stamp toasts, Undo… (M)"]
  B063["B-063 Today card menu — Not for me, Too spicy, Too m… (M)"]
  B064["B-064 Swipe batch API — build, persist, resume, pend… (M)"]
  B065["B-065 Swipe card stack — gestures, buttons, keyboard… (L)"]
  B066["B-066 Swipe progress, Undo and states (M)"]
  B067["B-067 re-check stored Today picks and Swipe cards ag… (S)"]
  B068["B-068 AI rate limits and shared / per-user cache (M)"]
  B069["B-069 rating study — study tables, consent screen an… (M)"]
  B070["B-070 rating study — onboarding answers and the 30-d… (L)"]
  B071["B-071 recruit 20–30 raters and run the rating study (S)"]
  B072["B-072 close Sprint 4 — retro, build log, decisions… (S)"]
  B051 -.-> B053
  B047 -.-> B054
  B048 -.-> B054
  B049 -.-> B054
  B043 -.-> B054
  B039 -.-> B054
  B036 -.-> B055
  B040 -.-> B055
  B042 -.-> B055
  B043 -.-> B055
  B025 -.-> B055
  B027 -.-> B056
  B044 -.-> B056
  B042 -.-> B056
  B056 --> B057
  B055 --> B058
  B056 --> B058
  B058 --> B059
  B058 --> B060
  B025 -.-> B061
  B010 -.-> B061
  B061 --> B062
  B058 --> B062
  B058 --> B063
  B024 -.-> B063
  B038 -.-> B064
  B040 -.-> B064
  B042 -.-> B064
  B043 -.-> B064
  B025 -.-> B064
  B056 --> B065
  B064 --> B065
  B065 --> B066
  B055 --> B067
  B064 --> B067
  B029 -.-> B068
  B022 -.-> B069
  B026 -.-> B069
  B069 --> B070
  B047 -.-> B070
  B048 -.-> B070
  B049 -.-> B070
  B042 -.-> B070
  B070 --> B071
  B033 -.-> B071
  B029(["B-029 (Sprint 2)"])
  B038(["B-038 (Sprint 3)"])
  B051(["B-051 (Sprint 3)"])
  B042(["B-042 (Sprint 3)"])
  B033(["B-033 (Sprint 2)"])
  B048(["B-048 (Sprint 3)"])
  B047(["B-047 (Sprint 3)"])
  B049(["B-049 (Sprint 3)"])
  B010(["B-010 (Sprint 1)"])
  B043(["B-043 (Sprint 3)"])
  B036(["B-036 (Sprint 3)"])
  B022(["B-022 (Sprint 2)"])
  B044(["B-044 (Sprint 3)"])
  B026(["B-026 (Sprint 2)"])
  B040(["B-040 (Sprint 3)"])
  B039(["B-039 (Sprint 3)"])
  B027(["B-027 (Sprint 2)"])
  B025(["B-025 (Sprint 2)"])
  B024(["B-024 (Sprint 2)"])
  classDef ext fill:#eee,stroke:#999,color:#333
  class B029,B038,B051,B042,B033,B048,B047,B049,B010,B043,B036,B022,B044,B026,B040,B039,B027,B025,B024 ext
  %% B-072 (sprint close) depends on every issue above
```

## Sprint 5 · Learning loop (week of 2027-01-18)

**Goal.** Picks Refreshed, feedback, Why this reasons, swaps, enrichment, My Taste (identity, bands, rules, ledger, Passport, Settings), the recipe checker, the evaluation harness and shellfish/egg/soy labels.

17 issues, 20.5 agent-days; longest in-sprint chain 3.5 days (B-079 → B-080 → B-089).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-073 | feat(web): Swipe detail sheet with "I'm eating this now" | web | M | B-065, B-062 |  |  |
| 1 | B-074 | feat(web): Picks Refreshed moment and My Taste badge | web | M | B-066, B-039 |  |  |
| 1 | B-075 | feat(web): Why this — template reasons, batched AI reasons, banned terms, Report this reason | web | L | B-058, B-068, B-063 |  |  |
| 1 | B-076 | feat(web): swaps on Today cards | web | M | B-058, B-037 |  |  |
| 1 | B-077 | feat(web): "How was it?" prompt — due logic, once only, expiry | web | M | B-061, B-027 |  |  |
| 1 | B-079 | feat(web): My Taste screen — identity card, share, badge clear, error state, dark mode | web | M | B-039, B-061, B-027, B-043 |  |  |
| 1 | B-085 | feat(model): recipe rule checker with the shared lexicon | model | M | B-006, B-030 |  | yes |
| 1 | B-086 | feat(model): evaluation harness — splits, NDCG@6, hit rate@3, bootstrap CIs, Wilcoxon + Holm | model | L | B-033 |  |  |
| 1 | B-087 | feat(web): rating tool annotation mode for the 40-dish study | web | M | B-069 |  |  |
| 1 | B-088 | feat(data): LLM labelling for shellfish, egg and soy with a human spot-check gate | data | L | B-017, B-008 | yes | yes |
| 2 | B-078 | feat(web): feedback answers — Loved, Fine, Not for me with reason chips and Undo | web | M | B-077, B-024 |  |  |
| 2 | B-080 | feat(web): comfort-zone bands, explainer and Show all flavors | web | L | B-079 |  |  |
| 2 | B-081 | feat(web): My rules — summary row and editing screen | web | M | B-049, B-079, B-067 |  |  |
| 2 | B-082 | feat(web): ledger — Loved, Want to try, Not for me lists | web | M | B-079, B-024 |  |  |
| 2 | B-083 | feat(web): Passport section and full Passport | web | M | B-079, B-061 |  |  |
| 2 | B-084 | feat(web): Settings — name, account and sign out | web | M | B-079, B-028 |  |  |
| 3 | B-089 | docs(sprints): close Sprint 5 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-073, B-074, B-075, B-076, B-077, B-079, B-085, B-086, B-087, B-088
- Wave 2: B-078, B-080, B-081, B-082, B-083, B-084
- Wave 3: B-089

**Exit criteria**

- [ ] Picks Refreshed shows within 1.5 s and sets the badge
- [ ] 'How was it?' appears after 1 h and feeds signals; Undo exact
- [ ] AI reasons replace templates without layout shift; banned terms filtered
- [ ] My Taste shows identity, bands, rules, ledger and Passport in light and dark
- [ ] Recipe checker flags 100 % of the fixture violations
- [ ] Evaluation harness runs end to end on synthetic data

**Dependency graph** (solid: inside the sprint; dashed: from an earlier sprint)

```mermaid
flowchart LR
  B073["B-073 Swipe detail sheet with 'I'm eating this now' (M)"]
  B074["B-074 Picks Refreshed moment and My Taste badge (M)"]
  B075["B-075 Why this — template reasons, batched AI reason… (L)"]
  B076["B-076 swaps on Today cards (M)"]
  B077["B-077 'How was it?' prompt — due logic, once only, e… (M)"]
  B078["B-078 feedback answers — Loved, Fine, Not for me wit… (M)"]
  B079["B-079 My Taste screen — identity card, share, badge… (M)"]
  B080["B-080 comfort-zone bands, explainer and Show all fla… (L)"]
  B081["B-081 My rules — summary row and editing screen (M)"]
  B082["B-082 ledger — Loved, Want to try, Not for me lists (M)"]
  B083["B-083 Passport section and full Passport (M)"]
  B084["B-084 Settings — name, account and sign out (M)"]
  B085["B-085 recipe rule checker with the shared lexicon (M)"]
  B086["B-086 evaluation harness — splits, NDCG@6, hit rate@… (L)"]
  B087["B-087 rating tool annotation mode for the 40-dish st… (M)"]
  B088["B-088 LLM labelling for shellfish, egg and soy with… (L)"]
  B089["B-089 close Sprint 5 — retro, build log, decisions… (S)"]
  B065 -.-> B073
  B062 -.-> B073
  B066 -.-> B074
  B039 -.-> B074
  B058 -.-> B075
  B068 -.-> B075
  B063 -.-> B075
  B058 -.-> B076
  B037 -.-> B076
  B061 -.-> B077
  B027 -.-> B077
  B077 --> B078
  B024 -.-> B078
  B039 -.-> B079
  B061 -.-> B079
  B027 -.-> B079
  B043 -.-> B079
  B079 --> B080
  B049 -.-> B081
  B079 --> B081
  B067 -.-> B081
  B079 --> B082
  B024 -.-> B082
  B079 --> B083
  B061 -.-> B083
  B079 --> B084
  B028 -.-> B084
  B006 -.-> B085
  B030 -.-> B085
  B033 -.-> B086
  B069 -.-> B087
  B017 -.-> B088
  B008 -.-> B088
  B068(["B-068 (Sprint 4)"])
  B028(["B-028 (Sprint 2)"])
  B063(["B-063 (Sprint 4)"])
  B008(["B-008 (Sprint 1)"])
  B062(["B-062 (Sprint 4)"])
  B033(["B-033 (Sprint 2)"])
  B017(["B-017 (Sprint 2)"])
  B006(["B-006 (Sprint 1)"])
  B030(["B-030 (Sprint 2)"])
  B049(["B-049 (Sprint 3)"])
  B043(["B-043 (Sprint 3)"])
  B067(["B-067 (Sprint 4)"])
  B061(["B-061 (Sprint 4)"])
  B069(["B-069 (Sprint 4)"])
  B037(["B-037 (Sprint 3)"])
  B065(["B-065 (Sprint 4)"])
  B066(["B-066 (Sprint 4)"])
  B039(["B-039 (Sprint 3)"])
  B058(["B-058 (Sprint 4)"])
  B027(["B-027 (Sprint 2)"])
  B024(["B-024 (Sprint 2)"])
  classDef ext fill:#eee,stroke:#999,color:#333
  class B068,B028,B063,B008,B062,B033,B017,B006,B030,B049,B043,B067,B061,B069,B037,B065,B066,B039,B058,B027,B024 ext
  %% B-089 (sprint close) depends on every issue above
```

## Sprint 6 · Recipes, account controls, studies, launch (week of 2027-01-25)

**Goal.** Recipes with rule checks, Start over and Delete account, privacy page, main-flow and accessibility tests, metric views, the two studies analysed, and the app launched to friends.

17 issues, 18 agent-days; longest in-sprint chain 5 days (B-092 → B-093 → B-103 → B-105 → B-106).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-090 | feat(web): AI enrichment — native names and neutral descriptions | web | M | B-068, B-064, B-016 |  |  |
| 1 | B-091 | feat(model): region-only and popular baseline rankers plus offline scoring export | model | M | B-036, B-032, B-070 |  |  |
| 1 | B-092 | feat(web): recipe generation endpoint with rule check, one regeneration and blocked state | web | M | B-085, B-068 |  | yes |
| 1 | B-096 | feat(web): privacy page | web | S | B-026 |  |  |
| 1 | B-097 | feat(web): Start over — confirm, server reset, back to onboarding | web | M | B-084 |  |  |
| 1 | B-099 | feat(data): study export with random study ids and no free text | data | S | B-070 |  |  |
| 1 | B-100 | research(model): human annotation study — 40 dishes × 3–5 raters, α and ρ, pre-registered consequences | model | L | B-087 | yes |  |
| 1 | B-102 | test(web): Playwright main flow and second-device consistency | web | M | B-054, B-062, B-074, B-083, B-079, B-078 |  |  |
| 1 | B-104 | feat(data): product metric views M1–M9 over app_events | data | M | B-023 |  |  |
| 2 | B-093 | feat(web): Recipe screen — placeholders, servings, ticks, states, allergen reminder, Eat this | web | L | B-092, B-062 |  | yes |
| 2 | B-098 | feat(web): Delete account — confirm, one server operation, retries, alert | web | L | B-097 |  |  |
| 2 | B-101 | research(model): run the model comparison and apply the pre-registered decision | model | M | B-091, B-086, B-099, B-071 | yes |  |
| 3 | B-094 | feat(web): recipe adjustments — free text and chips, re-check, refuse rule-breaking changes | web | M | B-093 |  | yes |
| 3 | B-095 | feat(web): ledger row actions — Cook, Remove, Eat this on Want to try, Undo Not for me | web | M | B-082, B-062, B-093 |  |  |
| 3 | B-103 | test(web): accessibility pass — keyboard, names, contrast, Reduce Motion | web | M | B-059, B-066, B-079, B-093 |  |  |
| 4 | B-105 | chore(web): launch to friends | web | S | B-102, B-098, B-096, B-103 | yes |  |
| 5 | B-106 | docs(sprints): close Sprint 6 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-090, B-091, B-092, B-096, B-097, B-099, B-100, B-102, B-104
- Wave 2: B-093, B-098, B-101
- Wave 3: B-094, B-095, B-103
- Wave 4: B-105
- Wave 5: B-106

**Exit criteria**

- [ ] Recipe screen never shows a violating recipe (tests); adjustments re-checked
- [ ] Start over and Delete account leave zero rows (DB tests)
- [ ] Main flow and two-device Playwright specs green in CI; axe clean
- [ ] Model comparison and human annotation write-ups committed (or reported as a pilot if the sample is short)
- [ ] Owner has launched to friends

**Dependency graph** (solid: inside the sprint; dashed: from an earlier sprint)

```mermaid
flowchart LR
  B090["B-090 AI enrichment — native names and neutral descr… (M)"]
  B091["B-091 region-only and popular baseline rankers plus… (M)"]
  B092["B-092 recipe generation endpoint with rule check, on… (M)"]
  B093["B-093 Recipe screen — placeholders, servings, ticks… (L)"]
  B094["B-094 recipe adjustments — free text and chips, re-c… (M)"]
  B095["B-095 ledger row actions — Cook, Remove, Eat this on… (M)"]
  B096["B-096 privacy page (S)"]
  B097["B-097 Start over — confirm, server reset, back to on… (M)"]
  B098["B-098 Delete account — confirm, one server operation… (L)"]
  B099["B-099 study export with random study ids and no free… (S)"]
  B100["B-100 human annotation study — 40 dishes × 3–5 rater… (L)"]
  B101["B-101 run the model comparison and apply the pre-reg… (M)"]
  B102["B-102 Playwright main flow and second-device consist… (M)"]
  B103["B-103 accessibility pass — keyboard, names, contrast… (M)"]
  B104["B-104 product metric views M1–M9 over app_events (M)"]
  B105["B-105 launch to friends (S)"]
  B106["B-106 close Sprint 6 — retro, build log, decisions… (S)"]
  B068 -.-> B090
  B064 -.-> B090
  B016 -.-> B090
  B036 -.-> B091
  B032 -.-> B091
  B070 -.-> B091
  B085 -.-> B092
  B068 -.-> B092
  B092 --> B093
  B062 -.-> B093
  B093 --> B094
  B082 -.-> B095
  B062 -.-> B095
  B093 --> B095
  B026 -.-> B096
  B084 -.-> B097
  B097 --> B098
  B070 -.-> B099
  B087 -.-> B100
  B091 --> B101
  B086 -.-> B101
  B099 --> B101
  B071 -.-> B101
  B054 -.-> B102
  B062 -.-> B102
  B074 -.-> B102
  B083 -.-> B102
  B079 -.-> B102
  B078 -.-> B102
  B059 -.-> B103
  B066 -.-> B103
  B079 -.-> B103
  B093 --> B103
  B023 -.-> B104
  B102 --> B105
  B098 --> B105
  B096 --> B105
  B103 --> B105
  B068(["B-068 (Sprint 4)"])
  B087(["B-087 (Sprint 5)"])
  B016(["B-016 (Sprint 2)"])
  B062(["B-062 (Sprint 4)"])
  B086(["B-086 (Sprint 5)"])
  B023(["B-023 (Sprint 2)"])
  B078(["B-078 (Sprint 5)"])
  B082(["B-082 (Sprint 5)"])
  B079(["B-079 (Sprint 5)"])
  B054(["B-054 (Sprint 4)"])
  B083(["B-083 (Sprint 5)"])
  B032(["B-032 (Sprint 2)"])
  B036(["B-036 (Sprint 3)"])
  B070(["B-070 (Sprint 4)"])
  B085(["B-085 (Sprint 5)"])
  B071(["B-071 (Sprint 4)"])
  B074(["B-074 (Sprint 5)"])
  B084(["B-084 (Sprint 5)"])
  B026(["B-026 (Sprint 2)"])
  B064(["B-064 (Sprint 4)"])
  B066(["B-066 (Sprint 4)"])
  B059(["B-059 (Sprint 4)"])
  classDef ext fill:#eee,stroke:#999,color:#333
  class B068,B087,B016,B062,B086,B023,B078,B082,B079,B054,B083,B032,B036,B070,B085,B071,B074,B084,B026,B064,B066,B059 ext
  %% B-106 (sprint close) depends on every issue above
```

## Later (not scheduled)

| Id | Title | Owner |
|---|---|---|
| B-107 | feat(web): group recommendations (epic placeholder for the next round) |  |
| B-108 | feat(data): Tableau Public dashboard — data quality, coverage, model comparison | yes |
| B-109 | feat(data): relabel the fish rule without shellfish | yes |
| B-110 | chore(data): move overlap analysis scripts to the uv project and staging inputs |  |

B-107 carries all 17 acceptance criteria of feature 10 and must be split into sprint-sized issues before the next round starts. The Tableau dashboard moved here from the kickoff suggestion because feature 11 lists dashboards as a later wave.

## Critical path

Longest chain of dependent issues by effort (each issue can start only after the previous one is merged):

B-006 (M) → B-007 (L) → B-016 (L) → B-019 (M) → B-041 (M) → B-042 (M) → B-056 (M) → B-065 (L) → B-066 (M) → B-074 (M) → B-102 (M) → B-105 (S) → B-106 (S)

That is 15 agent-days of strictly sequential work spread over the six weeks:

- B-006 · Sprint 1 · feat(data): versioned ingredient lexicon shared by pipeline, engine and recipe checker
- B-007 · Sprint 1 · feat(data): external dish matching with tiers and Wikidata native-name candidates
- B-016 · Sprint 2 · feat(data): dish marts — dim_dish, dish_dietary, dish_ingredients, dish_aliases, dish_external_refs
- B-019 · Sprint 2 · feat(data): migration — app catalog tables with read-only RLS
- B-041 · Sprint 3 · feat(web): server catalog snapshot for the engine, cached per engine_version
- B-042 · Sprint 3 · feat(web): one server entry point for eligible dishes on every surface
- B-056 · Sprint 4 · feat(web): dish card — origin, context tag, names, meta line, flavour rows
- B-065 · Sprint 4 · feat(web): Swipe card stack — gestures, buttons, keyboard and Reduce Motion
- B-066 · Sprint 4 · feat(web): Swipe progress, Undo and states
- B-074 · Sprint 5 · feat(web): Picks Refreshed moment and My Taste badge
- B-102 · Sprint 6 · test(web): Playwright main flow and second-device consistency
- B-105 · Sprint 6 · chore(web): launch to friends
- B-106 · Sprint 6 · docs(sprints): close Sprint 6 — retro, build log, decisions, migration table

The second chain to watch is the evaluation chain, which is gated by people rather than code: B-013 (Sprint 1) → B-035 (owner decides the dimension list, Sprint 3) → B-070 → B-071 (raters, Sprint 4) → about two weeks of collection → B-099 + B-091 + B-086 → B-101 (Sprint 6). If recruitment is slow, the comparison is reported as a pilot (the plan's 'inconclusive' path) rather than delayed.

## What the owner must do

| Id | Sprint | What |
|---|---|---|
| B-001 | Sprint 1 | Review and confirm DESIGN.md part 1 (Step 4 stop). |
| B-002 | Sprint 1 | Choose the Picks Refreshed option A/B/C; confirm part 2. |
| B-003 | Sprint 1 | Create the Supabase project; set key names in Vercel (Preview + Production) and GitHub secrets. |
| B-005 | Sprint 1 | Install Docker Desktop or OrbStack once (local Supabase stack). |
| B-013 | Sprint 1 | Provide the Anthropic API key and approve the study budget. |
| B-021 | Sprint 2 | Approve the first change to the live database. |
| B-028 | Sprint 2 | Create the Google OAuth client; set redirect URLs and the email template in Supabase. |
| B-033 | Sprint 2 | Approve the evaluation plan and MUI before any rating is collected. |
| B-035 | Sprint 3 | Decide which dimensions carry ranking weight (open decision 1). |
| B-039 | Sprint 3 | Review the fixed identity-tag phrase list once (Q7). |
| B-053 | Sprint 4 | Add Actions secrets; decide how CI reads the private catalog (open decision 8). |
| B-071 | Sprint 4 | Recruit 20–30 raters and share the study link. |
| B-088 | Sprint 5 | Spot-check 100 stratified mains per rule (300 rows). |
| B-100 | Sprint 6 | Recruit 3–5 annotators per dish for the 40-dish study. |
| B-101 | Sprint 6 | Sign off which ranker ships. |
| B-105 | Sprint 6 | Production smoke test on a phone; invite friends. |
| B-108 | Later | Create a Tableau Public account (Later). |
| B-109 | Later | Spot-check the fish relabel (Later). |

Open decisions that block nothing today but must be answered by the sprint named: Dagster vs Airflow (default Dagster, before B-051); publish the catalog or keep it private (before B-053); add new mains from external sources (not in v1).

## Risks

| Risk | Effect | Mitigation |
|---|---|---|
| Holiday weeks (Sprints 1–2 fall on 21 Dec – 3 Jan) | Owner tasks wait | Owner tasks are small and listed up front; agent work does not wait on them except DESIGN.md confirmation and the Supabase project |
| DESIGN.md confirmation slips | Sprint 2 shell and UI kit start late | Data and model lanes in Sprint 2 do not depend on it; B-026 can start on day 3 |
| Shellfish, egg, soy stay `unknown` for most dishes | Users with those rules see few picks | Intended (unknown hides); onboarding footnote; labelling in Sprint 5 with a spot-check gate |
| Too few raters | Model comparison inconclusive | Pre-registered inconclusive path; report as a pilot |
| Private catalog vs CI | Full-catalog safety test cannot run on every PR | Fixture + synthetic exhaustive tests on every PR; full catalog weekly and before releases (see coverage.md) |
| Practicality fields empty | Quicker swap, Cook time meta and Eat out availability hidden | Built and tested with fixtures; shown when labelled |

## Creating the GitHub issues

Run only after the owner approves this plan. The script is idempotent (it skips labels, milestones and issues whose title already exists) and only prints what it would do unless `--apply` is given.

```bash
# dry run (default): reads GitHub, writes nothing
uv run --no-project --with pyyaml python scripts/create_github_backlog.py
# no network at all
uv run --no-project --with pyyaml python scripts/create_github_backlog.py --offline
# create labels, milestones and issues, then rewrite B-ids in bodies as #numbers
uv run --no-project --with pyyaml python scripts/create_github_backlog.py --apply
```
