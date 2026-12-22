# 03 · Swipe

| | |
|---|---|
| Status | Build in v1 |
| Source | design.md §8.1–8.6, §10, §12; prototype screens [start](../design/reference/light/swipe-start.png), [dragging](../design/reference/light/swipe-dragging.png), [mid batch](../design/reference/light/swipe-mid-batch.png), [detail sheet](../design/reference/light/swipe-detail-sheet.png), [enriching](../design/reference/light/swipe-enriching-busy.png), [out of cards](../design/reference/light/swipe-out-of-cards.png), [picks refreshed: calculating](../design/reference/light/picks-refreshed-calculating.png), [picks refreshed: sheet](../design/reference/light/picks-refreshed-sheet.png), [tab dot](../design/reference/light/swipe-after-refresh-tab-dot.png); audit rows S1–S13, §10, D1, D2, D3 |
| Depends on | 07 (eligibility), 11 (engine, catalog), 08 (enrichment), 05 (ledger, bands), 06 (Eat this from the detail sheet) |

## Summary

Swipe builds taste confidence when the user is not hungry. Cards come in batches of 10 dishes from many cuisines;
Swipe has two jobs: **discover** dishes the user has not eaten (right: Want to try; left: Not for me) and **rate** dishes
the user has eaten (up, or the Had it button: the card turns to "How was it?" with Loved it / It was fine / Not for me).
Had it never logs a meal or stamps the Passport (PRD rule 5). Nothing is applied until card 10; then the profile updates in bulk and a **Picks Refreshed** moment says in plain words what changed.
How that moment looks (audit §10 options A/B/C) is decided in DESIGN; this PRD only requires that the change is clearly shown.

## User stories

1. As someone who keeps ordering the same few dishes, I want to flip through dishes from many cuisines, so that I discover new food that matches what I love. (P1, P2, P6; "I don't think I would have ordered that on my own." P2)
2. As someone who has eaten a dish on a card, I want to say "I've eaten this" and how it was, so that the app learns from what I actually know, not only from what I fancy. (rewritten 2026-12-21, owner decision; the answers mirror the rating study, AC-11-32)
3. As someone teaching the app, I want to see how far I am in the batch and when my picks will refresh, so that ten cards feel short and worth it. (H6 indirect: P2, P6, P7)
4. As someone who mis-swiped, I want to undo the last swipe within the batch, so that a slip does not teach the app the wrong thing.
5. As someone who finished a batch, I want to see in plain words what changed and jump to new picks, so that I see the payoff of teaching the app.
6. As someone who is eating a dish I just saw, I want to say so from the card's detail, so that it is logged and stamped like on Today.

## Acceptance criteria

**Batch**

- AC-03-01: Given the user opens Swipe with no batch in progress, then a new batch of 10 eligible dishes is built: 6 mains, 2 snacks/small plates/sides, 2 desserts/sweets when available (any course is allowed in Swipe), spread across cuisines, with never two dishes from the same country in a row.
- AC-03-02: Given batch building, then every card passes the user's rules in 07 (strict rules, heat ceiling, numbing, skips) and excludes dishes already seen in an earlier batch, in any ledger list, or stamped. **[safety]**
- AC-03-03 (rewritten 2026-12-21, owner decision): Given acquired-taste dishes (catalog flag `gated`, e.g. strongly fermented fish), then they appear only once the user's **openness count** is at least 3. The openness count is the number of standing (not undone) Swipe actions in applied batches that are Want to try, or Had it answered Loved it, summed over all batches; It was fine, Not for me and "I'm eating this now" do not count. The threshold lives in engine config, not code. Why: both actions say "I would eat this" (one before, one after eating), so they replace Curious as the openness signal without a new control (research synthesis §2.1 A9: openness is learned from behaviour, never asked); counting only applied batches keeps it a pure function over `swipe_actions` that stores nothing new, so Undo stays exact (synthesis §5 S9).
- AC-03-04: Given fewer than 10 eligible unseen dishes, then the batch is as long as what remains; given none, the out-of-cards state shows (see States).
- AC-03-05: Given a batch in progress, when the user leaves Swipe or closes the app, then on return the batch resumes at the same card with earlier swipes kept (stored on the server).

