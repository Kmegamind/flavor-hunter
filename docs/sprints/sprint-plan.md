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
| 1 | 2026-12-21 | Foundations | 13 | 4/6/3 | 14 | 3.5 d | B-001, B-002, B-004, B-012 |
| 2 | 2026-12-28 | Catalog in the database, accounts, UI kit | 20 | 4/12/4 | 22 | 5 d | B-020, B-027, B-032 |
| 3 | 2027-01-04 | Rankers and onboarding | 18 | 2/11/5 | 22 | 4.5 d | B-034, B-038 |
| 4 | 2027-01-11 | Today and Swipe | 20 | 3/15/2 | 20.5 | 4.5 d | B-052, B-070 |
| 5 | 2027-01-18 | Learning loop | 17 | 1/12/4 | 20.5 | 3.5 d | B-087 |
| 6 | 2027-01-25 | Recipes, account controls, studies, launch | 17 | 4/10/3 | 18 | 5 d | B-099, B-100, B-104 |
| Later | — | Group epic, Tableau, follow-ups | 5 | — | — | — | B-107, B-108, B-110 |
| **Total v1** | | | **105** | | **117** | | |

Sizes: **S** ≤ half a day, **M** ≤ 1 day, **L** ≤ 2 days of one agent's work; nothing bigger is planned. Effort is the sum of sizes; with 4–5 agents working in parallel a sprint fits in a week when its longest in-sprint dependency chain is ≤ 5 days, which holds for every sprint (the chain includes the half-day sprint-close issue). Week dates are suggestions; holidays may shift them.

## Already done (not planned again)

- Next.js 16 skeleton with Vitest, Playwright and CI; Vercel connected with preview deploys.
- Pipeline phase 1: fetch WorldCuisines + Wikidata with manifests, staging CSVs, data-quality report (153 tests).
- Pipeline phase 2: local Postgres migrations for the `raw` schema, transactional loader, dbt staging layer (73 tests), CI on Postgres 15 + pgvector.
- 17-dimension audit (analysis done; the LLM self-consistency and human annotation studies are designed, not run).
- Design audit: `docs/design/prototype-audit.md`, reference screenshots, measured tokens.

Not done, and planned here: DESIGN.md (Step 4), Supabase project, app-facing tables, auth, every screen, the taste engine, matching into the database, Dagster, the studies and the model comparison.

## Ordering principles

1. **Design and Supabase first.** DESIGN.md (written on branch `docs/design-md`; owner review and merge tracked by B-001) and the Supabase project (B-002) are in Sprint 1 because the UI shell, sign-in and every user table depend on them.
2. **Safety before screens.** The shared eligibility function (B-011), personal limits (B-029), the 8,192 rule-set test (B-030), the single server entry point (B-041) and the synthetic-user suite (B-039) are all merged before any screen that shows dishes. Every dish-showing issue (onboarding favourites, dish card, Today, Swipe, rating tool) depends on them, directly or through its API issue.
3. **Catalog before engine before UI.** Marts pass error-severity gates and are published to Supabase in Sprint 2; rankers are built and tested in Sprint 3; screens use them from Sprint 4.
4. **Evaluation data needs time.** The evaluation plan is committed in Sprint 2 (before any rating exists), the rating tool goes live in Sprint 4, and the comparison runs in Sprint 6, giving about two weeks of collection.
5. **Restaurant layer and group picks stay out** (decisions.md, PRD §4). Feature 10 is one placeholder epic in Later.

## Rules for parallel agents

Several agents can work at once when their issues are in the same sprint, in the same or different **wave**, and neither depends on the other. Each issue lists the files it may touch and the issues it can run beside. When the backlog was generated, every pair of issues that can run at the same time was checked: none list the same file or folder.

| Shared file or folder | Only edited by | Everyone else |
|---|---|---|
| `apps/web/src/app/layout.tsx`, `globals.css`, `(tabs)/layout.tsx` | B-025 | renders inside the shell |
| `apps/web/src/ui/` (UI kit) | B-026 | adds components under `src/features/<feature>/` |
| `apps/web/package.json` + lockfile | B-003, B-004, B-021, B-028 (a chain, never parallel) | asks for a dependency in the PR; the coordinator adds it in a small chore PR |
| `.github/workflows/ci.yml` | B-003, B-004, B-052 | — |
| `pipeline/src/flavor_pipeline/cli.py` | B-005 → B-006 (S1), B-019 (S2), B-049 (S3) | adds dbt models only |
| `pipeline/pyproject.toml` | B-006, B-050, B-087 (different sprints) | — |
| `apps/web/src/engine/types.ts` | B-011 defines the full catalog contract | engine issues add types in their own folder |
| `docs/decisions.md`, `docs/build-log.md`, `docs/known-issues.md`, `supabase/README.md`, `CLAUDE.md` | the sprint-close issue of each sprint | write decisions and numbers in the PR description |

**Stub-first composition.** A page issue (Today, Swipe, My Taste, Settings, dish card) creates the page and an empty stub component for every slot (`features/eat-this/`, `features/card-menu/`, `features/swaps/`, `features/reasons/`, `features/bands/`, …). The slot's own issue then edits only its folder, so issues that share a screen do not share a file.

**Migrations.** Each issue adds its own file `supabase/migrations/<UTC timestamp>_<name>.sql` and never edits an existing one. Every user table follows the conventions from B-021: `user_id uuid references auth.users on delete cascade`, RLS with `auth.uid() = user_id` policies, and a table comment `fh:user_data reset=delete|keep` that Start over reads. The RLS and isolation tests discover tables automatically, so a new table without RLS fails CI.

**Branches and PRs.** One issue → one branch (`feat/<issue#>-<slug>`, `chore/…`, `docs/…`, `test/…`) → one PR. Failing test first; run the checks named in the issue and paste their output before asking for review. Agents never merge.

## Sprint 1 · Foundations (week of 2026-12-21)

**Goal.** Design spec written and confirmed, Supabase project live, the shared eligibility function exists, and the catalog's derived data (lexicon, matches, dietary derivations, numbing, places) is built in dbt.

