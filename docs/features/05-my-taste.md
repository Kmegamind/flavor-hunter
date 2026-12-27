# 05 · My Taste

| | |
|---|---|
| Status | Build in v1 |
| Source | design.md §9.1–9.4, §10, §17; prototype screens [My Taste](../design/reference/light/mytaste.png), [full](../design/reference/light/mytaste-full.png), [new user](../design/reference/light/mytaste-new-user.png), [tolerance bands](../design/reference/light/mytaste-tolerance-bands-unmounted.png), [explain sheet](../design/reference/light/mytaste-explain-sheet.png), [ledger](../design/reference/light/mytaste-ledger-open.png), [ledger full](../design/reference/light/mytaste-ledger-open-full.png), [undo toast](../design/reference/light/mytaste-undo-toast.png), [settings](../design/reference/light/mytaste-settings.png), [start over](../design/reference/light/mytaste-start-over-confirm.png); audit rows M1–M11, D2, D9, B5, K11, K12 |
| Depends on | 12 (taste model: tags, lists, answer scale), 11 (profile snapshots), 03/04 (signals), 06 (Passport section, level), 07 (My rules), 09 (Settings, Start over) |

## Summary

My Taste shows people why the app knows them and lets them correct it. It has an identity card (name, level,
dishes and places eaten, home), the **Taste profile** (layer-2/3 taste tags with example dishes, plus **Food rules**:
diet, allergies, ingredients the user doesn't eat, spice level in words), **My dishes** (Liked with ★ for Crave,
Want to eat, Not for me) and the Passport (06). No layer-1 score, band or sweet spot is shown.
Users never edit the model directly: they steer with food (the answer scale in 12, list moves, Eat this).
(Revised 2026-12-23, decisions.md.)

## User stories

1. As someone who distrusts black-box picks, I want to see in plain words what the app thinks my taste is, so that I trust its picks. (P4, P5, P6: ratings and photos are not trusted)
2. As someone whose taste is drifting since moving, I want to see my taste profile change as I teach the app, so that I know it keeps up with me. (P1, P3, P4, P5, P7)
3. As someone who said "Not for me" by mistake, I want to undo it from a list at any time, so that a dish type comes back. (PRD §6.4)
4. As someone who saved dishes to try, I want to find them again, so that I can eat them later.
5. As someone whose rules change (new allergy, trying vegetarian), I want to edit my rules in one place, so that picks stay safe. (P2, P5, P6, P7)
6. As someone proud of my food range, I want to share my identity card, so that friends see what I'm into.

## Acceptance criteria

**Identity card**

- AC-05-01 (revised 2026-12-23): Given My Taste opens, then the identity card shows: level as "Level {n} · {name}" (06), the display name (or nothing when no name is set), up to 2 taste-profile tags (AC-05-28; none when no tag has enough evidence), "{d} dishes · {c} places" (from Passport stamps), home place(s), and a progress bar with the caption "{k} more places to {next level}" (or no bar at the top level).
- ~~AC-05-02~~ Retired 2026-12-23: fixed identity phrases per dimension (e.g. "Warm-spice devotee") label the person and come from layer 1; replaced by taste-profile tags (AC-05-28).
- AC-05-03 (revised 2026-12-23; rewritten 2026-12-25 to cover every answer source): Given tags are shown, then they change only when the answers behind them change (12, AC-12-19: a batch is applied, onboarding completes, a "How was it?" answer (04), a Today card signal (02), a dish moved between lists, or any of these undone) or the user hides a tag, never mid-batch.
- AC-05-04 (revised 2026-12-23): Given the user taps the card, then the system share sheet opens with a short text ("My taste: {tag}, {tag}. Level {n} · {name} on Flavor Hunter.", or without the tag part when there is none) and no personal data beyond the display name.

**Tolerance bands (retired 2026-12-23)**