**Card and actions**

- AC-03-06: Given a card, then it shows image tile, flag + place, name, native-script name when known, a description of up to 3 lines, an ingredients line, up to 3 flavour words, and diet tags, in the same order and wording rules as the Today card; the next card peeks behind it.
- AC-03-07 (rewritten 2026-12-21, owner decision): Given the user drags the card, then it follows the finger and a label fades in by direction: left "Not for me", up "Had it", right "Want to try". It commits past 35 % of screen width (horizontal), 25 % of screen height (up), or a flick faster than 800 pt/s; otherwise it springs back and nothing is recorded. A committed left or right drag records the action and the card flies off; a committed up drag records nothing yet and opens the Had it answer side (AC-03-26).
- AC-03-08 (rewritten 2026-12-21, owner decision): Given the three round buttons below the card, in this order: Not for me (×), Had it (fork and knife), Want to try (♥), each with a text label and a 44 pt minimum target, when tapped, then they do exactly what the matching swipe does. There is no Skip action; tapping the card opens the detail sheet (AC-03-15).
- AC-03-09 (rewritten 2026-12-21, owner decision): Given a desktop keyboard and the card's front, then ← = Not for me, → = Want to try, ↑ = Had it (opens the answer side), Enter opens the detail sheet, Backspace or Cmd/Ctrl+Z undoes. Given the answer side (AC-03-26), then 1 = Loved it, 2 = It was fine, 3 = Not for me; ↑ / ↓ move focus between the three answers and Enter or Space chooses the focused one; Escape backs out (AC-03-27); ← and → do nothing.
- AC-03-10: Given Reduce Motion is on, then cards do not rotate or fly; the card fades out and the next fades in.
- AC-03-11: Given a swipe commits (for Had it: given an answer is chosen), then the action is stored as a pending batch action (not yet applied to the profile), the progress advances, and the next card shows.

**Progress and undo**

- AC-03-12 (rewritten 2026-12-21, owner decision): Given a batch, then a 10-segment progress bar and the visible caption "{n} of 10 · Your picks refresh at 10" are shown under the title; each done segment takes the colour of the action taken on that card (Want to try, Not for me, Had it, Eat this; DESIGN 5.8), and colour is never the only cue: after each action a line under the caption reads "Just now: {action} · {dish}" until the next action, Undo or the end of the batch, and an Undo button within thumb reach (lower third of the screen, beside the action row) does what the navigation-bar Undo of AC-03-13 does.
- AC-03-13: Given at least one swipe in the current batch, when the user taps Undo (navigation bar), then the last action is removed, its card returns to the top, and progress steps back. Given no swipe yet in the batch, Undo is disabled.
- AC-03-14: Given the batch has been applied (after card 10), then Undo cannot reach into it; corrections go through the ledger (05).

**Detail sheet**

- AC-03-15 (rewritten 2026-12-21, owner decision): Given the user taps the card, then a sheet opens with a larger card, the full description, "What goes in" (ingredients grouped as base / main / finish), the three action buttons (Not for me, Had it, Want to try) and an "I'm eating this now" text button. Not for me and Want to try act as on the card and close the sheet; Had it closes the sheet and shows the card's answer side (AC-03-26).
- AC-03-25: Given a dish with a catalog `origin_kind`, then the detail sheet shows an "Origin" block under the description: the place (flag and display name from the places table), the kind in words ("Traditional", "Fusion", "Diaspora", "Modern", or "Eaten across" for `shared`) followed by "Inspired by {place}, {place}" when `inspired_by` is not empty, and the `origin_story` (1–3 sentences) when there is one. Given no kind, then no Origin block is shown. The same card and place-line rules as Today apply (AC-02-33, AC-02-34).
- AC-03-16: Given "I'm eating this now", then it counts as the card's action (strong positive), fills the progress segment, and follows the Eat this flow in 02 (meal log, stamp, toast with Undo, a Recently eaten row for feedback).