13 issues, 14 agent-days; longest in-sprint chain 3.5 days (B-005 → B-006 → B-013).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-001 | docs(design): owner reviews and merges the DESIGN.md PR (branch docs/design-md) | docs | S | — | yes |  |
| 1 | B-002 | chore(web): create the Supabase project and set keys in Vercel and GitHub | web | S | — | yes |  |
| 1 | B-005 | feat(data): versioned ingredient lexicon shared by pipeline, engine and recipe checker | data | M | — |  |  |
| 1 | B-009 | feat(data): place marts — stg_places, dim_place with name overrides, region_priors | data | M | — |  |  |
| 1 | B-010 | chore(data): first live --refresh run and manifest comparison | data | S | — |  |  |
| 1 | B-011 | feat(model): shared eligibility function — 13 rule statuses, omit-on-request notes, custom dishes | model | L | — |  | yes |
| 1 | B-012 | research(model): LLM self-consistency study — 100 dishes × 3 runs plus a paraphrase run | model | L | — | yes |  |
| 2 | B-003 | feat(web): Supabase clients, env validation, server-only guard and CI secret scan | web | M | B-002 |  |  |
| 2 | B-006 | feat(data): external dish matching with tiers and Wikidata native-name candidates | data | L | B-005 |  |  |
| 2 | B-007 | feat(data): derived dietary statuses — shellfish, egg, soy from ingredients; implied statuses; legacy fish | data | M | B-005 |  | yes |
| 2 | B-008 | feat(data): numbing level and empty practicality fields with source and version | data | M | B-005 |  |  |
| 3 | B-004 | chore(web): local Supabase stack for development and CI, with seeded test users | web | M | B-003 | yes |  |
| 4 | B-013 | docs(sprints): close Sprint 1 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-001, B-002, B-005, B-009, B-010, B-011, B-012
- Wave 2: B-003, B-006, B-007, B-008
- Wave 3: B-004
- Wave 4: B-013

**Exit criteria**

- [ ] DESIGN.md PR (branch docs/design-md) reviewed by the owner and merged; Picks Refreshed option A and Tailwind `@theme` tokens specified
- [ ] Supabase project exists; keys in Vercel and GitHub; preview deploy reads its URL
- [ ] Local Supabase stack runs in dev and CI
- [ ] `eligible()` passes its status tests; ingredient lexicon versioned and tested
- [ ] dbt builds `int_dish_external_matches`, `int_dietary_derived`, `int_dish_derived_attributes`, `dim_place`, `region_priors` on fixtures in CI
- [ ] LLM self-consistency results written up with α and CIs

**Dependency graph** (solid: inside the sprint; dashed: from an earlier sprint)

```mermaid
flowchart LR
  B001["B-001 owner reviews and merges the DESIGN.md PR (bra… (S)"]
  B002["B-002 create the Supabase project and set keys in Ve… (S)"]
  B003["B-003 Supabase clients, env validation, server-only… (M)"]
  B004["B-004 local Supabase stack for development and CI, w… (M)"]
  B005["B-005 versioned ingredient lexicon shared by pipelin… (M)"]
  B006["B-006 external dish matching with tiers and Wikidata… (L)"]
  B007["B-007 derived dietary statuses — shellfish, egg, soy… (M)"]
  B008["B-008 numbing level and empty practicality fields wi… (M)"]
  B009["B-009 place marts — stg_places, dim_place with Olymp… (M)"]
  B010["B-010 first live --refresh run and manifest comparison (S)"]
  B011["B-011 shared eligibility function — 13 rule statuses… (L)"]
  B012["B-012 LLM self-consistency study — 100 dishes × 3 ru… (L)"]
  B013["B-013 close Sprint 1 — retro, build log, decisions… (S)"]
  B002 --> B003
  B003 --> B004
  B005 --> B006
  B005 --> B007
  B005 --> B008
  classDef ext fill:#eee,stroke:#999,color:#333
  %% B-013 (sprint close) depends on every issue above
```

## Sprint 2 · Catalog in the database, accounts, UI kit (week of 2026-12-28)

**Goal.** Gated marts published to Supabase, sign-in works, every user table is protected by tested RLS, the UI kit exists, and the taste profile engine replays signals.

