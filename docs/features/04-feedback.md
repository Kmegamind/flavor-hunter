# 04 · Feedback and learning

| | |
|---|---|
| Status | Build in v1 |
| Source | design.md §7.7, §8.3, §9.3 (steering), §10, §17; prototype screens [feedback sheet](../design/reference/light/feedback-sheet.png), [Not for me reasons](../design/reference/light/feedback-not-for-me-reasons.png), [card menu](../design/reference/light/today-card-menu.png), [eating toast](../design/reference/light/today-eating-toast.png); audit rows K10, C18, C22 |
| Depends on | 02 (Eat this, card menu), 03 (swipe signals), 05 (My dishes lists, taste-profile tags), 11 (engine update rules) |

## Summary

The taste model learns only from what users do with food. After **Eat this**, the app asks once "How was the {dish}?"
on the shared answer scale (Crave · Would order · Wouldn't order, with the shared reason chips; 12) from the meal's
row in My Taste → Passport → Recently eaten; the app never asks on its own. On any Today card the user can also say
Not for me or pick a reason chip (02). These are the only ways to steer the profile (PRD §6.3); each is one tap and
undoable, and the effect shows up later in picks and taste-profile tags, never as numbers.
(Revised 2026-12-23: Loved it / It was fine / Not for me is retired.)

## User stories

1. As someone who just ate a recommended dish, I want to say in one tap how it was, so that the next picks fit me better. (P6, P7 choose recipes by other cooks' feedback; "I roughly know how, but I don't know how it will taste." P7)
2. As someone who did not like a dish, I want to say why in plain words (too spicy, too sweet…), so that the app does not overreact and drop a whole cuisine.
3. As someone who does not want to be nagged, I want feedback to wait where my eaten dishes are kept instead of popping up when I open the app, so that feedback never feels like a survey. (P3)
4. As someone who tapped the wrong answer, I want to undo it, so that a mistake does not change my picks. (PRD §6.4)

## Acceptance criteria

**Recently eaten and the "How was it?" sheet** (rewritten 2026-12-19: the automatic prompt on app open is removed, see decisions.md)

- AC-04-01 (rewritten 2026-12-19, owner decision): Given My Taste, then the Passport section lists Recently eaten meals (last 7 days, not undone, newest first, at most 10); each row shows the dish name and day and a "How was it?" button, or the answer already given; tapping it opens the feedback sheet: "How was the {dish name}?" with the subtitle "It helps us pick better next time." and three full-width buttons: Crave, Would order, Wouldn't order (same answers, reasons, toasts and Undo as AC-04-16, AC-04-07 to AC-04-09; revised 2026-12-23).
- AC-04-02 (rewritten 2026-12-19, replaces the automatic prompt on app open): Given the user opens the app, then no feedback sheet, badge or reminder appears on its own; feedback is reached only from Recently eaten.
- AC-04-03 (rewritten 2026-12-19; picker exception added 2026-12-26, coordinator default): Given the sheet is closed without an answer (swipe down, scrim, Escape), then no answer is stored and the row keeps its "How was it?" button; a skip term or version choice already confirmed in a picker before closing stays (AC-04-07, AC-04-17); given an answer, the row shows it (Crave, Would order or Wouldn't order) instead of the button.
- AC-04-04 (rewritten 2026-12-19, replaces the 7-day prompt expiry): Given a meal eaten more than 7 days ago, then it is no longer listed in Recently eaten; its stamp and any answer stay, and nothing is recorded.
- ~~AC-04-05~~ Retired 2026-12-23: Loved it is replaced by Crave and Would order (AC-04-16).
- ~~AC-04-06~~ Retired 2026-12-23: It was fine has no place on the shared scale; a dish the user would eat again is Would order (AC-04-16).
- AC-04-07 (revised 2026-12-23; rewritten 2026-12-25, owner decision; rewritten 2026-12-26, coordinator default, #282): Given the user taps Wouldn't order, then the sheet shows the optional question "What didn't work?" with the shared reason chips Too spicy, Too sweet, Has something I don't eat, Not the version I know, Don't show again, and a Done button. Done is enabled with zero chips selected. Too spicy, Too sweet and Don't show again are toggle chips. Given "Has something I don't eat", then it opens the ingredient picker (12, AC-12-31); when the user confirms an ingredient, then its term is written to the skip terms at once (12, AC-12-08; 07, AC-07-26) and the chip shows selected; Done then stores the answer with that chip. Given "Not the version I know", then it opens the version picker (12, AC-12-30); a confirmed version starts the re-ask of AC-04-17. Given the user cancels either picker, or closes the version picker on "No other version fits your rules." (12, AC-12-30), then nothing is recorded for that chip and it stays unselected (12, AC-12-05; 02, AC-02-36). Given "Has something I don't eat" is selected, when the user taps it again, then the chip turns off and the answer is stored without it, and the skip term stays (12, AC-12-08); only the user removes it, in My rules (05, AC-05-14).
- AC-04-08 (revised 2026-12-23; exception added 2026-12-25, owner decision; exception rewritten 2026-12-26, coordinator default): Given Done, then the answer is applied by the rules in 12 (AC-12-04, AC-12-05): the dish and its twins are down-ranked ("Not the version I know" never reaches this Done: a confirmed version replaces the Wouldn't order with the re-ask of AC-04-17, and no down-rank is applied, AC-12-05); only Don't show again puts the dish on the Not for me list; the dish keeps its Passport stamp (the Passport records what was eaten, not what was liked); a toast says "Got it. We'll show fewer dishes like this." with Undo for 5 s.
- AC-04-09 (skip-term exception added 2026-12-25, owner decision): Given Undo on any feedback toast, then the answer, its reasons and any list move are fully reverted, and the row in Recently eaten shows its "How was it?" button again; a skip term added through "Has something I don't eat" stays (12, AC-12-08).
- AC-04-17 (added 2026-12-26, coordinator default 2026-12-26, pending owner UI sign-off; #282): the re-ask after "Not the version I know" in this sheet (the "re-asks with that version" of 12, AC-12-05).
  - Given the user confirms a version in the version picker, then the version choice is stored at once (12, AC-12-05; 11, AC-11-53), the Wouldn't order and any chips selected so far are dropped without being stored, and the sheet stays open and asks again: title "How was the {chosen version's name}?" (the dish name with its `variant_label`, as on a card, 02 AC-02-14) and the three answers Crave, Would order, Wouldn't order as a single choice, with a Done button that is disabled until an answer is selected; given Wouldn't order is selected, then the reason chips of AC-04-07 show except "Not the version I know".
  - Given an answer is selected and the user taps Done, then that answer (with its chips) is stored on the chosen version (`feedback.version_id` = the chosen version, same `meal_log_id`) and applied by the rules in 12 like any answer; the sheet closes, the toast of AC-04-16 or AC-04-08 shows, and the row shows the answer (AC-04-03).
  - Given the user closes the sheet in the re-ask without tapping Done (swipe down, scrim, Escape), then the version choice stays, no answer is stored, and the row keeps its "How was it?" button (AC-04-03); opening it again asks about the meal's own version (AC-04-01).
  - Given Undo on the toast after a re-asked answer, then the answer is reverted (AC-04-09) and so is the version choice made in this sheet: the user's earlier choice for that concept, or none, applies again (11, AC-11-53), as Undo does on a Today card (02, AC-02-36).
  - Tests: both paths (Done with an answer on the chosen version; close without an answer keeps the version choice and stores no `feedback` row), Done disabled before an answer, and Undo restoring the earlier choice.

**Card feedback (Today ⋯ menu)**

- AC-04-10 (revised 2026-12-23; rewritten 2026-12-25, owner decision): Given a reason chip on a Today card (Too spicy, Too sweet, Has something I don't eat, Not the version I know; 02, AC-02-26), then what is stored, the toast with Undo, and whether the card stays, is replaced or switches version follow 02 AC-02-36 and 12 AC-12-05 (Too spicy and Too sweet: Wouldn't order with that chip, the card stays; "Has something I don't eat": the card is replaced when the picked ingredient makes it ineligible; "Not the version I know": no answer, a version switch).
- AC-04-11 (revised 2026-12-23): Given "Not for me" on a card, then it is stored as Wouldn't order with Don't show again, the dish goes to the Not for me list, and a toast "Got it. We'll show fewer dishes like this." offers Undo (the card replacement is specified in 02).

**When learning takes effect**

- AC-04-12 (exception added 2026-12-25, owner decision): Given any feedback or card signal, then it changes the profile used for picks at the next Today refresh or the next Picks Refreshed, whichever comes first; already-shown picks are not reshuffled, except Not for me, which removes the dish at once, and a skip term from "Has something I don't eat", which replaces at once every shown pick it makes ineligible (02, AC-02-36; 07, AC-07-18).
- ~~AC-04-13~~ Retired 2026-12-23: the Too mild chip no longer exists; heat stays a My rules setting (07).
- AC-04-14 (revised 2026-12-23): Given any answer, then no wording on screen ever shows a score, rating number or percentage.
- AC-04-16 (added 2026-12-23): Given the user taps Crave or Would order, then the dish becomes an anchor by the rules in 12 (AC-12-04) and goes to the Liked list (★ for Crave); if it was on Want to eat, it moves to Liked. The sheet closes and a toast says "Added to Liked." with Undo for 5 s.
- AC-04-15 (revised 2026-12-25, owner decision): Given a signal is undone (toast or My dishes, 05), then the engine recomputes as if it never happened (signals are replayed from the event log, so every signal is reversible), except that a skip term the signal added stays in My rules (12, AC-12-08).

## Out of scope (v1)

- Free-text explanations ("loved the crispy skin") and their parsing into scoped claims (research E7); planned after v1 evaluation.
- Push notifications or email reminders for feedback (Q17).
- Star ratings, numeric scales, photo upload, public reviews (participants distrust review systems: P4, P5, P6).
- Feedback on dishes not logged with Eat this (except card signals on Today and Swipe actions).

## Data dependencies

- Reads: `meal_logs` (dish_id, eaten_at, undone_at) for Recently eaten; `feedback` for the answer already given.
- Writes: `feedback` (meal_log_id, version_id, answer: `crave` / `would_order` / `wouldnt_order`, reasons[], answered_at, undone_at), `user_signals` (kind, dish_id, version_id, chip, source: `feedback` / `card` / `swipe`, created_at, undone_at), list rows; through the pickers, `user_skip_terms` (12, AC-12-31) and `user_version_choices` (11, AC-11-53). Existing rows keep their old values; the engine reads `loved` as Crave, `not_for_me` as Wouldn't order and `fine` as no taste change. Dishes with old `loved` feedback show on the Liked list with ★, derived at read time. Old feedback rows, old reasons and old Today card signals are read only through the legacy table in 11 (AC-11-48, added 2026-12-24, owner decision): no answer is filled into an old row and no list row or signal is written for it.
- Engine: the event rules in 12 (AC-12-04 to AC-12-08), replayed from `user_signals`; dimension chips set ceilings, Has something I don't eat adds an avoid ingredient, Not the version I know switches the version, Don't show again excludes.
- Model evaluation (11) uses `feedback` as post-consumption enjoyment (ordinal: Wouldn't order < Would order < Crave). Uneaten dishes are never treated as disliked.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `feedback_opened` | `meal_log_id`, `source` (`recently_eaten`) | M7 |
| `feedback_submitted` | `meal_log_id`, `rating`, `reasons`, `n_reasons` | M7, model evaluation |
| `feedback_undone` | `meal_log_id` | M8 |
| `card_signal` / `card_signal_undone` | see 02 | M7, M8 |

## Open questions

1. ~~**Prompt timing** (Q17, PRD open question 1).~~ Decided by the owner on 2026-12-19: no automatic prompt and no notifications; feedback is reached from Recently eaten on My Taste.
2. Should Crave also offer optional chips (e.g. "Loved the heat")? *Default: no in v1; positive reasons come with free-text feedback after v1.*
3. ~~Expiry after 7 days.~~ Replaced on 2026-12-19: Recently eaten lists the last 7 days (AC-04-04).
