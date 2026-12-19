# 04 · Feedback and learning

| | |
|---|---|
| Status | Build in v1 |
| Source | design.md §7.7, §8.3, §9.3 (steering), §10, §17; prototype screens [feedback sheet](../design/reference/light/feedback-sheet.png), [Not for me reasons](../design/reference/light/feedback-not-for-me-reasons.png), [card menu](../design/reference/light/today-card-menu.png), [eating toast](../design/reference/light/today-eating-toast.png); audit rows K10, C18, C22 |
| Depends on | 02 (Eat this, card menu), 03 (swipe signals), 05 (ledger, bands), 11 (engine update rules) |

## Summary

The taste model learns only from what users do with food. After **Eat this**, the app asks once "How was the {dish}?"
(Loved it · It was fine · Not for me, with optional reasons) from the meal's row in My Taste → Passport → Recently eaten; the app never asks on its own. On any Today card the user can also say Not for me,
Too spicy, Too mild or Too heavy. These are the only ways to steer flavour ranges (PRD §6.3); each is one tap and
undoable, and the effect shows up later in picks and on the tolerance bands, never as numbers.

## User stories

1. As someone who just ate a recommended dish, I want to say in one tap how it was, so that the next picks fit me better. (P6, P7 choose recipes by other cooks' feedback; "I roughly know how, but I don't know how it will taste." P7)
2. As someone who did not like a dish, I want to say why in plain words (too spicy, too heavy…), so that the app does not overreact and drop a whole cuisine.
3. As someone who does not want to be nagged, I want feedback to wait where my eaten dishes are kept instead of popping up when I open the app, so that feedback never feels like a survey. (P3)
4. As someone who tapped the wrong answer, I want to undo it, so that a mistake does not change my picks. (PRD §6.4)

## Acceptance criteria

**Recently eaten and the "How was it?" sheet** (rewritten 2026-12-19: the automatic prompt on app open is removed, see decisions.md)

- AC-04-01 (rewritten 2026-12-19, owner decision): Given My Taste, then the Passport section lists Recently eaten meals (last 7 days, not undone, newest first, at most 10); each row shows the dish name and day and a "How was it?" button, or the answer already given; tapping it opens the feedback sheet: "How was the {dish name}?" with the subtitle "It helps us pick better next time." and three full-width buttons: Loved it, It was fine, Not for me (same answers, reasons, toasts and Undo as AC-04-05 to AC-04-09).
- AC-04-02 (rewritten 2026-12-19, replaces the automatic prompt on app open): Given the user opens the app, then no feedback sheet, badge or reminder appears on its own; feedback is reached only from Recently eaten.
- AC-04-03 (rewritten 2026-12-19): Given the sheet is closed without an answer (swipe down, scrim, Escape), then nothing is stored and the row keeps its "How was it?" button; given an answer, the row shows it (Loved it, It was fine or Not for me) instead of the button.
- AC-04-04 (rewritten 2026-12-19, replaces the 7-day prompt expiry): Given a meal eaten more than 7 days ago, then it is no longer listed in Recently eaten; its stamp and any answer stay, and nothing is recorded.
- AC-04-05: Given the user taps Loved it, then the dish goes to the Loved list (removed from Want to try if present), the sheet closes, and a toast says "Added to Loved." with Undo for 5 s.
- AC-04-06: Given the user taps It was fine, then the answer is stored as a neutral observation (it is informative, not missing and not negative), the dish keeps its stamp, the sheet closes, no list changes, and a toast says "Noted." with Undo for 5 s (PRD rule 4).
- AC-04-07: Given the user taps Not for me, then the sheet shows the optional question "What didn't work?" with toggle chips Too spicy, Too mild, Too heavy, Too sour, Not my thing, and a Done button. Done is enabled with zero chips selected.
- AC-04-08: Given Done, then the dish goes to the Not for me list with the selected reasons, keeps its Passport stamp (the Passport records what was eaten, not what was liked), and a toast says "Got it. We'll show fewer dishes like this." with Undo for 5 s.
- AC-04-09: Given Undo on any feedback toast, then the answer, its reasons and any list move are fully reverted, and the row in Recently eaten shows its "How was it?" button again.

**Card feedback (Today ⋯ menu)**

- AC-04-10: Given "Too spicy", "Too mild" or "Too heavy" on a card, then a signal scoped to that dish's dimension is stored and a toast confirms in plain words ("Noted: too spicy. We'll keep the heat lower.") with Undo; the card stays.
- AC-04-11: Given "Not for me" on a card, then a negative signal is stored, the dish goes to the Not for me list, and a toast "Got it. We'll show fewer dishes like this." offers Undo (the card replacement is specified in 02).

**When learning takes effect**

- AC-04-12: Given any feedback or card signal, then it changes the profile used for picks at the next Today refresh or the next Picks Refreshed, whichever comes first; already-shown picks are not reshuffled (except Not for me, which removes the dish at once).
- AC-04-13: Given "Too mild" while the user's heat setting is already the ceiling for that dish (07), then the toast adds "Want more heat? Change it in My rules." with a link to My rules.
- AC-04-14: Given "It was fine" or "Loved it", then no wording on screen ever shows a score, rating number or percentage.
- AC-04-15: Given a signal is undone (toast or ledger), then the engine recomputes as if it never happened (signals are replayed from the event log, so every signal is reversible).

## Out of scope (v1)

- Free-text explanations ("loved the crispy skin") and their parsing into scoped claims (research E7); planned after v1 evaluation.
- Push notifications or email reminders for feedback (Q17).
- Star ratings, numeric scales, photo upload, public reviews (participants distrust review systems: P4, P5, P6).
- Feedback on dishes not logged with Eat this (except card signals on Today and Swipe actions).

## Data dependencies

- Reads: `meal_logs` (dish_id, eaten_at, undone_at) for Recently eaten; `feedback` for the answer already given.
- Writes: `feedback` (meal_log_id, rating: `loved` / `fine` / `not_for_me`, reasons[], answered_at, undone_at), `user_signals` (kind, dish_id, scope dimension, source: `feedback` / `card` / `swipe`, created_at, undone_at), ledger rows.
- Engine: update rules per signal kind (positive, neutral, negative, `too_much(dim)`, `too_little(dim)`), replayed from `user_signals`; reason chips map to scoped signals: Too spicy → too_much(chili_heat), Too mild → too_little(chili_heat), Too heavy → too_much(richness), Too sour → too_much(sour_citrus and sour_ferment), Not my thing → whole-dish negative only.
- Model evaluation (11) uses `feedback` as post-consumption enjoyment (ordinal: Not for me < Fine < Loved). Uneaten dishes are never treated as disliked.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `feedback_opened` | `meal_log_id`, `source` (`recently_eaten`) | M7 |
| `feedback_submitted` | `meal_log_id`, `rating`, `reasons`, `n_reasons` | M7, model evaluation |
| `feedback_undone` | `meal_log_id` | M8 |
| `card_signal` / `card_signal_undone` | see 02 | M7, M8 |

## Open questions

1. ~~**Prompt timing** (Q17, PRD open question 1).~~ Decided by the owner on 2026-12-19: no automatic prompt and no notifications; feedback is reached from Recently eaten on My Taste.
2. Should "Loved it" also offer optional chips (e.g. "Loved the heat")? *Default: no in v1; positive reasons come with free-text feedback after v1.*
3. ~~Expiry after 7 days.~~ Replaced on 2026-12-19: Recently eaten lists the last 7 days (AC-04-04).
