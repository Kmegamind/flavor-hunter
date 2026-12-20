# Sprint 5 retro · Learning loop

Closed by issue #97. Planned for the week of 2027-01-18; the work was merged on 2026-12-19 and 2026-12-20 in three
wave PRs (#190, #198, #202), three own PRs for safety or live-database changes (#194, #197, #200), two small PRs
(#196 hooks, #199 e2e AI-key guard) and one Sprint 6 issue pulled forward (#201, #99). Sources:
[`sprint-plan.md`](sprint-plan.md), the merged PR descriptions, the owner-decision checklist (issue #195) and
[`../build-log.md`](../build-log.md) entries 37–43.

## Goal

Picks Refreshed, feedback, Why this reasons, swaps, My Taste (identity, bands, rules, ledger, Passport, Settings), the
recipe checker, the evaluation harness and shellfish / egg / soy labels.

## Exit criteria

| Criterion | Result | Evidence |
|---|---|---|
| Picks Refreshed shows within 1.5 s and sets the badge | Met (local) | PR #202 (#82): `picks-refreshed.spec.ts` checks the sheet within 1.5 s, the badge persisting and clearing, and the events |
| "How was it?" is answered from Recently eaten on My Taste and feeds signals; Undo exact | Met (local) | PR #198 (#85, #86): no pop-up (owner decision); `feedback.signal_ids` (migration `20261219224000`) lets Undo revert exactly the signals written; meal logs and stamps are never touched |
| AI reasons replace templates without layout shift; banned terms filtered | Met (local, AI mocked) | PR #202 (#83): template reason at once, AI reason cross-fades in without moving the buttons; a reason with a banned term, wrong length or no history link is dropped and the template stays. No live DeepSeek run is recorded |
| My Taste shows identity, bands, rules, ledger and Passport in light and dark | Met (local) | PRs #190 (#87, #89), #198 (#88), #202 (#90, #91, #92), each with light and dark screenshots. Gap: with 8 stamps or fewer, the full Passport and Want to try stamps cannot be reached (open owner item) |
| Recipe checker flags 100 % of the fixture violations | Met | PR #197 (#93): 5 of 5 AC-07-24 fixtures flagged; 1,229 tests; each of 10 removed checks turns tests red |
| Evaluation harness runs end to end on synthetic data | Met | PR #190 (#94): synthetic 30 raters → decision table; 1 or 2 raters → "descriptive pilot, no verdict". PR #201 (#99): a synthetic 12-rater export through `npm run eval:score` (1,800 score rows) into `evaluate.py` |

## What shipped

| Issue | What | PR |
|---|---|---|
| #81 | Swipe detail sheet with "I'm eating this now" | #198 (wave s5-2) |
| #82 | Picks Refreshed sheet and My Taste badge | #202 (wave s5-3) |
| #83 | Why this: template reasons, batched AI reasons, banned terms, Report this reason | #202 |
| #84 | Swaps on Today cards | #190 (wave s5-1) |
| #85 | "How was it?": no prompt by owner decision; feedback from Recently eaten on My Taste | #198 |
| #86 | Feedback answers: Loved, It was fine ("Noted." with Undo), Not for me with reason chips | #198 |
| #87 | My Taste screen: identity card, share, badge clear, error state, dark mode | #190 |
| #88 | Comfort-zone bands, explainer and Show all flavors | #198 |
| #89 | My rules: summary row and editing screen | #190 |
| #90 | Lists: Loved, Want to try, Not for me | #202 |
| #91 | Passport section and full Passport | #202 |
| #92 | Settings: name, account and sign out | #202 |
| #93 | Recipe rule checker with the shared lexicon | #197 (own PR: safety) |
| #94 | Evaluation harness: splits, NDCG@6, hit rate@3, bootstrap CIs, Wilcoxon + Holm | #190 |
| #95 | Rating tool annotation mode for the 40-dish study | #198 |
| #96 | LLM labelling for shellfish, egg and soy behind a spot-check gate | #200 (own PR: safety, live DB). **Built, not done:** the owner's draft run and 300-row spot check are still to come; the issue stays open |
| Added #193 | Eat this idempotency key: a retried request never logs a second meal or stamp | #194 (own PR: safety, live DB) |
| Added | Five Claude Code and git hooks | #196 |
| Added | e2e never calls the real DeepSeek API | #199 |
| Sprint 6 #99 | Region-only and popular baseline rankers plus offline scoring export | #201 (pulled forward) |
| Sprint 6 #112 | Product metric views M1–M9 over `app_events` | #202 (pulled forward) |
| #97 | This close | branch `docs/97-sprint-5-close` |

15 of the 17 planned issues are closed; #96 waits for the owner's spot check and #97 is this close. Two Sprint 6
issues (#99, #112) and one new safety fix (#193) were also merged.

## Defaults awaiting the owner

The code runs with these defaults until the owner says otherwise. Each is listed in the owner checklist (issue #195)
and has no row in [`../decisions.md`](../decisions.md).

| Source | Default |
|---|---|
| #84 (PR #190) | `home_moved` is true only when the Taste of home guarantee moves to the other segment. |
| #89 (PR #190) | "No rules set" shows when there are no dietary rules and no skips, even with heat set. |
| #87 (PR #190) | Share text: "I'm open to anything." for the no-standout tag; "an" before a vowel. |
| #94 (PR #190) | Dev/eval split and bootstrap seeds as in the evaluation plan (41001, 41002); below 8 evaluation users the report is a descriptive pilot. |
| #81 (PR #198) | Undo on the stamp toast from "I'm eating this now" undoes the meal only; the swipe's eat action stays (nav-bar Undo). |
| #88 (PR #198) | "Changed" compares the newest snapshot with the one seen at the last `my_taste_opened`. The end labels of the 9 non-default dimensions (`src/features/bands/wording.ts`) need wording review. The live config weights 15 dimensions, the PRD says 11; the screen follows the config. |
| #95 (PR #198) | All 16 dimensions are rated, bitter included; an "I haven't eaten this" skip; no analytics events in annotation. |
| #93 (PR #197) | Fish recipes are checked against fish and shellfish terms; "Check the label" marks show only for the user's own rules; an ingredient with no Latin letters is unknown composition and blocks the recipe when the user has any rule or skip; an empty ingredient list always blocks. |
| #96 (PR #200) | The spot check samples mains only, but passing it releases the rule's `compatible` labels on all dishes; a rule with fewer than 100 `compatible` mains never loads them; LLM labels are skipped where vegan, vegetarian or fish already has a definition-based status; versions `llm-allergens-v1` and `dietary-label-v1`. |
| #99 (PR #201) | `full` keeps `rankToday`'s favourite-concept penalty; `popular` is a dense rank with the language-edition tie-break; test sessions are excluded from scores and popularity counts. |
| #90 (PR #202) | Loved rows show the date; device time zone; a dish gone from the catalog is left out of rows and counts. |
| #91 (PR #202) | "See all" shows only above 8 stamps; outline stamps leave out dishes that are now ineligible (the #90 list shows all). |
| #83 (PR #202) | Start over deletes `reason_reports`; reporting the template reason hides it; template words and thresholds (texture 0.65, lean 0.6) are first guesses. |
| #82 (PR #202) | The visual title is the sheet title for screen readers only; `picks_refreshed_shown` is logged on the server; a sparkles icon was added to the UI kit. |
| #92 (PR #202) | A text "Settings" bar button (no gear icon); no tab bar on Settings; Sign out signs out this device only. |
| #112 (PR #202) | Metrics cover all users and all time, with no test-account filter; M7 is adapted to Recently eaten (answered ÷ opened). |

## Live database

Every migration reached live through an owner-approved manual run; none was applied by a merge or the weekly run.
Applied during Sprint 5, according to the coordinator's handoff notes (this close did not query the live database):

| When | Migrations | Order relative to the merge |
|---|---|---|
| 2026-12-19 | The five Sprint 4 migrations `20261219170000` to `20261219191000` | Live then had 19 |
| 2026-12-19 | `20261219220000_meal_logs_idempotency_key` (#194) | Before the merge, as the PR required |
| 2026-12-19 | `20261219224000_feedback_signal_ids`, `20261219225000_study_annotation_dishes` (wave 2) | Before the merge of #198; renumbered from 211000 and 213000 first |
| 2026-12-20 | `20261220000000_reason_reports`, `20261220010000_dietary_llm_labels`, `20261220060000_metric_views` | **After** the merges of #200 and #202 (see Lessons) |

All 25 migrations of Sprint 1–5 are live. Sprint 6 wave 1's `20261220070000` and `20261220090000` were applied on
2026-12-20 before #203 merged; they belong to the Sprint 6 close.

## What slipped, and why

- **#96 is not done.** The labelling step and its gate are merged, but the owner's draft run (about 200 DeepSeek calls)
  and the three 100-row spot checks have not happened, so no LLM label is live and soy and egg stay mostly `unknown`.
- **Preview-deploy checks** are again not recorded; every e2e run used the local stack.
- **The "How was it?" prompt was dropped by the owner** before it shipped: feedback moved to Recently eaten on My
  Taste, and the feedback ACs, `backlog.yaml` and DESIGN 6.7 were rewritten (PR #198).
- **Passport reachability.** "See all" appears only above 8 stamps, so a new user cannot open the full Passport or the
  Want to try stamps. Left as an open owner item.
- **Missing screenshots.** The DESIGN §10 screenshots for Why this (#83) were not captured.

## Lessons

- **A standalone PR's live migration made in-flight wave migrations "older".** #194's `20261219220000` reached live
  first; wave 2's `211000` and `213000` then sorted before it, and `flavor-pipeline migrate` refuses an older pending
  version. They were renumbered to `224000` and `225000` (contents unchanged) before being applied. It happened again in
  Sprint 6: `20261220050000_account_reset` became `090000` to follow wave 3's `060000`. Rule: give wave migrations
  versions above any standalone PR's, or renumber before applying.
- **A wave PR merged before its live migrations.** #202 (and #200 before it) merged while `000000`, `010000` and
  `060000` were not yet on live, so for a short time `main` held code that needed tables live did not have. They were applied
  right after, with the owner's approval. Rule: a PR whose code needs a migration merges only after the coordinator
  says "applied".
- **gitleaks flagged test UUIDs.** Fixed test UUIDs in #194 had `KEY` in their names, which the secrets scan read as keys. They
  were renamed and the PR's single commit was rewritten and force-pushed (the scan covers the full git history).
- **e2e inherited a real `DEEPSEEK_API_KEY` from the shell.** While building #83, the first local e2e run made at least
  one real, billed reasons call. PR #199 starts the e2e web server with an empty key; a running `npm run dev` started
  with the key is still reused, so stop it before e2e.
- **Time-of-day-dependent e2e.** The Recently eaten test seeded a meal "3 hours ago" and expected "Today", which fails
  just after midnight. It now seeds a meal eaten just now (commit `57eda42`, in #202).
- **A shared contract change broke other branches' exact-call assertions.** After #194 every Eat this request carries
  an idempotency key, so the unit tests of #81 (Swipe detail) and #91 (Want to try Eat this) that matched the exact request failed until
  the wave added the key (commits `82ea41d`, `167cfda`).
- **Usage limits and the stack lock.** All four wave 2 agents hit the usage limit once and were resumed by new agents;
  a stopped agent can leave the local stack lock behind. The `subagent-cleanup` hook (PR #196) now warns a finishing
  agent to stop the stack and release the lock.

## What to change

- Number migrations so that standalone PRs and waves cannot collide: one version block per wave, above every
  standalone PR already applied on live.
- Merge a PR that needs a migration only after "applied"; write that order in the PR body (as #203 does).
- Never name a test constant `KEY`, `TOKEN` or `SECRET` unless it is meant to look like one.
- Keep e2e independent of the clock and of the shell's environment.
- When one PR changes a shared request shape, list the branches that assert on it and fix them in the same wave.
- Record a preview-deploy check once a wave is live.