20 issues, 22 agent-days; longest in-sprint chain 5 days (B-015 → B-018 → B-019 → B-020 → B-033).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-014 | feat(data): intermediate checks — country and course conflicts, near-duplicates, review queue | data | M | B-006 |  |  |
| 1 | B-015 | feat(data): dish marts — dim_dish, dish_dietary, dish_ingredients, dish_aliases, dish_external_refs | data | L | B-006, B-007, B-008, B-009 |  |  |
| 1 | B-021 | feat(web): profiles table, RLS conventions, migration RLS check and two-user isolation test | web | M | B-004 |  |  |
| 1 | B-029 | feat(model): eligibility personal limits — heat ceiling, numbing, skip terms, Not for me | model | M | B-011, B-005 |  |  |
| 1 | B-031 | feat(model): taste profile — region priors, favourites, heat seed, signal replay, snapshots | model | L | B-009, B-011 |  |  |
| 1 | B-032 | research(model): pre-register the model evaluation plan | model | S | — | yes |  |
| 2 | B-016 | test(data): error-severity quality gates and dietary logic tests | data | M | B-015 |  | yes |
| 2 | B-017 | feat(data): warn-severity checks, dq_summary mart and per-rule coverage report | data | M | B-015, B-014 |  | yes |
| 2 | B-018 | feat(data): migration — app catalog tables with read-only RLS | data | M | B-015, B-009, B-021 |  |  |
| 2 | B-022 | feat(web): app_events table, server logEvent helper and My Taste badge flag | web | S | B-021 |  |  |
| 2 | B-023 | feat(web): migration and repositories — onboarding, profile and signal tables | web | M | B-021 |  |  |
| 2 | B-024 | feat(web): migration — activity tables (Today sessions, swaps, Swipe, meal logs, stamps, feedback) | web | M | B-021 |  |  |
| 2 | B-028 | feat(web): AI server foundation — Anthropic client, session check, timeouts, schema validation, call log | web | M | B-003, B-021 |  |  |
| 2 | B-030 | test(model): exhaustive 8,192 rule-set eligibility test on the published catalog in CI | model | M | B-011, B-015 |  | yes |
| 3 | B-019 | feat(data): gated load from marts into the app tables | data | M | B-018, B-016 |  |  |
| 3 | B-025 | feat(web): design tokens, light and dark themes and the tab-bar app shell | web | M | B-001, B-022 |  |  |
| 4 | B-020 | chore(data): first catalog load into Supabase (owner approves the live change) | data | S | B-019, B-002 | yes |  |
| 4 | B-026 | feat(web): UI kit — list rows, segmented control, sheet, toast with Undo, buttons, states | web | L | B-025 |  |  |
| 4 | B-027 | feat(web): welcome screen and sign-in with Google and email link | web | L | B-025, B-004 | yes |  |
| 5 | B-033 | docs(sprints): close Sprint 2 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-014, B-015, B-021, B-029, B-031, B-032
- Wave 2: B-016, B-017, B-018, B-022, B-023, B-024, B-028, B-030
- Wave 3: B-019, B-025
- Wave 4: B-020, B-026, B-027
- Wave 5: B-033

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
  B014["B-014 intermediate checks — country and course confl… (M)"]
  B015["B-015 dish marts — dim_dish, dish_dietary, dish_ingr… (L)"]
  B016["B-016 error-severity quality gates and dietary logic… (M)"]
  B017["B-017 warn-severity checks, dq_summary mart and per… (M)"]
  B018["B-018 migration — app catalog tables with read-only… (M)"]
  B019["B-019 gated load from marts into the app tables (M)"]
  B020["B-020 first catalog load into Supabase (owner approv… (S)"]
  B021["B-021 profiles table, RLS conventions, migration RLS… (M)"]
  B022["B-022 app_events table, server logEvent helper and M… (S)"]
  B023["B-023 migration and repositories — onboarding, profi… (M)"]
  B024["B-024 migration — activity tables (Today sessions, s… (M)"]
  B025["B-025 design tokens, light and dark themes and the t… (M)"]
  B026["B-026 UI kit — list rows, segmented control, sheet… (L)"]
  B027["B-027 welcome screen and sign-in with Google and ema… (L)"]
  B028["B-028 AI server foundation — Anthropic client, sessi… (M)"]
  B029["B-029 eligibility personal limits — heat ceiling, nu… (M)"]
  B030["B-030 exhaustive 8,192 rule-set eligibility test on… (M)"]
  B031["B-031 taste profile — region priors, favourites, hea… (L)"]
  B032["B-032 pre-register the model evaluation plan (S)"]
  B033["B-033 close Sprint 2 — retro, build log, decisions… (S)"]
  B006 -.-> B014
  B006 -.-> B015
  B007 -.-> B015
  B008 -.-> B015
  B009 -.-> B015
  B015 --> B016
  B015 --> B017
  B014 --> B017
  B015 --> B018
  B009 -.-> B018
  B021 --> B018
  B018 --> B019
  B016 --> B019
  B019 --> B020
  B002 -.-> B020
  B004 -.-> B021
  B021 --> B022
  B021 --> B023
  B021 --> B024
  B001 -.-> B025
  B022 --> B025
  B025 --> B026
  B025 --> B027
  B004 -.-> B027
  B003 -.-> B028
  B021 --> B028
  B011 -.-> B029
  B005 -.-> B029
  B011 -.-> B030
  B015 --> B030
  B009 -.-> B031
  B011 -.-> B031
  B001(["B-001 (Sprint 1)"])
  B007(["B-007 (Sprint 1)"])
  B011(["B-011 (Sprint 1)"])
  B005(["B-005 (Sprint 1)"])
  B006(["B-006 (Sprint 1)"])
  B008(["B-008 (Sprint 1)"])
  B009(["B-009 (Sprint 1)"])
  B003(["B-003 (Sprint 1)"])
  B004(["B-004 (Sprint 1)"])
  B002(["B-002 (Sprint 1)"])
  classDef ext fill:#eee,stroke:#999,color:#333
  class B001,B007,B011,B005,B006,B008,B009,B003,B004,B002 ext
  %% B-033 (sprint close) depends on every issue above
