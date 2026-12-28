# 03 · Swipe

| | |
|---|---|
| Status | Build in v1 |
| Source | design.md §8.1–8.6, §10, §12; prototype screens [start](../design/reference/light/swipe-start.png), [dragging](../design/reference/light/swipe-dragging.png), [mid batch](../design/reference/light/swipe-mid-batch.png), [detail sheet](../design/reference/light/swipe-detail-sheet.png), [enriching](../design/reference/light/swipe-enriching-busy.png), [out of cards](../design/reference/light/swipe-out-of-cards.png), [picks refreshed: calculating](../design/reference/light/picks-refreshed-calculating.png), [picks refreshed: sheet](../design/reference/light/picks-refreshed-sheet.png), [tab dot](../design/reference/light/swipe-after-refresh-tab-dot.png); audit rows S1–S13, §10, D1, D2, D3 |
| Depends on | 07 (eligibility), 11 (engine, catalog), 08 (enrichment), 05 (My dishes lists, taste-profile tags), 06 (Eat this from the detail sheet) |

## Summary

Swipe builds taste confidence when the user is not hungry. It reads like a dating-app card and uses the shared answer
scale of the taste model ([12](12-taste-model.md)): right ♥ **Would order**, left × **Wouldn't order**, the ★ on the
card **Crave**, the bottom-centre button **No impression** (only left and right are swipes; the card body scrolls
vertically, AC-03-40; owner decision 2026-12-28). Cards are chosen by the familiarity rules
and card stack in 12, not by country rotation. Onboarding ends with a 10-card stack (01); later batches have 5 cards.
Nothing is applied until the batch ends; then a **recap** shows the four piles so the user can move dishes and add an
optional reason, and the profile updates in bulk with a **Picks Refreshed** moment.
Every control carries its label only: no captions, tips, sentence counters or tooltips.
(Revised 2026-12-23, decisions.md: replaces Nope / Curious / Want to try.)

## User stories

1. As someone who keeps ordering the same few dishes, I want to flip through dishes from many cuisines, so that I discover new food that matches what I love. (P1, P2, P6; "I don't think I would have ordered that on my own." P2)
2. As someone shown a dish I don't remember eating, I want to say "no impression" without it counting as a dislike, so that the app only learns from dishes I know. (Owner walkthrough 2026-12-23)
3. As someone teaching the app, I want to see how far I am in the batch and when my picks will refresh, so that a batch feels short and worth it. (H6 indirect: P2, P6, P7)
4. As someone who mis-swiped, I want to undo the last swipe within the batch, so that a slip does not teach the app the wrong thing.
5. As someone who finished a batch, I want to see in plain words what changed and jump to new picks, so that I see the payoff of teaching the app.
6. As someone who is eating a dish I just saw, I want to say so from the card's detail, so that it is logged and stamped like on Today.
7. As someone who really loves a dish, I want to mark it as a crave with one deliberate tap, so that the app tells it apart from dishes I would merely order.

## Acceptance criteria

**Batch**

- ~~AC-03-01~~ Retired 2026-12-23: the 6 / 2 / 2 course mix and country rotation are replaced by the card stack (AC-03-30).
- AC-03-02 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given batch building, then every card passes the user's rules in 07 (strict rules, heat ceiling, numbing, skips) and excludes dishes already answered (Crave, Would order or Wouldn't order; 12, AC-12-25), in any list, or stamped; a dish answered No impression is excluded only during its cooldown and comes back after it, at most `NO_IMPRESSION_MAX_REASKS` (2) times (AC-03-32). A dish in Want to eat, or already stamped with Eat this, never comes back to Swipe; this takes precedence over AC-03-32's return after an eaten sign (line added 2026-12-24, owner decision). **[safety]**
- AC-03-03 (revised 2026-12-23; rewritten 2026-12-24, owner decision): Given acquired-taste dishes (catalog flag `gated`, e.g. strongly fermented fish) or bitter-led dishes (bitter dim ≥ `BITTER_LED_MIN`, no catalog flag; AC-12-15), then they appear only after the user has answered Crave or Would order on at least `GATED_UNLOCK` (3) dishes in total (each onboarding favourite counts toward `GATED_UNLOCK` as a Crave answer, 12; a dish saved to Want to eat does not count; sentence added 2026-12-24, owner decision, sweep follow-up, and confirmed 2026-12-24, owner decision); Curious no longer exists.
- AC-03-04: Given fewer eligible unseen dishes than the batch length, then the batch is as long as what remains; given none, the out-of-cards state shows (see States).
- AC-03-05: Given a batch in progress, when the user leaves Swipe or closes the app, then on return the batch resumes at the same card with earlier swipes kept (stored on the server).

