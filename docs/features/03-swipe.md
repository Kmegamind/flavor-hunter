# 03 · Swipe

| | |
|---|---|
| Status | Build in v1 |
| Source | design.md §8.1–8.6, §10, §12; prototype screens [start](../design/reference/light/swipe-start.png), [dragging](../design/reference/light/swipe-dragging.png), [mid batch](../design/reference/light/swipe-mid-batch.png), [detail sheet](../design/reference/light/swipe-detail-sheet.png), [enriching](../design/reference/light/swipe-enriching-busy.png), [out of cards](../design/reference/light/swipe-out-of-cards.png), [picks refreshed: calculating](../design/reference/light/picks-refreshed-calculating.png), [picks refreshed: sheet](../design/reference/light/picks-refreshed-sheet.png), [tab dot](../design/reference/light/swipe-after-refresh-tab-dot.png); audit rows S1–S13, §10, D1, D2, D3 |
| Depends on | 07 (eligibility), 11 (engine, catalog), 08 (enrichment), 05 (ledger, bands), 06 (Eat this from the detail sheet) |

## Summary

Swipe builds taste confidence when the user is not hungry. Cards come in batches of 10 dishes from many cuisines;
the user swipes left (Nope), up (Curious) or right (Want to try), or taps the matching buttons. Nothing is applied
until card 10; then the profile updates in bulk and a **Picks Refreshed** moment says in plain words what changed.
How that moment looks (audit §10 options A/B/C) is decided in DESIGN; this PRD only requires that the change is clearly shown.

## User stories

1. As someone who keeps ordering the same few dishes, I want to flip through dishes from many cuisines, so that I discover new food that matches what I love. (P1, P2, P6; "I don't think I would have ordered that on my own." P2)
2. As someone unsure about a dish, I want a "not sure, but tell me more" option, so that I can show openness without committing. (P1, P2, P3, P6)
3. As someone teaching the app, I want to see how far I am in the batch and when my picks will refresh, so that ten cards feel short and worth it. (H6 indirect: P2, P6, P7)
4. As someone who mis-swiped, I want to undo the last swipe within the batch, so that a slip does not teach the app the wrong thing.
5. As someone who finished a batch, I want to see in plain words what changed and jump to new picks, so that I see the payoff of teaching the app.
6. As someone who is eating a dish I just saw, I want to say so from the card's detail, so that it is logged and stamped like on Today.

## Acceptance criteria

**Batch**

- AC-03-01: Given the user opens Swipe with no batch in progress, then a new batch of 10 eligible dishes is built: 6 mains, 2 snacks/small plates/sides, 2 desserts/sweets when available (any course is allowed in Swipe), spread across cuisines, with never two dishes from the same country in a row.
- AC-03-02: Given batch building, then every card passes the user's rules in 07 (strict rules, heat ceiling, numbing, skips) and excludes dishes already seen in an earlier batch, in any ledger list, or stamped. **[safety]**
- AC-03-03: Given acquired-taste dishes (catalog flag `gated`, e.g. strongly fermented fish), then they appear only after the user has made at least 3 Curious swipes in total (openness signal).
- AC-03-04: Given fewer than 10 eligible unseen dishes, then the batch is as long as what remains; given none, the out-of-cards state shows (see States).
- AC-03-05: Given a batch in progress, when the user leaves Swipe or closes the app, then on return the batch resumes at the same card with earlier swipes kept (stored on the server).

**Card and actions**

- AC-03-06: Given a card, then it shows image tile, flag + place, name, native-script name when known, a description of up to 3 lines, an ingredients line, up to 3 flavour words, and diet tags, in the same order and wording rules as the Today card; the next card peeks behind it.
- AC-03-07: Given the user drags the card, then it follows the finger and a label fades in by direction: left "Nope", up "Curious", right "Want to try". It commits past 35 % of screen width (horizontal), 25 % of screen height (up), or a flick faster than 800 pt/s; otherwise it springs back and nothing is recorded.
- AC-03-08: Given the three round buttons below the card (Nope ×, Curious ?, Want to try ♥, each with a text label and a 44 pt minimum target), when tapped, then they do exactly what the matching swipe does.
- AC-03-09: Given a desktop keyboard, then ← = Nope, → = Want to try, ↑ = Curious, Enter opens the detail sheet, Backspace or Cmd/Ctrl+Z undoes.
- AC-03-10: Given Reduce Motion is on, then cards do not rotate or fly; the card fades out and the next fades in.
- AC-03-11: Given a swipe commits, then the action is stored as a pending batch action (not yet applied to the profile), the progress advances, and the next card shows.

**Progress and undo**

- AC-03-12 (rewritten 2026-12-21, owner decision): Given a batch, then a 10-segment progress bar and the visible caption "{n} of 10 · Your picks refresh at 10" are shown under the title; each done segment takes the colour of the action taken on that card (Want to try, Not for me, Had it, Eat this; DESIGN 5.8), and colour is never the only cue: after each action a line under the caption reads "Just now: {action} · {dish}" until the next action, Undo or the end of the batch, and an Undo button within thumb reach (lower third of the screen, beside the action row) does what the navigation-bar Undo of AC-03-13 does.
- AC-03-13: Given at least one swipe in the current batch, when the user taps Undo (navigation bar), then the last action is removed, its card returns to the top, and progress steps back. Given no swipe yet in the batch, Undo is disabled.
- AC-03-14: Given the batch has been applied (after card 10), then Undo cannot reach into it; corrections go through the ledger (05).

