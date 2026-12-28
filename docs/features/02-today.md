# 02 · Today

| | |
|---|---|
| Status | Build in v1 (restaurant layer deferred) |
| Source | design.md §7.1–7.8, §10, §12; prototype screens [first open](../design/reference/light/today-first-open.png), [loading](../design/reference/light/today-loading.png), [cook](../design/reference/light/today-cook.png), [card](../design/reference/light/today-card.png), [eat out](../design/reference/light/today-eat-out.png), [eat out card](../design/reference/light/today-eat-out-card.png), [peckish](../design/reference/light/today-hunger-peckish.png), [menu](../design/reference/light/today-card-menu.png), [swapped](../design/reference/light/today-swapped.png), [eating toast](../design/reference/light/today-eating-toast.png), [no picks](../design/reference/light/today-no-picks.png), [recipe](../design/reference/light/today-recipe.png), [recipe unavailable](../design/reference/light/today-recipe-unavailable.png); audit rows T1–T13, C1–C22, R1–R11, X1–X6, D7, D8 |
| Depends on | 07 (eligibility), 11 (catalog, engine), 08 (Why this, recipes, enrichment), 04 (card feedback), 06 (stamps), 05 (My dishes lists) |

## Summary

Today turns "I'm hungry and can't decide" into one confident choice. The user picks a hunger level and gets six dishes:
1 home, 1 familiar, 2 best match and 2 explore (12), shown as up to three to cook at home and the rest to eat out
behind one toggle: one ranking split by the hunger level's cooking-time limit (AC-02-40), not two recommenders. Each card has a plain-language reason about the dish. At least one pick is a
Taste of home dish when a home is set. Swaps fix a near miss in one tap, and **Eat this** is the only way to log a meal.
Eat out recommends **dishes**, not restaurants: distance, open status, price, "Find a spot" and location states are deferred.

## User stories

