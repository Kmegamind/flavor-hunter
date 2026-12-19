# Sprint 2 retro · Catalog in the database, accounts, UI kit

Closed by issue #42. Planned for the week of 2026-12-28; the work was merged on 2026-12-18, with three issues (#28,
#29 and #35) finishing during Sprint 3's first waves. Sources: [`sprint-plan.md`](sprint-plan.md), the merged PR descriptions,
[`../process/merging.md`](../process/merging.md) and [`../build-log.md`](../build-log.md) entries 17–23.

## Goal

Gated marts published to Supabase, sign-in works, every user table is protected by tested RLS, the UI kit exists, and
the taste profile engine replays signals.

## Exit criteria

| Criterion | Result | Evidence |
|---|---|---|
| `flavor-pipeline all` builds marts, error gates block a broken fixture, `publish` loads the app tables; catalog live in Supabase (owner-approved) | Met, late | Gates: PR #164 (38 broken fixtures). Publish: PR #170, merged after wave s3-1. Live load: #29, closed 2026-12-18; the follow-up live run needed the fix in PR #181 (Sprint 3 retro) |
| Sign in with Google and email link works on a preview deploy | Partly verified | PR #147: email-link e2e against the local stack, Google redirect logic unit-tested; no preview-deploy evidence is recorded in a PR |
| RLS coverage and two-user isolation tests green in CI | Met | PR #137; every later user table joined the suite (11 user tables by PR #162, 147 DB tests) |
| UI kit page passes axe; shell renders light and dark | Met, late | Shell: PR #157. UI kit: PR #169 (wave s3-1), axe in light and dark |
| 8,192 rule-set test green on fixture and synthetic catalogs; full-catalog run clean locally | Met | PR #161: 18,325,504 checks per catalog, 0 violations, also in CI on the exported marts |
| Model evaluation plan committed before any rating exists | Met | PR #142, `docs/research/model-evaluation-plan.md`, owner-approved |

## What shipped

| Issue | What | PR |
|---|---|---|
| #23 | Intermediate checks and review queue | #139 |
| #24 | Dish marts | #138, guard fix #144 |
| #25 | Error-severity quality gates | #164 |
| #26 | Warn checks, `dq_summary`, dietary coverage report | #163 |
| #27 | App catalog tables with read-only RLS | #158 |
| #28 | Gated load from marts into the app tables | #170 |
| #29 | First catalog load into Supabase (owner) | live run, no PR; fix #181 |
| #30 | Profiles table, RLS conventions and tests | #137 |
| #31 | `app_events`, `logEvent`, My Taste badge flag | #143 |
| #32 | Onboarding, profile and signal tables | #162 |
| #33 | User activity tables | #159 |
| #34 | Design tokens in `@theme`, tab-bar shell | #157 |
| #35 | UI kit | #169 (wave s3-1) |
| #36 | Welcome screen and sign-in | #147 |
| #37 | AI server foundation (DeepSeek) | #146 |
| #38 | Eligibility personal limits | #134 |
| #39 | Exhaustive 8,192 rule-set test | #161 |
| #40 | Taste profile engine | #136 |
| #41 | Model evaluation plan | #142 |
| Added: #129 | Reliable Wikidata fetch | #140 |
| Added: #141 | Sweet-leaning mains stay mains | #145 |
| Added: #148, #152 | Weight the validated dimensions; hardness and elasticity in coarse bins; heat-change reset | #149, #153 |
| Added: #150 | Sign-in events through `logEvent` | #156 |
| Added: #151 | DeepSeek key canary; unique migration versions | #155 |
| Added: #154 | PR status workflow, rebase-pr skill, merging guide | #160 |
| Added: #165, #168 | `keep_both.py` fix; flaky dbt deadlock | #169 |
| Added: #166 | Wave PRs; `AGENTS.md` | #167 |
| #42 | This close | branch `docs/60-sprint-close-1-3` |

## What slipped, and why

- **#28 (publish), #29 (live load) and #35 (UI kit) finished during Sprint 3's first waves.** All three were in the
  last waves of the plan (3 and 4) and waited for parallel PRs ahead of them to merge one at a time; #29 also needed
  #28.
- **The live catalog load (#29)** was done on 2026-12-18 by the owner; the next live run, after the place-data change,
  stopped at `dbt seed` (Sprint 3 retro).
- **Sign-in on a preview deploy** is not recorded in any PR. The owner's dashboard steps from PR #147 (email link
  lifetime, redirect URLs) are listed for review.
- **Seven follow-up issues** were opened mid-sprint from owner decisions and review findings (#141, #148, #150, #151,
  #152, #154, #166), plus two fixes (#165, #168). All closed in the sprint or the next wave.

## Lessons

- **Parallel PRs can be green alone and red together.** #138 (dish marts) and #139 (a guard that every mart must
  carry `catalog_values_unchanged`) each passed CI, but `main` went red after both merged; PR #144 fixed it. #147 was
  merged before it was rebased on the latest `main`. A green check only proves the PR works on the `main` it was
  tested against. Response: the merge rules and the `needs-rebase` workflow in [`merging.md`](../process/merging.md)
  (#154), then wave PRs (#166): one PR per wave, assembled and tested once by the coordinator.
- **Migration version collisions.** Agents picked timestamps by hand; two branches could choose the same one. Response:
  per-agent timestamp ranges in each brief, and a CI step that fails on a duplicate or malformed version (PR #155).
- **Shared append-only files conflicted every wave** (`apps/web/tests/db/helpers.ts`, `.env.example`, the shared
  docs). Response: the rebase-pr skill resolves only pure insertions in a fixed list of append-only files and stops on
  anything else; a bracket-depth check was added after a bad merge (#165). Shared docs stay with the sprint close.
- **One local Supabase stack per machine.** Fixed ports mean only one stack runs at a time, so agents take turns
  through a lock and reset the stack before testing (a stack restored from backup held another branch's migrations).
- **The GitHub API rate limit** (5,000 requests per hour) is shared by every agent on the account; many agents polling
  PRs and checks at once ran it down. Response: briefs ask agents to save PR lists to a file once and work from it.

## What to change

- Keep wave PRs as the default; live database changes and eligibility-core changes keep their own PR.
- Give each agent its migration timestamp range up front.
- Record preview-deploy checks (sign-in, health route) in the PR that needs them, so exit criteria can be verified.
- Close the sprint when it ends.