**Picks Refreshed**

- AC-03-17 (rewritten 2026-12-21, owner decision): Given the 10th action, then the pending actions are applied in one update, a new profile snapshot is stored, and the Picks Refreshed moment shows within 1.5 s. Each action applies:
  - Want to try → Want to try list; a positive signal at swipe strength.
  - Not for me (not eaten) → Not for me list; a weak negative signal at swipe strength (the user has not eaten it).
  - Had it, Loved it → Loved list; a positive signal at Had-it strength.
  - Had it, It was fine → no list; a neutral signal (it adds confidence to the current bands and never moves them, as AC-04-06).
  - Had it, Not for me → Not for me list; a negative signal at Had-it strength.
  - I'm eating this now → no list; a positive signal at full strength (AC-03-16).

  Signal strength, strongest positive to strongest negative: **Loved it (had it) = I'm eating this now > Want to try > It was fine > no action (0) > Not for me (not eaten) > Not for me (had it)**. It was fine sits above 0 because it is informative (the dish fits the current band) although it moves nothing. The numbers live in engine config (`engine_config.profile`: per-kind weight × per-source weight, with Had-it answers as their own source), never in code. Why this order: a judgement after eating is stronger evidence than a guess before it, so Had-it answers outweigh Want to try and Not for me (not eaten) of the same direction, which keeps the existing rule that a swipe is a quicker, weaker judgement than post-meal feedback; and an uneaten dish is never treated as strongly disliked (04 Data dependencies). Familiarity (eaten) and liking (the answer) stay separate, as the research synthesis asks of any "dishes you've had" signal (§2.1 A7). Had it never writes a meal log or a Passport stamp, whatever the answer (AC-03-29).
- AC-03-18 (rewritten 2026-12-21, owner decision): Given the moment, then it shows the title "Picks refreshed"; a "What we learned" block of 1–3 sentences built by template only from this batch's actions, naming up to two of the batch's dishes (e.g. "You saved 7 dishes to try, like {A} and {B}.", "We'll show fewer dishes like {C}."; no AI, no added wait); then 1–2 plain change lines from templates (e.g. "You're warming up to sour.", "Heat: you're fine with more heat than we thought."), or "Your taste is steady. Your picks are still a good fit." when no band changed meaningfully; and two buttons: "See new picks" (opens Today and refreshes picks) and "Keep swiping" (starts the next batch). Given no band changed, then the moment is a half-height sheet sized to its content, with no large empty area; given a band changed, it is the large sheet with that band (DESIGN 6.6).
- AC-03-19: Given a refresh happened, then the My Taste tab shows a dot badge until My Taste is opened, and changed bands show a "Changed" caption on the next My Taste visit (05).

**States**

- AC-03-20: Given no eligible unseen dishes, then the screen shows "You've seen everything for now. New dishes arrive tomorrow." with a "Back to Today" button.
- AC-03-21 (rewritten 2026-12-21, owner decision): Given the first ever visit to Swipe, then a one-time tip shows the three directions with their labels and jobs: "← Not for me", "↑ Had it: tell us how it was", "→ Want to try"; it disappears after the first action and never shows again.
- AC-03-22: Given AI enrichment (native name, better description) is not yet ready, then cards show catalog text at once and update in place; no loader covers the card.
- AC-03-23: Given saving an action fails, then the card returns to the top, a toast says "Couldn't save that swipe. Try again.", and progress does not advance.
- AC-03-24: Given a rule is added in My rules during a batch, then any remaining card that breaks it is removed from the batch before it can show. **[safety]**

**Had it** (added 2026-12-21, owner decision)