1. As someone who is hungry and tired of deciding, I want a few specific dishes picked for me with one input, so that I stop scrolling and start eating. (P1, P3, P4, P6, P7; "I scrolled delivery for ten minutes, didn't want anything, so I decided not to eat." P6)
2. As someone who cooks most days but eats out when tired, I want cook-at-home and eat-out picks side by side, so that I can decide without switching apps. (P1, P2, P3, P5, P6, P7)
3. As someone who misses home food, I want at least one pick from home every time, and to see where it is, so that comfort is always on the table. (P1, P3, P4, P5, P7)
4. As someone afraid of a bad new pick, I want a short reason that links a dish to food I already love, so that trying it feels less like a gamble. (P1, P2, P3, P6; "I have no idea if the one I choose this time tastes good or not." P1)
5. As someone whose first pick is close but not right, I want to swap it for something spicier, milder, lighter, heartier, quicker, veggie or newer, so that I can correct it without starting over.
6. As someone who has decided, I want to say "I'm eating this" in one tap, and undo a mis-tap, so that the app learns what I actually eat and stamps my Passport.
7. As someone cooking the pick, I want a recipe that already respects my rules and can be adjusted, so that I can go straight to cooking.
8. As someone who does not like a pick, I want to say why from the card (Not for me, Too spicy, Too sweet, Has something I don't eat, Not the version I know) and undo it, so that future picks improve.

## Acceptance criteria

**Hunger level and picks**

- AC-02-01: Given Today opens and no picks exist for this session, then the screen shows a large title "Today", a day/time line ("Friday evening"), a three-segment hunger control (Peckish · Hungry · Starving, Hungry selected), the helper line for the selected level, a "Show my picks" button and the hint "Tell us how hungry you are and we'll pick 6 dishes."
- AC-02-02: Given each hunger level, then the helper line reads: Peckish "Something small to tide you over"; Hungry "A proper meal, nothing too heavy"; Starving "Big, filling and fast".
- AC-02-03: Given the user taps "Show my picks", then placeholder cards show immediately, and within 2 s on a normal mobile connection the picks appear; if only part is ready at 2 s, the ready cards show and the rest keep their placeholders. The button becomes a secondary "Refresh picks".
- AC-02-04 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given picks are built, then there are 6 picks: 3 Cook at home and 3 Eat out, or fewer Cook at home and the rest Eat out when fewer than 3 picks can be cooked within the time limit (AC-02-40), no dish (or concept variant) appears twice across the six, and no dish already shown in the last refresh of the same day is repeated unless fewer than 6 eligible dishes remain. After Not for me with no eligible replacement left, Today may show fewer than 6 picks (AC-02-43; sentence added 2026-12-27, coordinator default).
- AC-02-05 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given hunger is Hungry or Starving, then every pick is `meal_eligible` (11; this replaces "meal role `main`"). Given Peckish, then every pick has role `main`, `snack` or `small plate`, and snacks/small plates are preferred. Sides, desserts and seasonal dishes are never Today picks. **[safety-adjacent: rule PRD §6.1]**
- AC-02-06 (revised 2026-12-23; time-limit sentence rewritten 2026-12-25, owner decision): Given Peckish, lighter dishes rank higher; given Starving, heartier dishes rank higher (richness bias among eligible dishes; there is no comfort band). Given Cook at home, then each hunger level has a time limit (15 / 45 / 25 min for Peckish / Hungry / Starving); a dish over the limit is not ranked lower inside Cook at home but goes to Eat out, by the split in AC-02-40 (12, AC-12-17). The limits are the constants COOK_TIME_LIMIT_PECKISH_MIN / COOK_TIME_LIMIT_HUNGRY_MIN / COOK_TIME_LIMIT_STARVING_MIN in the 12 constants table.
- AC-02-07: Given any pick, then it passes every rule in 07 for this user (strict rules, heat ceiling, numbing, skips, Not for me list). **[safety]**
- AC-02-08: Given the user changes the hunger level after picks are shown, then picks do not change until "Refresh picks" is tapped.

**Cook at home / Eat out toggle**

- AC-02-09: Given picks are shown, then a two-segment toggle "Cook at home · Eat out" sits above the cards. Default when the user never chose: Eat out on Saturday/Sunday or after 19:00 local time, otherwise Cook at home. Once the user taps a segment, that choice is remembered across sessions.
- AC-02-10: Given the Taste of home pick is in the segment that is not selected, then that segment shows an accent marker (DESIGN 5.3) with the accessible label "has your taste of home pick".

**Taste of home guarantee**

- AC-02-11 (rewritten 2026-12-25, owner decision): Given the user has at least one home, then at least one of the six picks is a Taste of home dish (same country as a home, or the home's cuisine region when the catalog has fewer than 3 dishes from that country) and carries the "Taste of home" tag. There is no upper limit. Which home dish fills the slot is set in 12, AC-12-27 (for a home other than China, the highest-scoring eligible home dish with P(eaten) ≥ `P_FAMILIAR_MIN`, else the highest-scoring eligible home dish).
- AC-02-12: Given no eligible home dish exists after rules are applied, then no tag is shown and no guarantee is claimed; a one-line note says "No dishes from home fit your rules right now."
- AC-02-13: Given the user has no home, then no Taste of home tag or marker appears anywhere on Today.

**Dish card**

- AC-02-14 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given a card, then it shows in this order: image tile, flag + place (screen reader: "Origin: {place}"), at most one context tag (priority: Taste of home → You loved this → New for you), dish name, native-script name when known (with `lang` set), the version's `variant_label` and `version_note` when the dish's concept has more than one version (12, AC-12-24), one-line description, meta line, "Why this", up to 3 flavour rows (name and level in words, with no note: there is no personal sweet spot to compare with, 12 AC-12-03; notes removed 2026-12-25, owner decision), diet tags (symbol + word), safety notes, Eat this, Recipe, overflow (⋯), and swaps.
- AC-02-15: Given a Cook at home card, then the meta line shows time and difficulty ("35 min · Easy") when practicality data exists, else "{n} key ingredients · Easy / Some effort / A project".
- AC-02-16: Given an Eat out card, then the meta line shows "Easy to find", "Findable" or "Harder to find" from the dish-level US availability field; when that field is empty the line is omitted. No distance, price, open status or "Find a spot" appears. (Q4)
- AC-02-33: Given a dish whose catalog `origin_kind` (11, AC-11-35) is `fusion`, `diaspora` or `modern`, then the card's place line adds one word after the place: "{flag} {place} · {subregion} · Fusion" (or "Diaspora", "Modern"); the screen reader reads "Origin: {place}, {kind}". Given `shared`, then the place line reads "Eaten across" plus the `inspired_by` places as AC-02-45 sets out (revised 2026-12-28, Phase B; old text: "Eaten across {place}, {place}…") (display names from the places table, AC-06-12) and names no single origin. Given `traditional` or no kind, then the place line is unchanged. No card names an inspired-by place as the dish's origin.
- AC-02-45 (added 2026-12-28, coordinator default 2026-12-28, owner can change; #306, 11 AC-11-65): Given a `shared` dish with no place (null `country_code`; in the seed catalog Shashlik and the four Levant dishes of AC-11-65), then its card place line is the `shared` line of AC-02-33 with no lead flag or place of its own: "Eaten across" and the `inspired_by` places in their stored order, each with its mark from the places table (AC-06-12): given more than 3 places, the first 2 then "+N" for the rest ("Eaten across 🇷🇺 Russia, 🇬🇪 Georgia +4" for Shashlik, "+2" for the Levant dishes); given exactly 3, all 3 joined "A, B and C" when they fit on the one line, else the first 2 and "+1"; given 2, "A and B"; the line stays one line (it sits beside the image, so it never wraps) and the screen reader reads "Origin: Eaten across" and every place in full (revised 2026-12-28, coordinator default, after the Shashlik screenshot cut the third place at 390 px; old text: "the first 3 `inspired_by` places in their stored order ... joined \"A, B and C\" (Shashlik: Russia, Georgia and Armenia; the Levant dishes: Lebanon, Syria and Jordan ...)"). The full list shows in the detail sheet (03, AC-03-25). The "Stamped · {place}" line after Eat this names the catalog region (AC-02-35, 06 AC-06-11, AC-06-19), never an `inspired_by` place. Given Lao sticky rice (LA, `traditional`), then its place line is the usual one-place line with the Laos mark and name.
- AC-02-34: Given a dish with a catalog `origin_blurb`, then that line is the card's one-line description, ahead of any AI or template description; given none, the card keeps its usual description. The blurb is catalog data, so it shows at once and never waits for AI.
- AC-02-17: Given a "New for you" tag, then it appears only on dishes from a cuisine region the user has not eaten, loved, liked or set as home.
- AC-02-37 (added 2026-12-21, owner decision; rewritten 2026-12-24, owner decision): Given a dish card (Today card, Swipe card, detail sheet), then the dish's heat shows as 0–3 small chili icons at the start of the meta line on the Today card and detail sheet, and next to the flavour words on the Swipe card (DESIGN 4.6, 5.8); the icons come from the catalog `chili_heat`, the same per-dish value the heat-setting filter compares with the level's ceiling (the dish's "chili heat" in 07, AC-07-10), never a second or derived heat value, so the mark never disagrees with what is filtered (a change to a dish's `chili_heat` changes both the mark and the filter result); with the cut points read from configuration (`display.heatGlyphCuts`, not code); level 0 shows nothing; a screen reader reads it as text ("Mild heat", "Medium heat", "Hot"). It shows an attribute of the dish and is not a control: it cannot be dragged, tapped or edited.
- AC-02-38 (added 2026-12-21, owner decision): Given a dish card, then its picture is, in order: the dish's approved illustration (11, AC-11-40); else its `eat_format` icon (AC-11-42, DESIGN 4.6); else the food emoji; on a tile tinted softly by the dish's cuisine region (colour from data, never the whole card). On the Today card the tile spans the card width (DESIGN 4.6, 5.7), and the place mark stays with its place name in the origin line.

**Why this**

- AC-02-18 (revised 2026-12-23): Given picks appear, then every card shows a template reason at once, built from the slot the dish shares with the user's nearest loved dish and talking about the dish only ("Sweet-savory sauce over rice, like your {loved dish}."; for a new user with no loved dish yet, "{texture/technique} from {place}."); an AI reason (08) replaces it with a cross-fade when ready, without moving the card's buttons. No centred loader covers the cards.
- AC-02-19: Given any reason, then it contains no score, percentage, "algorithm", "AI", model term, or "exotic"/"strange"/"weird"/"surprisingly"; a new user's reason may say "We're still learning your taste".

**Swaps**

- AC-02-20: Given a card, then up to 4 swap chips show, chosen from Spicier, Milder, Lighter, Heartier, Quicker (Cook only, needs practicality data), Veggie (hidden if the dish is already vegetarian), Something new; a chip shows only if an eligible, clearly different dish exists for it.
- AC-02-21: Given the user taps a swap chip, then the card content cross-fades to the alternative, shows "Swapped: {kind}" and a "Back to {original}" control; tapping another chip replaces the swap (one level deep); Back restores the original.
- AC-02-22: Given the card is the only Taste of home pick, then swaps that would remove the last home pick are not offered; given a swap moves the guarantee to the other segment, then the marker updates and a toast says "Your taste of home pick is now in {Cook at home / Eat out}."

**Eat this**

- AC-02-23 (Want to eat part rewritten 2026-12-27, coordinator default): Given the user taps Eat this, then within 1 s the button turns to a disabled "Eating this" state for the rest of the local day, a meal log and a Passport stamp are written (06), the dish leaves Want to eat if listed (its live `want_to_eat` row in `user_dish_lists` gets `removed_at` and `removal_reason` `move`, never `remove`, so the earlier save is not withdrawn; 11, AC-11-58), and a toast confirms ("Stamped! {Dish} added to your Passport.") with Undo for 5 s.
- AC-02-24 (Want to eat part added 2026-12-27, coordinator default): Given the user taps Undo on that toast, then the meal log, stamp, its Recently eaten row and button state are all reverted, and a Want to eat row that this Eat this took off (AC-02-23) is live again (`removed_at` and `removal_reason` set to null on the same row; 11, AC-11-58 Restore).
- AC-02-25: Given the network fails on Eat this, then the button returns to "Eat this" and a toast says "Couldn't save. Try again."; no stamp is shown as earned.
- AC-02-35 (added 2026-12-21, owner decision): Given a saved Eat this on a Today card, then the done state's checkmark draws on (about 300 ms; complete at once under Reduce Motion) and a line "Stamped · {place}" (stamp mark, place mark and display name from the places table, AC-06-12; region name per AC-06-11 when the dish has no place) shows under the card's actions for the rest of the local day, also after a reload; Undo (AC-02-24) removes it.

**Overflow menu**

- AC-02-26 (revised 2026-12-23): Given the user opens ⋯, then the menu offers: Not for me (destructive style), the shared reason chips Too spicy, Too sweet, Has something I don't eat, Not the version I know, then Save to Want to eat (AC-02-42), Share, Report this reason. Too spicy and Too sweet record Wouldn't order with that chip (12, AC-12-05); "Has something I don't eat" and "Not the version I know" first open their pickers and record only what AC-02-36 says (rewritten 2026-12-25, owner decision); each signal action shows a toast with Undo (04, 05). What the card does after each chip is set in AC-02-36 only.
- AC-02-27 (revised 2026-12-23): Given "Not for me", then it is recorded as Wouldn't order with Don't show again (12, AC-12-05): the dish and its twins are excluded, the dish goes to the Not for me list (05), and the card is replaced by the next best eligible dish in the same segment (guarantee kept); when no eligible replacement is left, AC-02-43 applies.
- AC-02-42 (added 2026-12-27, coordinator default): Given "Save to Want to eat" on a Today card, when the card's version has no live row in `user_dish_lists`, then one `want_to_eat` row is written for the card's `dish_id` and `version_id` with source `card` (05; no taste weight, and not an eaten sign, 12 AC-12-07), the card stays as it is, and a toast says "Saved to Want to eat." with Undo for 5 s; Undo takes the row off (`removal_reason` `undo`, 11 AC-11-58) and the dish is no longer on Want to eat. Given the card's version already has a live row on Want to eat or Liked, then nothing is written and the toast says "Already in Want to eat." or "Already in Liked." with no Undo. (A dish on Not for me is never a Today pick, AC-02-07.)
- AC-02-43 (added 2026-12-27, coordinator default): Given "Not for me" on a card when no eligible dish is left to replace it (AC-02-27), then the card leaves Today, no "Replaced" caption shows, and the toast of AC-04-11 offers Undo; Today shows the remaining picks, fewer than 6 (AC-02-04), and is never refilled with a dish the shared eligibility function (07, AC-07-17) does not return (AC-02-07); when no pick is left, the empty state of AC-02-30 shows. Undo undoes the answer and brings the card back in its place, unless the shared eligibility function no longer returns the old dish (it now breaks a rule, or its composition is unknown for a rule): then the answer is still undone and nothing more shows (as in AC-02-36). **[safety]**
- AC-02-44 (added 2026-12-28, coordinator default pending, #358): Given an Undo of a Today card signal, save or version pick (the toast's Undo or the change caption's Undo, AC-02-36, AC-02-42, AC-02-43) whose request fails (network or server error), then the toast "Couldn't undo. Try again." shows with a "Try again" action in the toast's Undo slot (DESIGN 5.11; the Swipe pattern of 03 AC-03-38) that re-sends the same Undo; the answer stays stored, and the card and its change caption stay exactly as they were before the Undo was tapped, the caption's Undo still working, until an Undo succeeds (PRD rule 4). Given two Undo requests for the same signal, save or version pick (a retry, a double tap, or a retry whose first request already landed but whose answer was lost) that both reach the server, then it is undone once, nothing else is undone, and the second request is answered as already undone, not as an error, so the card ends in the state of one successful Undo; for Not for me the old dish comes back only as the shared eligibility function returns it at the time of that answer (07, AC-07-17), never from a remembered copy (as in AC-02-36). **[safety]**
- AC-02-28: Given "Share", then the system share sheet opens with the dish name, place and one-line description (no user data).
- AC-02-36 (added 2026-12-21, revised 2026-12-24 to the shared scale; rewritten 2026-12-24, owner decision; rewritten 2026-12-25, owner decision): Given "Not for me" on a card (Wouldn't order + Don't show again, AC-02-27), then the replacement card shows "Replaced {old dish} · Undo", and Undo there restores the old dish and undoes the answer. Given Too spicy or Too sweet, then the answer is Wouldn't order with that chip, the card stays and shows "Noted: {chip} · Undo" (e.g. "Noted: too spicy · Undo"), and a toast "Noted: {chip}." offers Undo. Given "Has something I don't eat", then the ingredient picker opens first (12, AC-12-05); when the user confirms an ingredient, then the answer is Wouldn't order with that chip, the ingredient joins the skip terms (07, AC-07-26), and a toast "Noted: has something I don't eat." offers Undo; when the confirmed ingredient makes the dish ineligible (a non-optional ingredient, 07 AC-07-12), then the card is dropped and replaced by the next best eligible dish in the same segment (guarantee kept, as in AC-02-27; the replacement shows no "Replaced" caption, only the toast), and every other shown pick that the new skip term makes ineligible is replaced the same way (07, AC-07-18); when no eligible replacement is left, AC-02-43 applies **[safety]**; when the ingredient is optional in the dish, then the card stays with "Skip the {ingredient}." (07, AC-07-12) and "Noted: has something I don't eat · Undo". Undo (toast or caption) removes the answer and its chip but keeps the skip term (12, AC-12-08), so a replaced dish does not come back while the term is in My rules. Given "Not the version I know", then the version picker opens first (12, AC-12-05); when the user confirms a version, then no answer is recorded, the pick is stored in `version_choice`, the card cross-fades to the picked version (12, AC-12-24; the picker offers only versions that pass the user's rules, AC-12-30) and shows "Noted: not the version I know · Undo"; Undo clears that `version_choice` and brings back the version shown before. Given the user cancels either picker, then nothing is recorded (no answer, no chip, no skip term, no version choice) and nothing shows (no caption, no toast). Captions name the dish or the chip only. The line sits where the swap line is and stays until picks refresh or the user leaves Today. Given Undo of Not for me (caption or toast, AC-04-11) when the shared eligibility function (07, AC-07-17) no longer returns the old dish for this user (it now breaks a rule or its composition is unknown for a rule; e.g. a rule or skip term added since), then the answer is still undone, but the replacement card stays, the "Replaced" caption goes and nothing more is said (no extra toast or note); the old dish never shows (sentence added 2026-12-27, coordinator default). **[safety]**

**Recipe**

- AC-02-29 (rewritten 2026-12-25, owner decision; follows decisions.md 2026-12-23 "Card back = Recipe + Tweak it"; rewritten 2026-12-27, owner decision): Given the user taps Recipe on a Today card, then the card flips to its back (08, AC-08-25), which shows the recipe states and content in 08 (AC-08-15 to AC-08-20) and a "Tweak it" control; Eat this stays available on the back and behaves as on the front, except when the back shows its not-shown state (the dish no longer passes the user's rules, AC-08-26, AC-07-16), where the back has no Eat this; a control on the back turns the card back to its front. Layout, size and alignment: DESIGN 5.7a. A Recipe opened from a Liked row ("Cook", 05 AC-05-19) stays a pushed screen (DESIGN 6.4).

**States**

- AC-02-30: Given no dish passes the user's rules, then an empty state shows "Nothing fits all your rules right now" with a "Review my rules" button that opens My rules (05).
- AC-02-31: Given picks fail to load, then an error state shows "Couldn't load picks. Check your connection and try again." with Try again; the hunger control stays usable.
**Slots (added 2026-12-23)**

- AC-02-40 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given picks are built, then the six dishes fill the slots in 12 (AC-12-16): 1 home (AC-12-27; a third best match when the user has no home; wording 2026-12-26, #288), 1 familiar, 2 best match, 2 explore, no two from the same family (AC-12-23); then the same ranked set is split by the hunger level's time limits only (AC-02-06; difficulty is not used in v1): up to 3 dishes that can be cooked within the limit go to Cook at home, and when fewer than 3 can be cooked, the rest are Eat out dishes; the home pick goes to Cook at home when it can be cooked, otherwise to Eat out (AC-12-17).
- AC-02-41: Given Today, then the only input asked before picks is the hunger level: there is no "Cook or eat out?" or "How much time do you have?" question.
- AC-02-32: Given every gesture-free path, then all actions are reachable by button and keyboard, and every icon-only button has an accessible name.
- ~~AC-02-39~~ Retired 2026-12-24 (owner): first-use tips are removed; the first-batch edge labels (AC-03-35) are the only first-run cue. Those were retired too (2026-12-28, owner decision), so no first-run cue remains.

## Out of scope (v1)

- Restaurant layer: distance, open status, price band, "Find a spot", location permission, "Turn on location", "Nothing open nearby", Eat out filters by price or travel time, Cheaper/Closer swaps (decisions.md; audit X1–X6).
- Photos (dish-form icons, and owner-approved illustrations once AC-11-40 exists, until real photos exist), a 9:16 share image.
- Group picks (10). Ingredient-based ("what's in my fridge") picks (US7, Could).

## Data dependencies

- Catalog: `dish_id`, concept and link ids, name, native name + language, description, country code, region, meal role, 17-dim vector (only dims that passed the gate carry weight, 11), dietary statuses, flavour grammar (ingredients, optional flags), hidden-ingredient risks, practicality fields `make_time_min`, `home_make_difficulty` (0–3), `eat_out_us` (1–5) and `meal_eligible` from the relabel (11, AC-11-52), origin fields `origin_kind`, `inspired_by`, `origin_story`, `origin_blurb` (11, AC-11-35).
- User: homes, rules, heat/numbing, skips, taste profile snapshot, My dishes lists (Liked, Want to eat, Not for me; 05), today's meal logs, last picks.
- Writes: `today_sessions` (hunger, mode, picks shown with slot and tag), `meal_logs`, `stamps`, `user_signals` (card feedback), `swaps`.
- Engine: `rankToday(user, hunger) → {cook[], eat[], homeSlot}` (at most 3 in `cook`, 6 in all, AC-02-04) and `swapOptions(dish, kind)`; deterministic given a seed for tests.
- AI: Why this reasons, enrichment (native names, descriptions), recipes (08).

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `today_opened` | `has_picks` | M1, M2 |
| `picks_shown` | `hunger`, `is_refresh`, `latency_ms`, `partial`, `home_segment`, `dish_ids` (by slot), `tags`, `after_first_batch`; for replay (#215): `seed`, `snapshot_id`, `slots` (`slot`, `segment`, `dish_id`, `slot_kind` `home`/`familiar`/`best_match`/`explore`, `rank` within segment); engine version in the envelope | M1, M2, M6, model evaluation |
| `mode_switched` | `to` | — |
| `reason_shown` | `dish_id`, `source` (`template` / `ai`) | 08 quality |
| `swap_applied` | `dish_id`, `kind`, `to_dish_id`, `home_moved` | M4 |
| `swap_reverted` | `dish_id` | M4 |
| `card_signal` | `dish_id`, `signal` (`not_for_me` / `too_spicy` / `too_sweet` / `has_avoided` / `other_version` / `save`), `segment` | M7 |
| `card_signal_undone` | `dish_id`, `signal` | M8 |
| `recipe_opened` | `dish_id` | — |
| `eat_this` | `dish_id`, `segment`, `slot`, `is_home_pick`, `tag`, `swapped`, `seconds_since_today_open`, `after_first_batch` | M1, M2, M3, M6 |
| `eat_this_undone` | `dish_id` | M2 |
| `today_empty` / `today_error` | `reason` / `error_code` | — |

## Open questions

1. **"Easy to find" line** (Q4): keep it? *Default: keep; omitted when a dish has no `eat_out_us` (AC-02-16); the field comes from the relabel (11, AC-11-52).*
2. **Seasonal dishes** (Q21): eligible on Today? *Default: no.*
3. Between 16:00 and 19:00 on weekdays, design.md left the default open; the prototype uses Cook at home. *Default: Cook at home.*
4. Should a Taste of home dish be allowed to be the same concept as one of the user's three favourites? *Default: allowed, but ranked lower (as in the prototype), so the first session mostly shows dishes the user did not name.*
5. ~~Rename "Save for later"~~: "Save to Want to eat", the list's name (2026-12-23).
6. ~~Skip term in the toast~~: closed 2026-12-25 (owner approved the default): the toast does not name the term; it reads "Noted: has something I don't eat." and the term shows in Food rules (05, AC-05-29; AC-02-36).
7. ~~**Card back layout**~~ (added 2026-12-25, AC-02-29; resolved 2026-12-27): the flip motion, its Reduce Motion fallback, the size of the back and where Eat this and "Tweak it" sit were left unspecified (owner, 2026-12-25). Proposed 2026-12-27 in DESIGN 5.7a and motion 14 (#254). **Resolved 2026-12-27 (owner decision):** the owner signed off DESIGN 5.7a and motion 14 with changes (minimum height, aligned "Back to card", no Eat this in the not-shown state; AC-02-29 rewritten); see decisions.md 2026-12-27.