```

## Sprint 3 · Rankers and onboarding (week of 2027-01-04)

**Goal.** Today and Swipe rankers with the synthetic-user safety suite, the single server entry point for eligible dishes, onboarding steps 1–4, and a scheduled, reproducible pipeline under Dagster.

18 issues, 22 agent-days; longest in-sprint chain 4.5 days (B-035 → B-036 → B-039 → B-051).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-034 | feat(model): weighted-dimension list in engine_config from validation results | model | S | B-012, B-018 | yes |  |
| 1 | B-035 | feat(model): rankToday — 3 + 3 picks, course rules, hunger bias, no repeats, Taste of home | model | L | B-031, B-029 |  | yes |
| 1 | B-037 | feat(model): buildBatch and applyBatch for Swipe | model | L | B-031, B-029 |  | yes |
| 1 | B-038 | feat(model): comfort-band derivation and fixed templates for change lines and identity tags | model | M | B-031 | yes |  |
| 1 | B-040 | feat(web): server catalog snapshot for the engine, cached per engine_version | web | M | B-018, B-011 |  |  |
| 1 | B-043 | feat(web): dish and place search endpoints | web | M | B-018 |  |  |
| 1 | B-045 | feat(web): onboarding flow — progress, Back, per-step server save, resume, completion guard | web | M | B-026, B-027, B-023 |  |  |
| 1 | B-049 | feat(data): reproducible one-command run — byte-identical outputs and run report | data | M | B-019 |  |  |
| 2 | B-036 | feat(model): swap options and context tags | model | M | B-035 |  |  |
| 2 | B-041 | feat(web): one server entry point for eligible dishes on every surface | web | M | B-040, B-029, B-030 |  | yes |
| 2 | B-042 | feat(web): profile service — load user inputs, replay signals, store snapshots | web | M | B-031, B-023, B-040 |  |  |
| 2 | B-044 | feat(web): AI dish lookup for favourites — candidates, not found, provisional custom dish | web | M | B-043, B-028, B-023 |  | yes |
| 2 | B-046 | feat(web): onboarding step 1 — Where's home? | web | M | B-045, B-043 |  |  |
| 2 | B-048 | feat(web): onboarding steps 3–4 — rules, skips, heat and numbing controls | web | L | B-045, B-017 |  | yes |
| 2 | B-050 | feat(data): Dagster assets for every pipeline step | data | L | B-049 |  |  |
| 3 | B-039 | test(model): synthetic-user safety suite over seeded Today, swaps and Swipe | model | M | B-035, B-036, B-037 |  | yes |
| 3 | B-047 | feat(web): onboarding step 2 — your top 3 dishes with search and AI lookup | web | L | B-045, B-044, B-041 |  |  |
| 4 | B-051 | docs(sprints): close Sprint 3 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-034, B-035, B-037, B-038, B-040, B-043, B-045, B-049
- Wave 2: B-036, B-041, B-042, B-044, B-046, B-048, B-050
- Wave 3: B-039, B-047
- Wave 4: B-051

**Exit criteria**

- [ ] `rankToday`, swaps, tags, `buildBatch`/`applyBatch` merged; synthetic-user safety suite green
- [ ] `getEligibleDishes` is the only catalog path for surfaces (boundary test)
- [ ] A new user can complete onboarding steps 1–4 on a preview deploy (finish screen comes in Sprint 4)
- [ ] Two pipeline runs are byte-identical; Dagster graph materialises on fixtures; weekly workflow scheduled

**Dependency graph** (solid: inside the sprint; dashed: from an earlier sprint)

```mermaid
flowchart LR
  B034["B-034 weighted-dimension list in engine_config from… (S)"]
  B035["B-035 rankToday — 3 + 3 picks, course rules, hunger… (L)"]
  B036["B-036 swap options and context tags (M)"]
  B037["B-037 buildBatch and applyBatch for Swipe (L)"]
  B038["B-038 comfort-band derivation and fixed templates fo… (M)"]
  B039["B-039 synthetic-user safety suite over seeded Today… (M)"]
  B040["B-040 server catalog snapshot for the engine, cached… (M)"]
  B041["B-041 one server entry point for eligible dishes on… (M)"]
  B042["B-042 profile service — load user inputs, replay sig… (M)"]
  B043["B-043 dish and place search endpoints (M)"]
  B044["B-044 AI dish lookup for favourites — candidates, no… (M)"]
  B045["B-045 onboarding flow — progress, Back, per-step ser… (M)"]
  B046["B-046 onboarding step 1 — Where's home? (M)"]
  B047["B-047 onboarding step 2 — your top 3 dishes with sea… (L)"]
  B048["B-048 onboarding steps 3–4 — rules, skips, heat and… (L)"]
  B049["B-049 reproducible one-command run — byte-identical… (M)"]
  B050["B-050 Dagster assets for every pipeline step (L)"]
  B051["B-051 close Sprint 3 — retro, build log, decisions… (S)"]
  B012 -.-> B034
  B018 -.-> B034
  B031 -.-> B035
  B029 -.-> B035
  B035 --> B036
  B031 -.-> B037
  B029 -.-> B037
  B031 -.-> B038
  B035 --> B039
  B036 --> B039
  B037 --> B039
  B018 -.-> B040
  B011 -.-> B040
  B040 --> B041
  B029 -.-> B041
  B030 -.-> B041
  B031 -.-> B042
  B023 -.-> B042
  B040 --> B042
  B018 -.-> B043
  B043 --> B044
  B028 -.-> B044
  B023 -.-> B044
  B026 -.-> B045
  B027 -.-> B045
  B023 -.-> B045
  B045 --> B046
  B043 --> B046
  B045 --> B047
  B044 --> B047
  B041 --> B047
  B045 --> B048
  B017 -.-> B048
  B019 -.-> B049
  B049 --> B050
  B028(["B-028 (Sprint 2)"])
  B019(["B-019 (Sprint 2)"])
  B018(["B-018 (Sprint 2)"])
  B027(["B-027 (Sprint 2)"])
  B017(["B-017 (Sprint 2)"])
  B011(["B-011 (Sprint 1)"])
  B030(["B-030 (Sprint 2)"])
  B029(["B-029 (Sprint 2)"])
  B012(["B-012 (Sprint 1)"])
  B031(["B-031 (Sprint 2)"])
  B026(["B-026 (Sprint 2)"])
  B023(["B-023 (Sprint 2)"])
  classDef ext fill:#eee,stroke:#999,color:#333
  class B028,B019,B018,B027,B017,B011,B030,B029,B012,B031,B026,B023 ext
  %% B-051 (sprint close) depends on every issue above
