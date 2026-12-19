# Sprint 3 retro · Rankers and onboarding

Closed by issue #60. Planned for the week of 2027-01-04; the work was merged on 2026-12-18 in three wave PRs, one own
PR for the eligibility core, and follow-ups #179–#182. Sources: [`sprint-plan.md`](sprint-plan.md), the merged PR
descriptions and [`../build-log.md`](../build-log.md) entries 24–30.

## Goal

Today and Swipe rankers with the synthetic-user safety suite, the single server entry point for eligible dishes,
onboarding steps 1–4, and a scheduled, reproducible pipeline under Dagster.

## Exit criteria

| Criterion | Result | Evidence |
|---|---|---|
| `rankToday`, swaps, tags, `buildBatch` / `applyBatch` merged; synthetic-user safety suite green | Met | PRs #169, #174, #178: 34 synthetic users, 0 violations on 3 catalogs; 8 deliberate breaks each turn it red |
| `getEligibleDishes` is the only catalog path for surfaces (boundary test) | Met | PR #172; Today and Swipe routes switch to it when they are built (Sprint 4) |
| A new user can complete onboarding steps 1–4 on a preview deploy | Partly verified | Local stack e2e: 31 passed incl. steps 1–4 with axe (PR #178); no preview-deploy run is recorded; the finish screen is #62 (Sprint 4) |
| Two pipeline runs are byte-identical; Dagster graph materialises on fixtures; weekly workflow scheduled | Partly met | Byte-identical marts and one fingerprint on two fresh databases (PR #174); Dagster job materialises every asset (PR #178); the weekly workflow is #61, which the backlog puts in Sprint 4, so it is not scheduled yet |

## What shipped

| Issue | What | PR |
|---|---|---|
| #43 | Weighted-dimension list in `engine_config` | #169 (wave s3-1) |
| #44 | `rankToday`: 3 + 3 picks, course rules, Taste of home | #169 |
| #45 | Swap options and context tags | #174 (wave s3-2) |
| #46 | `buildBatch` / `applyBatch` for Swipe | #169 |
| #47 | Comfort bands; fixed templates for change lines and identity tags | #169 |
| #48 | Synthetic-user safety suite | #178 (wave s3-3) |
| #49 | Server catalog snapshot, cached per engine version | #169 |
| #50 | One server entry point for eligible dishes | #172 (own PR: eligibility core) |
| #51 | Profile service | #174 |
| #52 | Dish and place search endpoints | #169 |
| #53 | AI dish lookup for favourites | #174 |
| #54 | Onboarding flow shell | #174 |
| #55 | Onboarding step 1: Where's home? | #178 |
| #56 | Onboarding step 2: top 3 dishes | #178 |
| #57 | Onboarding steps 3–4: rules, skips, heat, numbing | #178 |
| #58 | Reproducible one-command run and run report | #174 |
| #59 | Dagster assets for every pipeline step | #178 |
| Added: #171 | Phosphor icons in the UI kit and tab bar | #174 |
| Added: #173 | Type-ahead ignores spaces inside names | #178 |
| Added: #175, #176 | Native dish names and multilingual search (owner decision, PR #177) | #178 |
| Follow-ups | Place names and flags are data only (#179); overlap analyses (#180); dbt seeds rebuilt every run (#181); the country label map is data (#182) | #179, #180, #181, #182 |
| #60 | This close | branch `docs/60-sprint-close-1-3` |

Also merged in this sprint from Sprint 2: #28 (PR #170), #35 (PR #169) and the live catalog load #29.

## What slipped, and why

- **Weekly pipeline workflow.** Listed in this sprint's exit criteria, but its issue (#61) is in Sprint 4 in the
  backlog. The criterion and the backlog disagree; it moves with #61.
- **Preview-deploy checks** for onboarding are not recorded; e2e ran on the local stack.
- **The live publish needed a second run.** After the place-data change (#179) the owner-approved live run applied the
  two new migrations and loaded the raw tables, then stopped at `dbt seed`: a seed file that gains a column fails on a
  database built before it. CI never sees this because it always starts empty. The run stopped before publish, so the
  app tables were untouched. PR #181 rebuilds seed tables on every run; the repeated run passed (build-log entry 29).
- **The LLM native-name draft step** (#175) is built and gated but not run: it needs the owner, the API key and a
  100-row spot check.
- **Scope grew by four issues** (#171, #173, #175, #176), all closed in the sprint.

## Lessons

- **Wave PRs worked.** 20 issues shipped in 3 wave PRs plus 1 own PR, instead of about 20 sequential merges. Each issue
  kept its own commit range, and conflicts were resolved once by the coordinator.
- **Boundary tests catch semantic conflicts that git does not.** In wave s3-3 one branch read the place-mark column
  directly while another branch's test forbids that; the coordinator routed every place mark through one shared
  `PlaceMark` component.
- **Place data is data.** The cleanup in #179, #180 and #182 moved every place name, flag and source-label mapping into the places data files: code,
  docs and tests no longer state a rule for any particular place, and tests use made-up places. This keeps every
  surface consistent and keeps such choices out of code review.
- **Upgrade paths need a test, not only clean builds.** CI builds from an empty database; the live database is an
  upgrade. PR #181 adds a test that starts from the old seed table shape.
- **Flaky UI scans** came from axe scanning during a fade-in; waiting for the transition fixed it (wave s3-2).
- **The GitHub API rate limit** remained the shared bottleneck with many agents; working from saved PR lists helped.

## What to change

- Add an upgrade test to the live-run checklist: build the previous `main`, then run the new code on that database.
- Align the Sprint 4 exit criteria with the backlog before starting (weekly workflow, onboarding finish).
- Record preview-deploy checks in the PR that needs them.
- Close each sprint when it ends.
