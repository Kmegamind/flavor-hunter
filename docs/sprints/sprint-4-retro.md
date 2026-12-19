# Sprint 4 retro · Today and Swipe

Closed by issue #80. Planned for the week of 2027-01-11; the work was merged on 2026-12-19 in three wave PRs
(#184, #187, #188), one own PR for the stored-pick re-check (#186) and three small owner-decision PRs (#185, #189,
#191). Sources: [`sprint-plan.md`](sprint-plan.md), the merged PR descriptions and
[`../build-log.md`](../build-log.md) entries 31–36.

## Goal

The core loop works end to end for one user: onboarding reveal → Today picks with cards, toggle, Eat this and card
menu → Swipe batches applied at 10; the rating study goes live.

## Exit criteria

| Criterion | Result | Evidence |
|---|---|---|
| Onboarding ends on Today with real picks in ≤ 2 s on preview | Partly verified | Local stack only: `e2e/onboarding-finish.spec.ts` reaches Today in under 2 s, and Show my picks opens `/today?start=1`, which loads picks at once (PRs #187, #188). No preview-deploy run is recorded, and the five Sprint 4 migrations are not on the live database, which previews and production use |
| Eat this stamps and undoes correctly; card menu signals and Undo work | Met (local) | PR #188 (#70, #71): server, client, DB and e2e tests; `tests/db/passport.test.ts` covers the real writes |
| A 10-card batch can be swiped by gesture, button and keyboard and is applied atomically | Met (local) | PR #184 (#72: `apply_swipe_batch()` in one transaction, `tests/db/swipe.test.ts`); PR #187 (#73: gestures, buttons, keyboard, Reduce Motion, e2e with axe) |
| Adding a rule removes violating picks and cards on the next read | Met | PR #186 (#75): 14 unit tests (11 fail with the drops turned off) and 4 DB tests, e.g. adding Peanuts mid-batch removes the peanut cards on the next read |
| Rating study link live; owner has started recruiting | Not met | The study is built (#77, #78), but its two migrations are not live. By owner decision (PR #191) the study starts as an owner pilot; recruiting is decided after it. #79 stays open |

## What shipped

| Issue | What | PR |
|---|---|---|
| #61 | Weekly pipeline workflow; CI checks that every dbt layer ran | #184 (wave s4-1) |
| #62 | Onboarding finish: build the profile, reveal with identity tags, land on Today | #187 (wave s4-2) |
| #63 | Today picks API | #184 |
| #64 | Dish card | #184 |
| #65 | Diet tags and safety notes on dish cards | #187 |
| #66 | Today screen: hunger control, Show my picks, placeholders, refresh | #187 |
| #67 | Today empty, no-home-dish and error states | #188 (wave s4-3) |
| #68 | Cook at home / Eat out toggle and Taste of home marker | #188 |
| #69 | Meal logs, stamps and level on the server | #184 |
| #70 | Eat this on Today: state, stamp toasts, Undo, level-up, badge | #188 |
| #71 | Today card menu | #188 |
| #72 | Swipe batch API | #184 |
| #73 | Swipe card stack | #187 |
| #74 | Swipe progress, Undo and states | #188 |
| #75 | Re-check stored Today picks and Swipe cards against current rules on every read | #186 (own PR: eligibility) |
| #76 | AI rate limits and shared / per-user cache | #184 |
| #77 | Rating study: tables, consent, withdraw | #184 |
| #78 | Rating study: onboarding answers and the 30-dish rating flow | #187 |
| #79 | Rating study with 20–30 raters | **Not done.** Now an owner pilot (PR #191); the issue stays open |
| Added | Owner wording review: "Sweet tooth", "Heat", US spelling in UI copy | #185 |
| Added | CI docs-only fast lane, auto-merge, no up-to-date rule | #189 |
| #80 | This close | branch `docs/80-sprint-4-close` |

18 of the 20 planned issues are closed; #79 is open as an owner pilot and #80 is this close.

## Defaults awaiting the owner

The code runs with these defaults until the owner says otherwise. Each was marked "please confirm" in its PR and has
no row in [`../decisions.md`](../decisions.md) yet.

| Source | Default |
|---|---|
| #63 (PR #184) | Today builds picks from the newest stored taste snapshot (a neutral profile if there is none). |
| #64 (PR #184) | Difficulty: 0–1 Easy, 2 Some effort, 3 A project. Without difficulty data, by the number of key ingredients (the non-optional base and body ingredients): up to 5 Easy, 6–9 Some effort, 10 or more A project. `eat_out_us`: 4–5 "Easy to find", 3 "Findable", 1–2 "Harder to find". |
| #69 (PR #184) | Eat this refuses a dish the user's rules exclude, or one missing from the catalog, with 409 `not_eligible`. Stamps are history and are not re-filtered by current rules. `stamp_removed` is logged on every Undo. |
| #72 (PR #184) | No separate ledger table: Not for me is a standing negative signal, Want to try a standing positive signal, Curious a count. |
| #77 (PR #184) | Study events go in a server-only `study_events` table (`app_events` needs an auth user). Withdraw deletes the rows; there is no `withdrawn_at` column. |
| #75 (PR #186) | Every read of a Swipe batch runs `getEligibleDishes`, so `eligibility_summary` is logged on each swipe. Recommended: keep, for safety. |
| #66 (PR #187) | Day parts: morning 5–11, afternoon 12–16, evening 17–20, night 21–4. |
| #62 (PR #187) | Onboarding counts as finished on Show my picks (a reload on the reveal returns to step 4). The reveal header reads "Your favorites". |
| #78 (PR #187) | Study sample: "widely known" means the top 50 dishes by Wikidata edition count; a rater with no home region gets 20 random dishes. `"study"` is added to `ELIGIBILITY_SURFACES` in `server/eligibility/service.ts` (a label only; the rules are unchanged). |
| #68 (PR #188) | Weekdays 16:00–19:00 start on Cook at home. Start over clears the remembered segment. |
| #71 (PR #188) | The menu label is "Save for later" (AC-02-26), not "Save to Want to try". Save for later is stored as a positive card signal. Undo of Not for me restores the card on screen only; the stored session keeps the replacement. |
| #70 (PR #188) | The Want to try list hides dishes that have a stamp. |

## Live database

Five migrations from this sprint are **not applied to the live Supabase project**: `20261219170000_ai_cache`,
`20261219171000_study_tables`, `20261219174000_swipe_apply`, `20261219180000_study_profiles` and
`20261219191000_profile_mode_preference`. Applying them is a live-database change that waits for the owner's approval
and a manual run. Until then the weekly pipeline run stops before writing (it refuses to run with pending migrations)
and the features that use these tables cannot work against live (see [`../known-issues.md`](../known-issues.md)).

## What slipped, and why

- **The rating study is not live** and recruiting has not started. The owner decided to rate alone first (PR #191),
  and the study's migrations wait for approval.
- **Preview-deploy checks** are again not recorded; every e2e run used the local stack.
- **Safety wiring fell between issues.** #65 built diet tags and safety notes, and #66 and #73 built the Today and
  Swipe cards in the same wave, so neither card showed them. The coordinator wired them in one integration range
  before the wave PR (PR #187), with server, component and e2e tests that fail if a note is dropped.
- **One state, three versions.** #67, #71 and #74 each built "nothing fits your rules" with a different link
  (`/my-taste` vs `/my-taste/rules`) and a different rule count. The coordinator aligned them (PR #188); the owner
  decided that a state shared by several issues is built once.
- **The usage limit stopped wave 2 midway** (four agents interrupted); their worktrees were resumed by new agents.

## Lessons

- **Seven or eight agents at once is too many.** Both the GitHub API limit and the Claude usage limit were hit, and
  interrupted agents had to be resumed by hand.
- **Required-check job names must never change**: branch protection matches them by name. A test now pins all four.
- **A dead agent can leave the stack lock behind.** It was found and released by hand.
- **Too many Vercel deployments.** Issue-branch pushes hit the daily deployment limit; `vercel.json` now deploys only
  `main` and `wave/**` (owner approved).
- **Waiting cost more than building.** Most time went into re-running 12–17 minute checks after each merge and waiting
  for a merge click; the docs fast lane and auto-merge (PR #189) remove most of it.
- **Merging code no longer changes the live schema.** The weekly run refreshes data only; migrations go live through
  an owner-approved manual run.

## What to change

- Keep waves to about four or five agents.
- When one issue builds a shared state or a safety element and another builds the screen that shows it, put both in
  the issue text and name one owner; check the wiring before the wave PR, not after.
- Ask the owner to approve the pending migrations right after a wave that adds them, so live does not fall behind
  `main`.
- Record a preview-deploy check for the onboarding → Today path once the migrations are live.
- Close each sprint when it ends.