- ~~AC-05-05~~ Retired 2026-12-23: tolerance bands show layer-1 values and a sweet spot; the taste profile shows no layer-1 scores (12, AC-12-03).
- ~~AC-05-06~~ Retired 2026-12-23: tolerance bands show layer-1 values and a sweet spot; the taste profile shows no layer-1 scores (12, AC-12-03).
- ~~AC-05-07~~ Retired 2026-12-23: tolerance bands show layer-1 values and a sweet spot; the taste profile shows no layer-1 scores (12, AC-12-03).
- ~~AC-05-08~~ Retired 2026-12-23: tolerance bands show layer-1 values and a sweet spot; the taste profile shows no layer-1 scores (12, AC-12-03).
- ~~AC-05-09~~ Retired 2026-12-23: tolerance bands show layer-1 values and a sweet spot; the taste profile shows no layer-1 scores (12, AC-12-03).
- ~~AC-05-10~~ Retired 2026-12-23: tolerance bands show layer-1 values and a sweet spot; the taste profile shows no layer-1 scores (12, AC-12-03).
- ~~AC-05-11~~ Retired 2026-12-23: tolerance bands show layer-1 values and a sweet spot; the taste profile shows no layer-1 scores (12, AC-12-03).
- ~~AC-05-12~~ Retired 2026-12-23: tolerance bands show layer-1 values and a sweet spot; the taste profile shows no layer-1 scores (12, AC-12-03).

**My rules**

- AC-05-13 (rewritten 2026-12-24, owner decision): Given My Taste, then one summary row shows the rules in short form, safety first: diet and allergies, then ingredients the user doesn't eat, spice level last ("Vegetarian · No peanuts · Skip cilantro · Medium heat", or "No rules set"; the order of AC-05-29), and pushes the My rules screen.
- AC-05-14: Given My rules, then it uses the same controls as onboarding steps 3 and 4 (13 rules, skips, heat, numbing), and each change is saved at once and confirmed with a short toast.
- AC-05-15: Given a rule is added, then Today picks and the Swipe batch that break it are removed before the user can see them again (07). **[safety]**
- AC-05-16: Given a rule is removed or heat is raised, then the change applies at the next Today refresh or new batch; a toast says "Your picks update on the next refresh."

**My dishes (revised 2026-12-23; was the ledger)**

- AC-05-17 (revised 2026-12-23): Given My Taste, then a "My dishes" section shows three rows with counts: Liked (Crave and Would order answers, Crave marked ★ and listed first; plus the onboarding favourites (AC-01), display only: no ★, a caption-1 secondary "Favourite" caption in place of the date, sorted by their onboarding date with the other non-Crave rows; they stay non-answers for the replay and scoring (AC-12), and a favourite row has no Remove action; when a favourite dish also has an answer, Remove on its Liked row withdraws the answer and the row turns into its Favourite row with the toast "Answer removed. Still a favourite." and Undo; coordinator defaults 2026-12-26), Want to eat, Not for me; each pushes a list screen sorted newest first. There is no No impression list.
- AC-05-18: Given a list row, then it shows image tile, dish name, flag + place, and the date or source ("from Swipe", "from Today", "from feedback").
- AC-05-19 (revised 2026-12-23): Given a Liked row (tapping ★ toggles Crave and Would order), then tapping it opens the dish detail; a "Cook" action opens the Recipe screen (08); Remove is available by swipe action and in Edit mode.
- AC-05-20 (revised 2026-12-23): Given a Want to eat row (optional filter chips Cook · Eat out), then Remove is available, and an **Eat this** button logs the meal and stamps the Passport exactly as in 02 (Q18).
- AC-05-21: Given a Not for me row, then an always-visible "Undo" text button removes the negative signal and the row; a toast says "Moved back. We'll show dishes like this again. Your picks update on the next refresh." with its own Undo for 5 s.
- AC-05-22 (revised 2026-12-23): Given a list is empty, then it shows one line: Liked "Dishes you crave or would order show up here."; Want to eat "Save a pick or tap + Want to eat after a batch to keep it here."; Not for me "Nothing here. Dishes you ask us not to show again appear here, and you can bring them back."

**Settings and states**

**Taste profile (added 2026-12-23)**