```

## Sprint 4 · Today and Swipe (week of 2027-01-11)

**Goal.** The core loop works end to end for one user: onboarding reveal → Today picks with cards, toggle, Eat this and card menu → Swipe batches applied at 10; the rating study goes live.

20 issues, 20.5 agent-days; longest in-sprint chain 4.5 days (B-055 → B-064 → B-065 → B-071).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-052 | chore(data): weekly pipeline workflow and pipeline PR checks for all layers | data | M | B-050 | yes |  |
| 1 | B-053 | feat(web): onboarding finish — build profile, reveal with identity tags, land on Today | web | M | B-046, B-047, B-048, B-042, B-038 |  |  |
| 1 | B-054 | feat(web): Today picks API — build, persist per session, partial results | web | M | B-035, B-039, B-041, B-042, B-024 |  |  |
| 1 | B-055 | feat(web): dish card — origin, context tag, names, meta line, flavour rows | web | M | B-026, B-043, B-041 |  |  |
| 1 | B-060 | feat(web): meal logs, stamps and level on the server | web | M | B-024, B-009 |  |  |
| 1 | B-063 | feat(web): Swipe batch API — build, persist, resume, pending actions, undo, apply at 10 | web | M | B-037, B-039, B-041, B-042, B-024 |  |  |
| 1 | B-067 | feat(web): AI rate limits and shared / per-user cache | web | M | B-028 |  |  |
| 1 | B-068 | feat(web): rating study — study tables, consent screen and withdraw | web | M | B-021, B-025 |  |  |
| 2 | B-056 | feat(web): diet tags and safety notes on dish cards | web | M | B-055 |  | yes |
| 2 | B-057 | feat(web): Today screen — hunger control, Show my picks, placeholders and refresh | web | M | B-054, B-055 |  |  |
| 2 | B-064 | feat(web): Swipe card stack — gestures, buttons, keyboard and Reduce Motion | web | L | B-055, B-063 |  |  |
| 2 | B-066 | feat(web): re-check stored Today picks and Swipe cards against current rules on every read | web | S | B-054, B-063 |  | yes |
| 2 | B-069 | feat(web): rating study — onboarding answers and the 30-dish rating flow | web | L | B-068, B-046, B-047, B-048, B-041 |  |  |
| 3 | B-058 | feat(web): Today empty, no-home-dish and error states | web | M | B-057 |  | yes |
| 3 | B-059 | feat(web): Cook at home / Eat out toggle and Taste of home marker | web | M | B-057 |  |  |
| 3 | B-061 | feat(web): Eat this on Today — state, stamp toasts, Undo, level-up and badge | web | M | B-060, B-057 |  |  |
| 3 | B-062 | feat(web): Today card menu — Not for me, Too spicy, Too mild, Too heavy, Save for later, Share | web | M | B-057, B-023 |  |  |
| 3 | B-065 | feat(web): Swipe progress, Undo and states | web | M | B-064 |  | yes |
| 3 | B-070 | research(model): recruit 20–30 raters and run the rating study | model | S | B-069, B-032 | yes |  |
| 4 | B-071 | docs(sprints): close Sprint 4 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-052, B-053, B-054, B-055, B-060, B-063, B-067, B-068
- Wave 2: B-056, B-057, B-064, B-066, B-069
- Wave 3: B-058, B-059, B-061, B-062, B-065, B-070
- Wave 4: B-071

**Exit criteria**

- [ ] Onboarding ends on Today with real picks in ≤ 2 s on preview
- [ ] Eat this stamps and undoes correctly; card menu signals and Undo work
- [ ] A 10-card batch can be swiped by gesture, button and keyboard and is applied atomically
- [ ] Adding a rule removes violating picks and cards on the next read
- [ ] Rating study link live; owner has started recruiting

**Dependency graph** (solid: inside the sprint; dashed: from an earlier sprint)

```mermaid
flowchart LR
  B052["B-052 weekly pipeline workflow and pipeline PR check… (M)"]
  B053["B-053 onboarding finish — build profile, reveal with… (M)"]
  B054["B-054 Today picks API — build, persist per session… (M)"]
  B055["B-055 dish card — origin, context tag, names, meta l… (M)"]
  B056["B-056 diet tags and safety notes on dish cards (M)"]
  B057["B-057 Today screen — hunger control, Show my picks… (M)"]
  B058["B-058 Today empty, no-home-dish and error states (M)"]
  B059["B-059 Cook at home / Eat out toggle and Taste of hom… (M)"]
  B060["B-060 meal logs, stamps and level on the server (M)"]
  B061["B-061 Eat this on Today — state, stamp toasts, Undo… (M)"]
  B062["B-062 Today card menu — Not for me, Too spicy, Too m… (M)"]
  B063["B-063 Swipe batch API — build, persist, resume, pend… (M)"]
  B064["B-064 Swipe card stack — gestures, buttons, keyboard… (L)"]
  B065["B-065 Swipe progress, Undo and states (M)"]
  B066["B-066 re-check stored Today picks and Swipe cards ag… (S)"]
  B067["B-067 AI rate limits and shared / per-user cache (M)"]
  B068["B-068 rating study — study tables, consent screen an… (M)"]
  B069["B-069 rating study — onboarding answers and the 30-d… (L)"]
  B070["B-070 recruit 20–30 raters and run the rating study (S)"]
  B071["B-071 close Sprint 4 — retro, build log, decisions… (S)"]
  B050 -.-> B052
  B046 -.-> B053
  B047 -.-> B053
  B048 -.-> B053
  B042 -.-> B053
  B038 -.-> B053
  B035 -.-> B054
  B039 -.-> B054
  B041 -.-> B054
  B042 -.-> B054
  B024 -.-> B054
  B026 -.-> B055
  B043 -.-> B055
  B041 -.-> B055
  B055 --> B056
  B054 --> B057
  B055 --> B057
  B057 --> B058
  B057 --> B059
  B024 -.-> B060
  B009 -.-> B060
  B060 --> B061
  B057 --> B061
  B057 --> B062
  B023 -.-> B062
  B037 -.-> B063
  B039 -.-> B063
  B041 -.-> B063
  B042 -.-> B063
  B024 -.-> B063
  B055 --> B064
  B063 --> B064
  B064 --> B065
  B054 --> B066
  B063 --> B066
  B028 -.-> B067
  B021 -.-> B068
  B025 -.-> B068
  B068 --> B069
  B046 -.-> B069
  B047 -.-> B069
  B048 -.-> B069
  B041 -.-> B069
  B069 --> B070
  B032 -.-> B070
  B028(["B-028 (Sprint 2)"])
  B037(["B-037 (Sprint 3)"])
  B050(["B-050 (Sprint 3)"])
  B041(["B-041 (Sprint 3)"])
  B032(["B-032 (Sprint 2)"])
  B047(["B-047 (Sprint 3)"])
  B046(["B-046 (Sprint 3)"])
  B048(["B-048 (Sprint 3)"])
  B009(["B-009 (Sprint 1)"])
  B042(["B-042 (Sprint 3)"])
  B035(["B-035 (Sprint 3)"])
  B021(["B-021 (Sprint 2)"])
  B043(["B-043 (Sprint 3)"])
  B025(["B-025 (Sprint 2)"])
  B039(["B-039 (Sprint 3)"])
  B038(["B-038 (Sprint 3)"])
  B026(["B-026 (Sprint 2)"])
  B024(["B-024 (Sprint 2)"])
  B023(["B-023 (Sprint 2)"])
  classDef ext fill:#eee,stroke:#999,color:#333
  class B028,B037,B050,B041,B032,B047,B046,B048,B009,B042,B035,B021,B043,B025,B039,B038,B026,B024,B023 ext
  %% B-071 (sprint close) depends on every issue above