**Card and actions**

- AC-03-06 (rewritten 2026-12-24, owner decision, spec-gap sweep; description sentence (revised 2026-12-28, owner decision, polish A2)): Given a card, then it shows image tile, flag + place, name, native-script name when known, the version's `variant_label` and `version_note` when the concept has more than one version (12, AC-12-24), the description, an ingredients line, up to 3 flavour words, and diet tags, in the same order and wording rules as the Today card; the next card peeks behind it. Each text appears once: exactly one description (the full text, not clamped, at body size) and exactly one ingredients line; no second, larger copy of the description is drawn. No static answer label sits on the card (AC-03-35 retired); a long card scrolls (AC-03-40). Old text: "a description of up to 3 lines".
- AC-03-07 (revised 2026-12-23; revised 2026-12-28, owner decision, polish A2): Given the user drags the card horizontally, then it follows the finger and a stamp with the answer's label fades in by direction: right "Would order", left "Wouldn't order". It commits past 35 % of screen width or a horizontal flick faster than 800 pt/s; otherwise it springs back and nothing is recorded. Vertical movement never answers (no up = Crave, no down = No impression): it scrolls the card body (AC-03-40). Old text: "up "Crave", down "No impression"" and "25 % of screen height (up or down)".
- AC-03-08 (revised 2026-12-23; tap sentence revised 2026-12-28, owner decision, polish A2; old text: "does exactly what the matching swipe does"): Given the controls, then × "Wouldn't order" sits bottom left, ♥ "Would order" bottom right, a "No impression" button bottom centre, and a ★ "Crave" button on the card's top-right corner (not in the button row, so it is a deliberate tap); each has a 44 pt minimum target and an accessible name, and when tapped records its answer exactly as a committed swipe does (AC-03-11; × and ♥ match the left and right swipes; ★ Crave and No impression have no swipe since 2026-12-28 and are reached only by these taps or the keyboard, AC-03-09). Every answer stays one tap.
- AC-03-09 (revised 2026-12-23): Given a desktop keyboard, then ← = Wouldn't order, → = Would order, ↑ = Crave, ↓ = No impression, Enter opens the detail sheet, Backspace or Cmd/Ctrl+Z undoes.
- AC-03-10: Given Reduce Motion is on, then cards do not rotate or fly; the card fades out and the next fades in.
- AC-03-11: Given a swipe commits, then the action is stored as a pending batch action (not yet applied to the profile), the progress advances, and the next card shows.

**Progress and undo**