- AC-03-26: Given Had it (up drag past the threshold, the Had it button, ↑, or Had it in the detail sheet), then the card stays on top and turns to its answer side: the dish name, the question "How was it?" and three full-width buttons Loved it, It was fine, Not for me, plus a plain "Back" button. Choosing an answer records the Had it action with that answer as one pending batch action (AC-03-11), the progress advances and the next card shows. No reason chips are asked (Feedback's "What didn't work?" stays in 04). With Reduce Motion on, the card cross-fades to its answer side instead of turning (AC-03-10).
- AC-03-27: Given the answer side, when the user taps Back or presses Escape, then nothing is recorded, progress does not change, and the card returns to its front. Tapping the answer side outside its buttons does nothing; the card cannot be dragged while the answer side shows.
- AC-03-28: Given the last action in the batch is a Had it answer, when the user taps Undo, then the whole action (the Had it and its answer) is removed and the card returns to the top showing its front. Given the answer side is open when Undo is tapped, then the answer side closes without recording anything and the previous action is undone as in AC-03-13.
- AC-03-29: Given any Had it answer, then no meal log, Passport stamp, "Stamped!" toast or Recently eaten row is created; only "I'm eating this now" (AC-03-16) or Eat this elsewhere does that (PRD rule 5).

## Out of scope (v1)

- Choosing a cuisine or filtering the deck; infinite (non-batched) swiping; streaks or daily quotas.
- A Skip action (owner decision 2026-12-21: tapping the card opens the detail sheet instead).
- Reason chips after a Had it "Not for me" (they stay in 04 for meals logged with Eat this).
- Decorative "calculating" overlay (audit A13); the exact Picks Refreshed visual (DESIGN).

## Data dependencies

- Reads: eligible catalog dishes (07), user profile snapshot, seen-dish set, ledger, stamps, openness count (AC-03-03: standing Want to try and Had it → Loved it actions in applied batches).
- Writes: `swipe_batches` (batch_id, dish order, started_at, completed_at), `swipe_actions` (batch_id, position, dish_id, action: `nope` / `want` / `had` / `eat`, had_answer: `loved` / `fine` / `not_for_me` when action is `had`, input, created_at, undone_at), on completion `user_signals` + ledger rows + `taste_profile_snapshots` (before/after, for change lines and band animation).
- Engine: `buildBatch(user, seed)`, `applyBatch(user, actions) → {profile, changedDims}`, change-line templates keyed by dimension and direction.
- AI: enrichment for the 10 dishes (08), cached per dish.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `swipe_batch_started` | `batch_id`, `n_cards`, `batch_index` (1st, 2nd…) | M5 |
| `swipe_action` | `batch_id`, `position`, `dish_id`, `action` (`nope` / `want` / `had` / `eat`; `nope` is the Not for me swipe), `had_answer` (`loved` / `fine` / `not_for_me`; only when `action` is `had`), `input` (`gesture` / `button` / `keyboard` / `sheet`), `meal_role` | M5 |
| `swipe_undone` | `batch_id`, `position` | M8 (mis-tap proxy) |
| `swipe_detail_opened` | `dish_id` | — |
| `swipe_batch_completed` | `batch_id`, `duration_ms`, `counts` by action | M5, M6 |
| `picks_refreshed_shown` | `batch_id`, `n_changed_dims`, `steady` | M6 |
| `picks_refreshed_choice` | `choice` (`see_new_picks` / `keep_swiping` / `dismissed`) | M6 |
| `swipe_out_of_cards` | — | — |

## Open questions

1. ~~**Right-swipe label** (Q1).~~ Resolved by the owner on 2026-12-21: right is "Want to try", left is "Not for me", up is "Had it".
2. ~~**Where Curious and right swipes go** (Q2).~~ Resolved by the owner on 2026-12-21: Curious is removed; right swipes → Want to try list; Had it answers → Loved list, no list (It was fine) or Not for me list (AC-03-17).
3. Batch mix 6 / 2 / 2 (prototype) is a heuristic. *Default: keep; review after the first friends' week using `swipe_action` by `meal_role`.*
4. "New dishes arrive tomorrow" promises something the catalog may not do. *Default: keep the copy only if the catalog grows; otherwise "You've seen every dish that fits your rules. Check back after the next update."*