```

## Sprint 5 · Learning loop (week of 2027-01-18)

**Goal.** Picks Refreshed, feedback, Why this reasons, swaps, enrichment, My Taste (identity, bands, rules, ledger, Passport, Settings), the recipe checker, the evaluation harness and shellfish/egg/soy labels.

17 issues, 20.5 agent-days; longest in-sprint chain 3.5 days (B-078 → B-079 → B-088).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-072 | feat(web): Swipe detail sheet with "I'm eating this now" | web | M | B-064, B-061 |  |  |
| 1 | B-073 | feat(web): Picks Refreshed sheet (option A) and My Taste badge | web | M | B-065, B-038 |  |  |
| 1 | B-074 | feat(web): Why this — template reasons, batched AI reasons, banned terms, Report this reason | web | L | B-057, B-067, B-062 |  |  |
| 1 | B-075 | feat(web): swaps on Today cards | web | M | B-057, B-036 |  |  |
| 1 | B-076 | feat(web): "How was it?" prompt — due logic, once only, expiry | web | M | B-060, B-026 |  |  |
| 1 | B-078 | feat(web): My Taste screen — identity card, share, badge clear, error state, dark mode | web | M | B-038, B-060, B-026, B-042 |  |  |
| 1 | B-084 | feat(model): recipe rule checker with the shared lexicon | model | M | B-005, B-029 |  | yes |
| 1 | B-085 | feat(model): evaluation harness — splits, NDCG@6, hit rate@3, bootstrap CIs, Wilcoxon + Holm | model | L | B-032 |  |  |
| 1 | B-086 | feat(web): rating tool annotation mode for the 40-dish study | web | M | B-068 |  |  |
| 1 | B-087 | feat(data): LLM labelling for shellfish, egg and soy with a human spot-check gate | data | L | B-016, B-007 | yes | yes |
| 2 | B-077 | feat(web): feedback answers — Loved, Fine, Not for me with reason chips and Undo | web | M | B-076, B-023 |  |  |
| 2 | B-079 | feat(web): comfort-zone bands, explainer and Show all flavors | web | L | B-078 |  |  |
| 2 | B-080 | feat(web): My rules — summary row and editing screen | web | M | B-048, B-078, B-066 |  |  |
| 2 | B-081 | feat(web): ledger — Loved, Want to try, Not for me lists | web | M | B-078, B-023 |  |  |
| 2 | B-082 | feat(web): Passport section and full Passport | web | M | B-078, B-060 |  |  |
| 2 | B-083 | feat(web): Settings — name, account and sign out | web | M | B-078, B-027 |  |  |
| 3 | B-088 | docs(sprints): close Sprint 5 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-072, B-073, B-074, B-075, B-076, B-078, B-084, B-085, B-086, B-087
- Wave 2: B-077, B-079, B-080, B-081, B-082, B-083
- Wave 3: B-088

**Exit criteria**

- [ ] Picks Refreshed shows within 1.5 s and sets the badge
- [ ] 'How was it?' is answered from Recently eaten on My Taste (no pop-up on app open, decision 2026-12-19) and feeds signals; Undo exact
- [ ] AI reasons replace templates without layout shift; banned terms filtered
- [ ] My Taste shows identity, bands, rules, ledger and Passport in light and dark
- [ ] Recipe checker flags 100 % of the fixture violations
- [ ] Evaluation harness runs end to end on synthetic data

**Dependency graph** (solid: inside the sprint; dashed: from an earlier sprint)

```mermaid
flowchart LR
  B072["B-072 Swipe detail sheet with 'I'm eating this now' (M)"]
  B073["B-073 Picks Refreshed sheet (option A) and My Taste… (M)"]
  B074["B-074 Why this — template reasons, batched AI reason… (L)"]
  B075["B-075 swaps on Today cards (M)"]
  B076["B-076 'How was it?' prompt — due logic, once only, e… (M)"]
  B077["B-077 feedback answers — Loved, Fine, Not for me wit… (M)"]
  B078["B-078 My Taste screen — identity card, share, badge… (M)"]
  B079["B-079 comfort-zone bands, explainer and Show all fla… (L)"]
  B080["B-080 My rules — summary row and editing screen (M)"]
  B081["B-081 ledger — Loved, Want to try, Not for me lists (M)"]
  B082["B-082 Passport section and full Passport (M)"]
  B083["B-083 Settings — name, account and sign out (M)"]
  B084["B-084 recipe rule checker with the shared lexicon (M)"]
  B085["B-085 evaluation harness — splits, NDCG@6, hit rate@… (L)"]
  B086["B-086 rating tool annotation mode for the 40-dish st… (M)"]
  B087["B-087 LLM labelling for shellfish, egg and soy with… (L)"]
  B088["B-088 close Sprint 5 — retro, build log, decisions… (S)"]
  B064 -.-> B072
  B061 -.-> B072
  B065 -.-> B073
  B038 -.-> B073
  B057 -.-> B074
  B067 -.-> B074
  B062 -.-> B074
  B057 -.-> B075
  B036 -.-> B075
  B060 -.-> B076
  B026 -.-> B076
  B076 --> B077
  B023 -.-> B077
  B038 -.-> B078
  B060 -.-> B078
  B026 -.-> B078
  B042 -.-> B078
  B078 --> B079
  B048 -.-> B080
  B078 --> B080
  B066 -.-> B080
  B078 --> B081
  B023 -.-> B081
  B078 --> B082
  B060 -.-> B082
  B078 --> B083
  B027 -.-> B083
  B005 -.-> B084
  B029 -.-> B084
  B032 -.-> B085
  B068 -.-> B086
  B016 -.-> B087
  B007 -.-> B087
  B067(["B-067 (Sprint 4)"])
  B027(["B-027 (Sprint 2)"])
  B062(["B-062 (Sprint 4)"])
  B007(["B-007 (Sprint 1)"])
  B061(["B-061 (Sprint 4)"])
  B032(["B-032 (Sprint 2)"])
  B016(["B-016 (Sprint 2)"])
  B005(["B-005 (Sprint 1)"])
  B029(["B-029 (Sprint 2)"])
  B048(["B-048 (Sprint 3)"])
  B042(["B-042 (Sprint 3)"])
  B066(["B-066 (Sprint 4)"])
  B060(["B-060 (Sprint 4)"])
  B068(["B-068 (Sprint 4)"])
  B036(["B-036 (Sprint 3)"])
  B064(["B-064 (Sprint 4)"])
  B065(["B-065 (Sprint 4)"])
  B038(["B-038 (Sprint 3)"])
  B057(["B-057 (Sprint 4)"])
  B026(["B-026 (Sprint 2)"])
  B023(["B-023 (Sprint 2)"])
  classDef ext fill:#eee,stroke:#999,color:#333
  class B067,B027,B062,B007,B061,B032,B016,B005,B029,B048,B042,B066,B060,B068,B036,B064,B065,B038,B057,B026,B023 ext
  %% B-088 (sprint close) depends on every issue above