- AC-05-28 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given My Taste, then a "Taste profile" section shows up to `TAG_MAX_SHOWN` (5) tags chosen by the rules in 12 (AC-12-19 and Appendix A: ≥ 3 positive dishes, positive share ≥ 0.75, ranked by evidence (Crave 3, Would order 1), then the newest ★, then the most specific tag), each named after the food (never the person) with `TAG_EXAMPLES_MIN`–`TAG_EXAMPLES_MAX` (2–3) example dishes the user answered, Crave first. Given no tag qualifies, then it lists the user's starting dishes instead. Each tag has a "Not right" action that hides it (AC-12-20) with Undo.
- AC-05-29 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given the Taste profile, then a "Food rules" part sits under the tags: diet, allergies, ingredients the user doesn't eat (the skip terms, including those picked through "Has something I don't eat", shown as the stored term of 12 AC-12-32 (citation added 2026-12-26), which are the same list as the profile's `avoid_ingredients`, 12, AC-12-05), and spice level in words; it opens My rules (AC-05-13, AC-05-14). Nothing shows a layer-1 dimension, score, band or sweet spot.
- AC-05-30: Given the Not for me list, then it holds only dishes answered with Don't show again (03, 02); a plain Wouldn't order answer never adds a dish to it. Moving a dish between any two lists replaces its answer (AC-12-08).

- AC-05-23: Given the Settings button, then a pushed Settings screen shows Name (editable), Account (09), Start over and Delete account (09).
- AC-05-24: Given the user taps the My Taste tab while it has a dot badge (after Picks Refreshed or a new stamp), then the badge clears.
- AC-05-25: Given My Taste fails to load, then an error message with Try again shows; cached data, if any, is shown read-only with "Couldn't refresh".
- AC-05-26: Given dark mode, then the identity card and every section use semantic colours (no fixed light colours; audit B6).
- ~~AC-05-27~~ Retired 2026-12-24 (owner): first-use tips are removed (labels-only rule); the comfort zone it pointed at is retired too.

## Out of scope (v1)

- Editing bands, sliders, radar charts, numeric scores (design.md §9.3, PRD §6.3); tolerance bands of any kind.
- Extreme badges from layer 1 (postponed 2026-12-23).
- A 9:16 share image (text share only in v1).
- "Find" on Liked rows (restaurant layer; audit X2). "See all" rows (lists are pushed screens; audit M11).

## Data dependencies

- Reads: profile state and tags (12), `taste_profile_snapshots` (previous tag set for change lines), list tables, `stamps`, `profiles`, `user_rules`, `user_heat`, `user_skip_terms`.
- The engine exposes tags with example dish ids only; the UI never receives raw model parameters or layer-1 values.
- Writes: list moves and removals (answer changes, `user_signals.undone_at`; each removed list row records why, 11 AC-11-58, citation added 2026-12-26), hidden tags, rules (07), display name.
- Old rows from before the shared answer scale (Loved it feedback, Want to try, old Today "Not for me" and "Save", old Swipe "Nope") fill Liked (★), Want to eat and Not for me at read time through the legacy table in 11 (AC-11-48, added 2026-12-24, owner decision; old Swipe "Nope" added 2026-12-25, owner decision); no list row is written for them.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `my_taste_opened` | `had_badge` | — |
| `tag_hidden` | `tag_id`, `n_evidence` | tag quality |
| `list_moved` | `dish_id`, `from`, `to` | — |
| `ledger_list_opened` | `list` | — |
| `ledger_item_removed` | `list`, `dish_id` | — |
| `not_for_me_undone` | `dish_id`, `source` (`ledger` / `toast`), `days_since_signal` | M8 |
| `rules_changed` | `added`, `removed`, `heat_from`, `heat_to`, `numbing_from`, `numbing_to`, `skips_changed` | — |
| `identity_shared` | — | — |

## Open questions

1. ~~Ledger lists (Q2)~~, ~~tolerance bands (Q5)~~ and ~~identity tags (Q7)~~: decided 2026-12-23 (decisions.md: My dishes lists; no layer-1 display; taste-profile tags from fixed naming rules, no AI call).
4. **Eat this on Want to eat rows** (Q18, PRD open question 2). *Default: yes.*
5. ~~My rules vs PRD §6.3 (Q25)~~: retired 2026-12-24 (owner, spec-gap sweep): the heat setting is a hard user rule (07, AC-07-25); the learned ceiling applies inside it and a Crave never lifts the user's own setting (12, AC-12-28). There is no heat band to re-seed.
6. ~~Which 6 dimensions show by default~~: moot, no dimensions are shown (2026-12-23).