**Detail sheet**

- AC-03-15: Given the user taps the card, then a sheet opens with a larger card, the full description, "What goes in" (ingredients grouped as base / main / finish), the three action buttons and an "I'm eating this now" text button.
- AC-03-25: Given a dish with a catalog `origin_kind`, then the detail sheet shows an "Origin" block under the description: the place (flag and display name from the places table), the kind in words ("Traditional", "Fusion", "Diaspora", "Modern", or "Eaten across" for `shared`) followed by "Inspired by {place}, {place}" when `inspired_by` is not empty, and the `origin_story` (1–3 sentences) when there is one. Given no kind, then no Origin block is shown. The same card and place-line rules as Today apply (AC-02-33, AC-02-34).
- AC-03-16: Given "I'm eating this now", then it counts as the card's action (strong positive), fills the progress segment, and follows the Eat this flow in 02 (meal log, stamp, toast with Undo, a Recently eaten row for feedback).

**Picks Refreshed**

- AC-03-17: Given the 10th action, then the pending actions are applied in one update (Nope → Not for me list; Want to try → Want to try list; Curious → openness signal only, no list), a new profile snapshot is stored, and the Picks Refreshed moment shows within 1.5 s.
- AC-03-18 (rewritten 2026-12-21, owner decision): Given the moment, then it shows the title "Picks refreshed"; a "What we learned" block of 1–3 sentences built by template only from this batch's actions, naming up to two of the batch's dishes (e.g. "You saved 7 dishes to try, like {A} and {B}.", "We'll show fewer dishes like {C}."; no AI, no added wait); then 1–2 plain change lines from templates (e.g. "You're warming up to sour.", "Heat: you're fine with more heat than we thought."), or "Your taste is steady. Your picks are still a good fit." when no band changed meaningfully; and two buttons: "See new picks" (opens Today and refreshes picks) and "Keep swiping" (starts the next batch). Given no band changed, then the moment is a half-height sheet sized to its content, with no large empty area; given a band changed, it is the large sheet with that band (DESIGN 6.6).
- AC-03-19: Given a refresh happened, then the My Taste tab shows a dot badge until My Taste is opened, and changed bands show a "Changed" caption on the next My Taste visit (05).

**States**

- AC-03-20: Given no eligible unseen dishes, then the screen shows "You've seen everything for now. New dishes arrive tomorrow." with a "Back to Today" button.
- AC-03-21: Given the first ever visit to Swipe, then a one-time tip shows the three directions with their labels; it disappears after the first action and never shows again.
- AC-03-22: Given AI enrichment (native name, better description) is not yet ready, then cards show catalog text at once and update in place; no loader covers the card.
- AC-03-23: Given saving an action fails, then the card returns to the top, a toast says "Couldn't save that swipe. Try again.", and progress does not advance.
- AC-03-24: Given a rule is added in My rules during a batch, then any remaining card that breaks it is removed from the batch before it can show. **[safety]**

## Out of scope (v1)

- Choosing a cuisine or filtering the deck; infinite (non-batched) swiping; streaks or daily quotas.
- Showing Curious dishes as a list (Q2); a Curious-specific tag on Today (design.md §17: probability boost only).
- Decorative "calculating" overlay (audit A13); the exact Picks Refreshed visual (DESIGN).

## Data dependencies

- Reads: eligible catalog dishes (07), user profile snapshot, seen-dish set, ledger, stamps, openness (count of Curious actions).
- Writes: `swipe_batches` (batch_id, dish order, started_at, completed_at), `swipe_actions` (batch_id, position, dish_id, action, input, created_at, undone_at), on completion `user_signals` + ledger rows + `taste_profile_snapshots` (before/after, for change lines and band animation).
- Engine: `buildBatch(user, seed)`, `applyBatch(user, actions) → {profile, changedDims}`, change-line templates keyed by dimension and direction.
- AI: enrichment for the 10 dishes (08), cached per dish.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `swipe_batch_started` | `batch_id`, `n_cards`, `batch_index` (1st, 2nd…) | M5 |
| `swipe_action` | `batch_id`, `position`, `dish_id`, `action` (`nope` / `curious` / `want` / `eat`), `input` (`gesture` / `button` / `keyboard` / `sheet`), `meal_role` | M5 |
| `swipe_undone` | `batch_id`, `position` | M8 (mis-tap proxy) |
| `swipe_detail_opened` | `dish_id` | — |
| `swipe_batch_completed` | `batch_id`, `duration_ms`, `counts` by action | M5, M6 |
| `picks_refreshed_shown` | `batch_id`, `n_changed_dims`, `steady` | M6 |
| `picks_refreshed_choice` | `choice` (`see_new_picks` / `keep_swiping` / `dismissed`) | M6 |
| `swipe_out_of_cards` | — | — |

## Open questions

1. **Right-swipe label** (Q1): "Like" (prototype) or "Want to try" (design.md, PRD)? *Default: "Want to try"; it says what happens (the dish goes on a list).*
2. **Where Curious and right swipes go** (Q2): *Default: right swipes → Want to try list; Curious → hidden openness signal, no list.*
3. Batch mix 6 / 2 / 2 (prototype) is a heuristic. *Default: keep; review after the first friends' week using `swipe_action` by `meal_role`.*
4. "New dishes arrive tomorrow" promises something the catalog may not do. *Default: keep the copy only if the catalog grows; otherwise "You've seen every dish that fits your rules. Check back after the next update."*