```

## Sprint 6 · Recipes, account controls, studies, launch (week of 2027-01-25)

**Goal.** Recipes with rule checks, Start over and Delete account, privacy page, main-flow and accessibility tests, metric views, the two studies analysed, and the app launched to friends.

17 issues, 18 agent-days; longest in-sprint chain 5 days (B-091 → B-092 → B-102 → B-104 → B-105).

| Wave | Id | Title | Area | Size | Depends on | Owner | Safety |
|---|---|---|---|---|---|---|---|
| 1 | B-089 | feat(web): AI enrichment — native names and neutral descriptions | web | M | B-067, B-063, B-015 |  |  |
| 1 | B-090 | feat(model): region-only and popular baseline rankers plus offline scoring export | model | M | B-035, B-031, B-069 |  |  |
| 1 | B-091 | feat(web): recipe generation endpoint with rule check, one regeneration and blocked state | web | M | B-084, B-067 |  | yes |
| 1 | B-095 | feat(web): privacy page | web | S | B-025 |  |  |
| 1 | B-096 | feat(web): Start over — confirm, server reset, back to onboarding | web | M | B-083 |  |  |
| 1 | B-098 | feat(data): study export with random study ids and no free text | data | S | B-069 |  |  |
| 1 | B-099 | research(model): human annotation study — 40 dishes × 3–5 raters, α and ρ, pre-registered consequences | model | L | B-086 | yes |  |
| 1 | B-101 | test(web): Playwright main flow and second-device consistency | web | M | B-053, B-061, B-073, B-082, B-078, B-077 |  |  |
| 1 | B-103 | feat(data): product metric views M1–M9 over app_events | data | M | B-022 |  |  |
| 2 | B-092 | feat(web): Recipe screen — placeholders, servings, ticks, states, allergen reminder, Eat this | web | L | B-091, B-061 |  | yes |
| 2 | B-097 | feat(web): Delete account — confirm, one server operation, retries, alert | web | L | B-096 |  |  |
| 2 | B-100 | research(model): run the model comparison and apply the pre-registered decision | model | M | B-090, B-085, B-098, B-070 | yes |  |
| 3 | B-093 | feat(web): recipe adjustments — free text and chips, re-check, refuse rule-breaking changes | web | M | B-092 |  | yes |
| 3 | B-094 | feat(web): ledger row actions — Cook, Remove, Eat this on Want to try, Undo Not for me | web | M | B-081, B-061, B-092 |  |  |
| 3 | B-102 | test(web): accessibility pass — keyboard, names, contrast, Reduce Motion | web | M | B-058, B-065, B-078, B-092 |  |  |
| 4 | B-104 | chore(web): launch to friends | web | S | B-101, B-097, B-095, B-102 | yes |  |
| 5 | B-105 | docs(sprints): close Sprint 6 — retro, build log, decisions, migration table | docs | S | all of this sprint |  |  |

**Parallel waves** (issues in the same wave have no dependency on each other and share no files):

- Wave 1: B-089, B-090, B-091, B-095, B-096, B-098, B-099, B-101, B-103
- Wave 2: B-092, B-097, B-100
- Wave 3: B-093, B-094, B-102
- Wave 4: B-104
- Wave 5: B-105

**Exit criteria**

- [ ] Recipe screen never shows a violating recipe (tests); adjustments re-checked
- [ ] Start over and Delete account leave zero rows (DB tests)
- [ ] Main flow and two-device Playwright specs green in CI; axe clean
- [ ] Model comparison and human annotation write-ups committed (or reported as a pilot if the sample is short)
- [ ] Owner has launched to friends

**Dependency graph** (solid: inside the sprint; dashed: from an earlier sprint)

```mermaid
flowchart LR
  B089["B-089 AI enrichment — native names and neutral descr… (M)"]
  B090["B-090 region-only and popular baseline rankers plus… (M)"]
  B091["B-091 recipe generation endpoint with rule check, on… (M)"]
  B092["B-092 Recipe screen — placeholders, servings, ticks… (L)"]
  B093["B-093 recipe adjustments — free text and chips, re-c… (M)"]
  B094["B-094 ledger row actions — Cook, Remove, Eat this on… (M)"]
  B095["B-095 privacy page (S)"]
  B096["B-096 Start over — confirm, server reset, back to on… (M)"]
  B097["B-097 Delete account — confirm, one server operation… (L)"]
  B098["B-098 study export with random study ids and no free… (S)"]
  B099["B-099 human annotation study — 40 dishes × 3–5 rater… (L)"]
  B100["B-100 run the model comparison and apply the pre-reg… (M)"]
  B101["B-101 Playwright main flow and second-device consist… (M)"]
  B102["B-102 accessibility pass — keyboard, names, contrast… (M)"]
  B103["B-103 product metric views M1–M9 over app_events (M)"]
  B104["B-104 launch to friends (S)"]
  B105["B-105 close Sprint 6 — retro, build log, decisions… (S)"]
  B067 -.-> B089
  B063 -.-> B089
  B015 -.-> B089
  B035 -.-> B090
  B031 -.-> B090
  B069 -.-> B090
  B084 -.-> B091
  B067 -.-> B091
  B091 --> B092
  B061 -.-> B092
  B092 --> B093
  B081 -.-> B094
  B061 -.-> B094
  B092 --> B094
  B025 -.-> B095
  B083 -.-> B096
  B096 --> B097
  B069 -.-> B098
  B086 -.-> B099
  B090 --> B100
  B085 -.-> B100
  B098 --> B100
  B070 -.-> B100
  B053 -.-> B101
  B061 -.-> B101
  B073 -.-> B101
  B082 -.-> B101
  B078 -.-> B101
  B077 -.-> B101
  B058 -.-> B102
  B065 -.-> B102
  B078 -.-> B102
  B092 --> B102
  B022 -.-> B103
  B101 --> B104
  B097 --> B104
  B095 --> B104
  B102 --> B104
  B067(["B-067 (Sprint 4)"])
  B086(["B-086 (Sprint 5)"])
  B015(["B-015 (Sprint 2)"])
  B061(["B-061 (Sprint 4)"])
  B085(["B-085 (Sprint 5)"])
  B022(["B-022 (Sprint 2)"])
  B077(["B-077 (Sprint 5)"])
  B081(["B-081 (Sprint 5)"])
  B078(["B-078 (Sprint 5)"])
  B053(["B-053 (Sprint 4)"])
  B082(["B-082 (Sprint 5)"])
  B031(["B-031 (Sprint 2)"])
  B035(["B-035 (Sprint 3)"])
  B069(["B-069 (Sprint 4)"])
  B084(["B-084 (Sprint 5)"])
  B070(["B-070 (Sprint 4)"])
  B073(["B-073 (Sprint 5)"])
  B083(["B-083 (Sprint 5)"])
  B025(["B-025 (Sprint 2)"])
  B063(["B-063 (Sprint 4)"])
  B065(["B-065 (Sprint 4)"])
  B058(["B-058 (Sprint 4)"])
  classDef ext fill:#eee,stroke:#999,color:#333
  class B067,B086,B015,B061,B085,B022,B077,B081,B078,B053,B082,B031,B035,B069,B084,B070,B073,B083,B025,B063,B065,B058 ext
  %% B-105 (sprint close) depends on every issue above