- AC-03-12 (revised 2026-12-23): Given a batch, then a segmented progress bar with one segment per card is shown under the title, with no caption or sentence; its accessible value reads "{n} of {N}".
- AC-03-13: Given at least one swipe in the current batch, when the user taps Undo (navigation bar), then the last action is removed, its card returns to the top, and progress steps back. Given no swipe yet in the batch, Undo is disabled.
- AC-03-14 (revised 2026-12-25 to the current batch lengths): Given the batch has been applied (Done on its recap, AC-03-17; after 10 answered cards in onboarding, `SWIPE_BATCH_SIZE` (5) cards later, AC-03-30), then Undo cannot reach into it; corrections go through My dishes (05).
- AC-03-38 (added 2026-12-27, coordinator default, #329): Given an Undo (AC-03-13) on the Swipe stack whose request fails, then a toast "Couldn't undo. Try again." shows (the Undo-failure copy used elsewhere, e.g. Eat this) with a "Try again" action in the toast's Undo slot (DESIGN 5.11), placed above the answer buttons, that re-sends the same Undo, and the card and progress stay as they were until an Undo succeeds. Given two Undo requests for the same swipe (a retry, a double tap) that both reach the server, then that swipe is undone once and the swipe before it is never undone (PRD rule 4).
- AC-03-39 (added 2026-12-28, coordinator default pending, #356): Given an Undo for a card position that has never had a swipe in the batch (no live and no undone action at that position, for example a card not reached yet), then the server refuses it as stale (HTTP 409), changes nothing and writes no event, and the Swipe screen reloads the batch as for any stale answer; only a position whose swipe is already undone (the repeated Undo of AC-03-38) is answered with the unchanged current state.

**Detail sheet**

- AC-03-15: Given the user taps the card, then a sheet opens with a larger card, the full description, "What goes in" (ingredients grouped as base / main / finish), the four answer buttons and an "I'm eating this now" text button.
- AC-03-25: Given a dish with a catalog `origin_kind`, then the detail sheet shows an "Origin" block under the description: the place (flag and display name from the places table), the kind in words ("Traditional", "Fusion", "Diaspora", "Modern", or "Eaten across" for `shared`) followed by "Inspired by {place}, {place}" when `inspired_by` is not empty, and the `origin_story` (1–3 sentences) when there is one. Given no kind, then no Origin block is shown. The same card and place-line rules as Today apply (AC-02-33, AC-02-34).
- AC-03-16 (revised 2026-12-25 to the taste model): Given "I'm eating this now", then it counts as the card's action (`eat`), fills the progress segment, and follows the Eat this flow in 02 (meal log, stamp, toast with Undo, a Recently eaten row for feedback). It is an eaten signal only (12, AC-12-07): it makes no anchor and no taste update; the user's taste answer comes later from the "How was it?" sheet (04).

**Picks Refreshed**

- AC-03-17 (revised 2026-12-23; rewritten 2026-12-27, coordinator default): Given the last card's action, then the recap (AC-03-33) shows; when the user taps "Done", the final answers are applied in one update by the event rules in 12 (AC-12-05) and a new profile snapshot is stored, all in one transaction (`finish_swipe_batch`). After it commits, the recap is dismissed, the next Swipe state is built (the next batch, or the out-of-cards state of AC-03-20), and the Picks Refreshed moment (AC-03-18) shows as a sheet over that state within 1.5 s of Done (after the onboarding batch the reveal shows instead, AC-01-25). That next batch is built from the state after the commit: it holds no dish that matches a skip term confirmed at this Done (07, AC-07-26) and no dish marked Don't show again at this Done, nor its twins (12, AC-12-05). Closing the sheet in any way never returns to the recap. Given Done fails (`finish_swipe_batch` errors or is refused), then nothing from the batch is stored, the recap stays open with every pile and chip as it was, a toast says "Couldn't save your answers. Try again.", and no sheet shows. **[safety]**
- AC-03-18 (revised 2026-12-23; change-line wording added 2026-12-25, owner decision; "Keep swiping" rewritten 2026-12-27, coordinator default): Given the moment, then it shows the title "Picks refreshed", 1–2 plain change lines that name dishes or taste-profile tags, or "Your taste is steady. Your picks are still a good fit." when no tag or anchor changed, and two buttons: "See new picks" (opens Today and refreshes picks) and "Keep swiping" (closes the sheet onto the Swipe state already behind it, AC-03-17). No line names a layer-1 dimension. The change lines compare the taste profile before and after the batch (tags by 12 AC-12-19, Crave anchors by AC-12-04) and use only these four templates, taken in this order, at most 2 lines in all: (1) a new tag: "New in your taste profile: {tag}." (e.g. "New in your taste profile: Sweet-savory sauce."); (2) a new anchor dish: "More like {dish} in your picks." (e.g. "More like Mapo tofu in your picks."); (3) a tag that is gone: "{tag} is no longer in your taste profile." (e.g. "Sweet-savory sauce is no longer in your taste profile."); (4) an anchor dish that is gone: "Fewer picks like {dish}." (e.g. "Fewer picks like Mapo tofu."). Within a template, anchors go by weight, highest first, and a dish line names only a dish that passes the user's rules (07). Example (test): one new tag, two new anchors and one gone tag show exactly the new-tag line and the line for the heavier new anchor.
- AC-03-19 (revised 2026-12-23): Given a refresh happened, then the My Taste tab shows a dot badge until My Taste is opened.

**States**

- AC-03-20: Given no eligible unseen dishes, then the screen shows "You've seen everything for now. New dishes arrive tomorrow." with a "Back to Today" button.
- ~~AC-03-21~~ Retired 2026-12-23: the one-time tip is replaced by faint edge labels in the first batch (AC-03-35, itself retired 2026-12-28).
- AC-03-22: Given AI enrichment (native name, better description) is not yet ready, then cards show catalog text at once and update in place; no loader covers the card.
- AC-03-23: Given saving an action fails, then the card returns to the top, a toast says "Couldn't save that swipe. Try again.", and progress does not advance.
- AC-03-24: Given a rule is added in My rules during a batch, then any remaining card that breaks it is removed from the batch before it can show. **[safety]**

**Answer scale, card stack and recap (added 2026-12-23)**

- AC-03-30 (rewritten 2026-12-24, owner decision): Given a batch is built, then its cards come from the card stack in 12 (AC-12-10): dietary floor, meal-eligible dishes only, not answered, not in cooldown, one per concept, the familiarity gate, then coverage, twins and ceiling slots, with never two of the same family or country in a row (except in staple mode, AC-12-10 step 7). The easy-yes card appears only in onboarding (as the first card) and in staple mode; later batches have none and follow AC-12-11's 5-card mix. Batch length: 10 in onboarding (01), `SWIPE_BATCH_SIZE` (5) after that. Which users get the onboarding (starter) stack is defined once in 12 (AC-12-11; sentence added 2026-12-25, owner decision).
- AC-03-31: Given "Crave", "Would order" or "Wouldn't order", then the answer is stored as a pending action with the dish's `version_id`. "Wouldn't order" down-ranks the dish and its near-twins (12) and excludes nothing.
- AC-03-32 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given "No impression", then no taste update is made; the dish returns to the pool and is shown again only after a sign the user has eaten it (cooked; Eat this stamps the dish and saving it puts it in Want to eat, and AC-03-02 keeps both out of Swipe for good; saving is not an eaten sign either, 12, AC-12-07) or after `NO_IMPRESSION_COOLDOWN_DAYS` (60), at most `NO_IMPRESSION_MAX_REASKS` (2) times. It can reappear on the day its cooldown ends, and the re-ask limit also applies to returns after an eaten sign (added 2026-12-24, owner decision, sweep follow-up). In a later batch a No impression answer counts as one of the `SWIPE_BATCH_SIZE` (5) cards. In onboarding it does not count toward the 10 cards: the stack draws a replacement, at most `ONBOARDING_REPLACEMENTS_MAX` (3) replacements (at most 13 cards shown; AC-12-11). After `NOIMP_STREAK` (3) in a row the stack switches to home staples (12, AC-12-26) until the next Crave or Would order answer.
- AC-03-33 (rewritten 2026-12-24, owner decision): Given the end of a batch, then a recap screen shows four piles titled only with their labels (★ Crave · ♥ Would order · × Wouldn't order · No impression) and one "Done" button. The user can drag a dish between piles; tapping ★ on a Would order dish moves it to Crave, and tapping the lit ★ on a Crave dish moves it back to Would order, the same toggle as the star on the card. Each move replaces that dish's answer before the batch is applied; chips (AC-03-34) that do not apply to the new pile are cleared and chips that still apply are kept.
- AC-03-34: Given a dish in the Wouldn't order pile, then optional reason chips show with no heading: "Too spicy", "Too sweet", "Has something I don't eat", "Not the version I know", "Don't show again". Only "Don't show again" excludes the dish and its twins and puts it on the Not for me list (05); the others set a ceiling, add an avoid ingredient or switch the version, by the rules in 12 ("Not the version I know" in the recap: AC-03-37). "Has something I don't eat" opens an ingredient picker built from the dish's `dish_ingredients` (12, AC-12-32, citation added 2026-12-26), and the pick joins the user's skip terms (07); "Not the version I know" opens a picker of the concept's other versions (12, AC-12-05; added 2026-12-24, owner decision, spec-gap sweep). Given a dish in the No impression pile, then one "+ Want to eat" chip adds it to the Want to eat list (05) with no taste weight.
- AC-03-37 (added 2026-12-27, coordinator default; chip exclusion added 2026-12-27, coordinator default; settles for the version chip what open question 6 settled for the ingredient chip): Given "Not the version I know" on a dish in the Wouldn't order pile of the recap, when the user confirms a version in its picker (12, AC-12-30), then the chip shows selected and nothing is stored yet: the pick waits for Done (AC-03-17). Given Done while that chip is still on, then the picked version is stored in `user_version_choices` (11, AC-11-54) and that dish gets no answer from this batch (no Wouldn't order, no down-rank, no ceiling, no exclusion, no list row; the version switch replaces the answer, as in 12 AC-12-05; an ingredient confirmed through "Has something I don't eat" on the same dish still joins the skip terms at Done, open question 6). Given the chip was turned off or cleared by a pile move (AC-03-33) before Done, then no version choice is stored and the dish keeps the answer of its pile. Given the user cancels the picker, or closes it on "No other version fits your rules." (12, AC-12-30), then nothing is recorded and the chip stays off (12, AC-12-05). On one dish, "Not the version I know" with a confirmed version and "Don't show again" are mutually exclusive, last tap wins: given the version chip is on, when the user turns on "Don't show again", then the version chip turns off and its picked version is dropped; given "Don't show again" is on, when the user confirms a version in the picker, then "Don't show again" turns off. "Has something I don't eat" stays combinable with either of them. Given a Done request whose final answer for one dish carries both a version choice and "Don't show again", then the server refuses it and the failure path of AC-03-17 applies (nothing stored).
- ~~AC-03-35~~ Retired 2026-12-28 (owner decision, polish A2): the first-batch edge labels ("Wouldn't order" and "Would order" running vertically on the sides, "Crave" above the image, "No impression" at the bottom, which overlapped the flavour words) are removed. No static answer label is drawn on the card in any batch; only the drag label of AC-03-07 shows, during a drag. No tip sentence or tutorial screen exists. Old text: "Given the user's first batch ever, then the four labels sit faintly on the card's four edges during that batch only, then disappear."
- AC-03-40 (added 2026-12-28, owner decision, polish A2): Given a card whose content is taller than the card's space between the progress bar and the action row, then the card body scrolls vertically inside the card (the page and the action row stay put) and every part of AC-03-06 can be reached by scrolling; given a card whose content fits, then no scrolling happens and no scroll bar or scroll affordance shows. A vertical drag on the card scrolls it and never answers, moves or rotates the card, and shows no drag label; only a horizontal drag answers (AC-03-07). A tap still opens the detail sheet (AC-03-15); the ★ Crave capsule, the buttons (AC-03-08), the keyboard (AC-03-09), Undo (AC-03-13) and Reduce Motion (AC-03-10) are unchanged.
- AC-03-36 (rewritten 2026-12-24, owner decision; rewritten 2026-12-25, owner decision): Given existing `swipe_actions` from before this change, then they are read at query time by the one legacy table in 11 (AC-11-48) and nothing is deleted or rewritten: Curious rows are already undone (`undone_at` set) and stay; Want to try rows read as Want to eat list entries with no taste weight (no list row is written); Nope rows keep `nope` and are read as AC-11-48 says (Wouldn't order + Don't show again, so they are on the Not for me list and the dish and its twins are left out of Swipe and Today).

## Out of scope (v1)

- Choosing a cuisine or filtering the deck; infinite (non-batched) swiping; streaks or daily quotas.
- A No impression list (never shown, 05); captions, tips or tooltips on the card screen.
- Decorative "calculating" overlay (audit A13); the exact Picks Refreshed visual (DESIGN).

## Data dependencies

- Reads: eligible catalog dishes (07) with version rows, P(eaten) inputs and layer-3 slots (11), user profile state (12), answered and cooldown sets, stamps.
- Writes: `swipe_batches` (batch_id, kind `onboarding`/`batch`, dish order, started_at, completed_at), `swipe_actions` (batch_id, position, dish_id, version_id, action `crave`/`would_order`/`wouldnt_order`/`no_impression`/`eat`, reason chips, input, created_at, undone_at), on completion `user_signals` + list rows + `taste_profile_snapshots` (before/after, for change lines).
- Engine: `buildBatch(user, kind, seed)` (card stack, 12), `applyBatch(user, answers) → {profile, changedTags}`, change-line templates keyed by tag or anchor.
- AI: enrichment for the batch's dishes (08, AC-08-23), cached per dish.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `swipe_batch_started` | `batch_id`, `n_cards`, `batch_index` (1st, 2nd…) | M5 |
| `swipe_action` | `batch_id`, `position`, `dish_id`, `version_id`, `action` (`crave` / `would_order` / `wouldnt_order` / `no_impression` / `eat`), `input` (`gesture` / `button` / `star` / `keyboard` / `sheet`), `stack_slot` (`easy_yes` / `coverage` / `twin` / `ceiling` / `crave_check` / `surprise`), `meal_role` | M5 |
| `swipe_recap_changed` | `batch_id`, `dish_id`, `from`, `to` (answer values; `to` = `crave` via ★ counts as a star change) | star slip rate |
| `swipe_reason_chip` | `batch_id`, `dish_id`, `chip` (`too_spicy` / `too_sweet` / `has_avoided` / `other_version` / `dont_show`) | M7 |
| `swipe_want_to_try_added` | `batch_id`, `dish_id` | — |
| `swipe_undone` | `batch_id`, `position` | M8 (mis-tap proxy) |
| `swipe_detail_opened` | `dish_id` | — |
| `swipe_batch_completed` | `batch_id`, `duration_ms`, `counts` by action (after the recap), `no_impression_share` | M5, M6 |
| `picks_refreshed_shown` | `batch_id`, `n_changed_dims`, `steady` | M6 |
| `picks_refreshed_choice` | `choice` (`see_new_picks` / `keep_swiping` / `dismissed`) | M6 |
| `swipe_out_of_cards` | — | — |

## Open questions

1. ~~Right-swipe label (Q1)~~ and ~~where Curious and right swipes go (Q2)~~: decided 2026-12-23 (decisions.md: shared answer scale).
2. ~~Unlock rule for `gated` dishes~~: `GATED_UNLOCK` = 3 Crave or Would order answers, provisional (owner, 2026-12-23).
3. ~~Batch mix 6 / 2 / 2~~: replaced by the card stack (AC-03-30).
4. "New dishes arrive tomorrow" promises something the catalog may not do. *Default: keep the copy only if the catalog grows; otherwise "You've seen every dish that fits your rules. Check back after the next update."*
5. ~~Eat this card in the recap~~: closed 2026-12-25 (owner approved the default): a card answered with "I'm eating this now" (`eat`) is not listed in the recap (it is already logged and stamped, and its taste answer comes from the "How was it?" sheet, 04; AC-03-16, AC-03-33).
6. ~~Recap picker chips and Done~~: closed 2026-12-25 (owner approved the default): an ingredient picked in the recap joins the skip terms at Done (AC-03-17), and only if the chip is still on then; a chip cleared by a pile move adds nothing (AC-03-34, AC-12-08). The version chip follows the same rule (AC-03-37, coordinator default 2026-12-27).
