# Sprint 6 retro · Recipes, account controls, studies, launch

Closed by issue #114. Planned for the week of 2027-01-25; the work was merged between 2026-12-20 and 2026-12-21 in
two wave PRs (#203, #207), two own PRs for live-database changes (#211, #217), four follow-up PRs (#208, #214, #216,
#221) and one study write-up PR (#209). Two Sprint 6 issues (#99, #112) had already merged in Sprint 5 (PRs #201,
#202). Sources: [`sprint-plan.md`](sprint-plan.md), the merged PR descriptions, `gh issue view` on every Sprint 6
issue (read on 2026-12-24) and [`../build-log.md`](../build-log.md).

## Goal

Recipes with rule checks, Start over and Delete account, privacy page, main-flow and accessibility tests, metric
views, the two studies analysed, and the app launched to friends.

## Exit criteria

| Criterion | Result | Evidence |
|---|---|---|
| Recipe screen never shows a violating recipe (tests); adjustments re-checked | Met (local) | PR #203 (#100, #101, #102): every recipe and every change is checked with `checkRecipe` and regenerated once; a recipe that still breaks a rule never reaches the client; a change that breaks a rule is refused by name. Removing each recipe, adjustment and ledger safety check turns a test red |
| Start over and Delete account leave zero rows (DB tests) | Met (local) | PR #203 (#105, #106): `account_user_tables()` finds every table with a foreign key to `auth.users` and fails on an untagged one; DB tests pass on the wave branch. The PR states no row count, so the number of rows checked is not recorded |
| Main flow and two-device Playwright specs green in CI; axe clean | Met on the local stack, **not in CI** | PR #207 (#110, #111): `main-flow.spec.ts` and `two-devices.spec.ts` 9/9 with `--repeat-each=3`; `a11y.spec.ts` was red first (4/12), then 12/12 with axe WCAG 2.2 A/AA at 0 violations in light and dark. Every run used the local Supabase stack, not CI |
| Model comparison and human annotation write-ups committed (or a pilot if the sample is short) | Partly met | Annotation: a one-rater pilot only. PR #209: 37 dishes × 17 dimensions, 9 agree, 8 unclear, 0 "LLM likely off". PR #221: band-and-order method, 340 answers, 6 dimensions plus serving temperature agree with the LLM, 10 unclear, 0 "LLM off". No keep, drop or merge decision from one rater. The model comparison (#109) has not run |
| Owner has launched to friends | Not met | #113 is open |

## What shipped

| Issue | What | PR |
|---|---|---|
| #98 | AI enrichment: native names and neutral descriptions | #203 (wave s6-1) |
| #99 | Region-only and popular baseline rankers plus offline scoring export | #201 (Sprint 5, pulled forward) |
| #100 | Recipe endpoint with rule check, one regeneration and failed state | #203 |
| #101 | Recipe screen: placeholders, servings, ticks, states, allergen reminder, Eat this | #203 |
| #102 | Recipe changes: free text and chips, re-check, refuse rule-breaking changes | #203 |
| #103 | List row actions: Cook, Remove, Eat this on Want to try, Undo Not for me | #203 |
| #104 | Privacy page | #203 |
| #105 | Start over | #203 |
| #106 | Delete account | #203 |
| #107 | Study export with random study ids and no free text | #203 |
| #110 | Playwright main flow and second-device consistency | #207 (wave s6-2) |
| #111 | Accessibility pass: keyboard, names, contrast, Reduce Motion | #207 |
| #112 | Product metric views M1–M9 over `app_events` | #202 (Sprint 5, pulled forward) |
| Added #206 | See new picks loads fresh picks after `/today?start=1` (found by the main-flow spec) | #208 |
| Added #212 | Eat this waits for today's meals before logging a tap (found by the two-device spec) | #214 |
| Added #215 | Every Today batch logs its seed, snapshot id and slot kinds | #216 |
| Added #210 | Dish origin kind, inspired-by places and origin blurbs | #217 (own PR: live DB) |
| Added #219, #220 | Design wave: Eat this done state, new-stamp fade, push/pop transitions | #221 |
| Added (no issue) | Annotation pilot results and the band-and-order method | #209 |
| Added (no issue) | Band-and-order annotation flow on 20 dishes | #211 (own PR: live DB) |
| #114 | This close | branch `docs/close-old-sprints` |

13 of the 17 planned issues are closed. Three are not done and stay open (below); #114 is this close.

## Carried over (not done)

| Issue | Why it is not done | Next |
|---|---|---|
| #108 Human annotation study | Needs real raters; only the owner has rated (one-rater pilot, PRs #209 and #221) | Carried over; milestone to be set by the owner |
| #109 Model comparison | Needs real raters and their ratings; the harness, baselines and export are ready (#94, #99, #107) but the comparison has not run | Carried over; milestone to be set by the owner |
| #113 Launch to friends | Owner task: production checklist, smoke test on a real phone and invitations; nothing ticked | Carried over; milestone to be set by the owner |

## Defaults and open items

The Sprint 6 defaults are recorded in [`../decisions.md`](../decisions.md) (rows dated 2026-12-20, including the
recipe surface, list Undo within 120 s, the study export allow-list and the main-flow e2e conventions). Open problems
found during the sprint are in [`../known-issues.md`](../known-issues.md): 200 % text size untested and the search
field hit-area exemption (#111), the study export missing the band-and-order tables (#211), stale B-086 and B-099 text
in `backlog.yaml` (#209), and the Eat this provider never dropping an "eaten" entry (#214).

## Live database

Four migrations were added in Sprint 6 (25 → 29 in the repo). Each PR required the coordinator to apply them on live,
with the owner's approval, before the merge. This close did not query the live database, so the apply dates of the
last two are not recorded here.

| Migration | PR |
|---|---|
| `20261220070000_recipe_state` | #203 (applied 2026-12-20 before the merge, per the Sprint 5 retro) |
| `20261220090000_account_reset` (renumbered from `050000`) | #203 (same) |
| `20261220120000_study_band_rank` | #211 (owner merge) |
| `20261220130000_dish_origins` | #217 (owner merge) |

## What slipped, and why

- **No real raters.** Both studies depend on people other than the owner rating dishes; no ratings from other raters
  are recorded, so #108 and #109 cannot finish. The annotation method was changed to band-and-order on 20 dishes (PR #209)
  to make rating shorter before recruiting.
- **No launch.** #113 is an owner task (production checklist, smoke test on a real phone, invitations); none of its
  checklist is ticked and the issue has no comments, so no reason is recorded.
- **e2e and axe ran locally, not in CI.** The exit criterion asked for CI; the evidence is local runs only.
- **Preview-deploy checks** are again not recorded.

## Lessons

- **The end-to-end specs found real bugs.** The main-flow spec pinned "See new picks" keeping old picks (#206) with
  `test.fail`, and a two-device timing race hid a double meal log in the read window (#212). Both were fixed test-first.
- **Flaky keyboard e2e.** PRs #217 and #221 each saw one keyboard test fail because keys were sent before the card took
  focus (`swipe-detail.spec.ts`, `swipe.spec.ts`); both passed on repeat. Wait for focus before sending keys.
- **The migration renumbering from Sprint 5 happened again** (`account_reset` 050000 → 090000), as recorded in the
  Sprint 5 retro.

## What to change

- Recruit raters before planning #108 and #109 into a sprint; without them the studies stay a pilot.
- Run the main-flow, two-device and accessibility specs in CI, not only locally, before calling that criterion met.
- State row counts in the PR when a criterion says "zero rows".
- Record a preview-deploy check once a wave is live.