```

## Later (not scheduled)

| Id | Title | Owner |
|---|---|---|
| B-106 | feat(web): group recommendations (epic placeholder for the next round) |  |
| B-107 | feat(data): Tableau Public dashboard — data quality, coverage, model comparison | yes |
| B-108 | feat(data): relabel the fish rule without shellfish | yes |
| B-109 | chore(data): move overlap analysis scripts to the uv project and staging inputs |  |
| B-110 | feat(data): add about 1,000 new mains from Wikidata (decision deferred) | yes |

B-106 carries all 17 acceptance criteria of feature 10 and must be split into sprint-sized issues before the next round starts. Adding Wikidata mains stays a placeholder until the owner decides. The Tableau dashboard moved here from the kickoff suggestion because feature 11 lists dashboards as a later wave.

## Critical path

Longest chain of dependent issues by effort (each issue can start only after the previous one is merged):

B-005 (M) → B-006 (L) → B-015 (L) → B-018 (M) → B-040 (M) → B-041 (M) → B-055 (M) → B-064 (L) → B-065 (M) → B-073 (M) → B-101 (M) → B-104 (S) → B-105 (S)

That is 15 agent-days of strictly sequential work spread over the six weeks:

- B-005 · Sprint 1 · feat(data): versioned ingredient lexicon shared by pipeline, engine and recipe checker
- B-006 · Sprint 1 · feat(data): external dish matching with tiers and Wikidata native-name candidates
- B-015 · Sprint 2 · feat(data): dish marts — dim_dish, dish_dietary, dish_ingredients, dish_aliases, dish_external_refs
- B-018 · Sprint 2 · feat(data): migration — app catalog tables with read-only RLS
- B-040 · Sprint 3 · feat(web): server catalog snapshot for the engine, cached per engine_version
- B-041 · Sprint 3 · feat(web): one server entry point for eligible dishes on every surface
- B-055 · Sprint 4 · feat(web): dish card — origin, context tag, names, meta line, flavour rows
- B-064 · Sprint 4 · feat(web): Swipe card stack — gestures, buttons, keyboard and Reduce Motion
- B-065 · Sprint 4 · feat(web): Swipe progress, Undo and states
- B-073 · Sprint 5 · feat(web): Picks Refreshed sheet (option A) and My Taste badge
- B-101 · Sprint 6 · test(web): Playwright main flow and second-device consistency
- B-104 · Sprint 6 · chore(web): launch to friends
- B-105 · Sprint 6 · docs(sprints): close Sprint 6 — retro, build log, decisions, migration table

The second chain to watch is the evaluation chain, which is gated by people rather than code: B-012 (Sprint 1) → B-034 (owner decides the dimension list, Sprint 3) → B-069 → B-070 (raters, Sprint 4) → about two weeks of collection → B-098 + B-090 + B-085 → B-100 (Sprint 6). If recruitment is slow, the comparison is reported as a pilot (the plan's 'inconclusive' path) rather than delayed.

## What the owner must do

| Id | Sprint | What |
|---|---|---|
| B-001 | Sprint 1 | Review and merge the DESIGN.md PR from branch docs/design-md (Step 4 stop). |
| B-002 | Sprint 1 | Create the Supabase project; set key names in Vercel (Preview + Production) and GitHub secrets. |
| B-004 | Sprint 1 | Install Docker Desktop or OrbStack once (local Supabase stack). |
| B-012 | Sprint 1 | Provide the Anthropic API key and approve the study budget. |
| B-020 | Sprint 2 | Approve the first change to the live database. |
| B-027 | Sprint 2 | Create the Google OAuth client; set redirect URLs and the email template in Supabase. |
| B-032 | Sprint 2 | Approve the evaluation plan and MUI before any rating is collected. |
| B-034 | Sprint 3 | Decide which dimensions carry ranking weight (open decision 1). |
| B-038 | Sprint 3 | Review the fixed identity-tag phrase list once (Q7). |
| B-052 | Sprint 4 | Add the Supabase `DATABASE_URL` Actions secret for the weekly run. |
| B-070 | Sprint 4 | Recruit 20–30 raters and share the study link. |
| B-087 | Sprint 5 | Spot-check 100 stratified mains per rule (300 rows). |
| B-099 | Sprint 6 | Recruit 3–5 annotators per dish for the 40-dish study. |
| B-100 | Sprint 6 | Sign off which ranker ships. |
| B-104 | Sprint 6 | Production smoke test on a phone; invite friends. |
| B-107 | Later | Create a Tableau Public account (Later). |
| B-108 | Later | Spot-check the fish relabel (Later). |
| B-110 | Later | Decide whether to add ~1,000 Wikidata mains (Later). |

Open decisions that block nothing today but must be answered by the sprint named: Dagster vs Airflow (default Dagster, before B-050); which flavour dimensions carry weight (before B-034); add ~1,000 Wikidata mains (deferred; placeholder B-110 in Later).

## Risks

| Risk | Effect | Mitigation |
|---|---|---|
| Holiday weeks (Sprints 1–2 fall on 21 Dec – 3 Jan) | Owner tasks wait | Owner tasks are small and listed up front; agent work does not wait on them except DESIGN.md confirmation and the Supabase project |
| DESIGN.md PR merge slips | Sprint 2 shell and UI kit start late | Data and model lanes in Sprint 2 do not depend on it; B-025 can start on day 3 |
| Shellfish, egg, soy stay `unknown` for most dishes | Users with those rules see few picks | Intended (unknown hides); onboarding footnote; labelling in Sprint 5 with a spot-check gate |
| Too few raters | Model comparison inconclusive | Pre-registered inconclusive path; report as a pilot |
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
