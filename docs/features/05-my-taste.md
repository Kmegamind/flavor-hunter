# 05 · My Taste

| | |
|---|---|
| Status | Build in v1 |
| Source | design.md §9.1–9.4, §10, §17; prototype screens [My Taste](../design/reference/light/mytaste.png), [full](../design/reference/light/mytaste-full.png), [new user](../design/reference/light/mytaste-new-user.png), [tolerance bands](../design/reference/light/mytaste-tolerance-bands-unmounted.png), [explain sheet](../design/reference/light/mytaste-explain-sheet.png), [ledger](../design/reference/light/mytaste-ledger-open.png), [ledger full](../design/reference/light/mytaste-ledger-open-full.png), [undo toast](../design/reference/light/mytaste-undo-toast.png), [settings](../design/reference/light/mytaste-settings.png), [start over](../design/reference/light/mytaste-start-over-confirm.png); audit rows M1–M11, D2, D9, B5, K11, K12 |
| Depends on | 12 (taste model: tags, lists, answer scale, home countries), 11 (profile snapshots), 03/04 (signals), 06 (Passport section, level, places table), 07 (My rules), 09 (Settings, Start over, RLS), 01 (home picker), 02 (home pick) |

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
- AC-05-03 (revised 2026-12-23; rewritten 2026-12-25 to cover every answer source): Given tags are shown, then they change only when the answers behind them change (12, AC-12-19: a batch is applied, onboarding completes, a "How was it?" answer (04), a Today card signal (02), a dish moved between lists, a favourite added or removed (AC-05-42, added 2026-12-28), or any of these undone) or the user hides a tag, never mid-batch.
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

**Home (added 2026-12-26, owner decision, #288; P2, not blocking v1)**

Homes are set in onboarding step 1 (01, AC-01-05–AC-01-09) and edited here afterwards. `user_homes` stays the only
stored copy (12, AC-12-01). Placement and copy marked "proposed" are owner question 7 below.

- AC-05-31 (added 2026-12-26, owner decision; rewritten 2026-12-27, coordinator default): Given My Taste after onboarding, then a "Home" row sits under the Food rules part (AC-05-29) and shows the user's homes in their stored order as "{flag} {place}" entries joined by " · " (place marks and names from the places table only, 06 AC-06-12), or "No home set" when the user has none; the row's screen reader name always starts with "Home:" ("Home: {places}", or "Home: No home set" when empty); tapping it pushes the Home screen. (Placement and the "No home set" text proposed, owner question 7.)
- AC-05-32 (added 2026-12-26, owner decision; rewritten 2026-12-27, coordinator default): Given the Home screen, then it lists the user's homes in their stored order, each removable, and under them the place search and place list of onboarding step 1 (01, AC-01-05, AC-01-06); tapping a place that is not a home adds it as the last home; a place that is already a home shows as selected and is never stored twice; only place codes in the places table can be homes (06, AC-06-12; a save with any other code is refused per AC-05-35); how many homes a user may keep is the onboarding rule (01, AC-01-07), with no other limit.
- AC-05-33 (added 2026-12-26, owner decision; rewritten 2026-12-27, coordinator default): Given a home on the Home screen, when the user removes it (the Edit mode remove control, or tapping its selected row in the place list; a swipe-to-remove action is a later alternative, not v1), then it is removed at once, also when it is the last home, with no confirmation, and a toast "Removed {place}." with Undo shows (5.11); Undo puts it back at its old position. (Toast text and no confirmation proposed, owner question 7.)
- AC-05-34 (added 2026-12-26, owner decision; rewritten 2026-12-27, coordinator default): Given two or more homes, when the user reorders them (the Edit mode "Reorder {place}" menu with "Move up" / "Move down", DESIGN 6.9a; drag reorder is a later alternative, not v1), then the menu is fully visible and never clipped by the list group, the new order is stored as `user_homes.position` 1..n with no gap or duplicate, and it sets the order of `home_countries` (12, AC-12-01), of the identity card's home line (AC-05-01) and of the Home row (AC-05-31); a visually hidden polite live region says "{place} moved to position {n}" only after the save succeeds (a failed save announces nothing about the move and follows AC-05-35). Order changes no score and no home-slot choice: the engine uses every home alike (12, AC-12-09, AC-12-27).
- AC-05-35 (added 2026-12-26, owner decision; rewritten 2026-12-27, coordinator default): Given any add, remove, Undo or reorder, then it is saved at once to `user_homes` only (no other table or column holds homes, 12 AC-12-01; stored as AC-05-39 says, citation added 2026-12-27), and the toast "Saved. Your picks update on the next refresh." shows (the remove toast of AC-05-33 takes its place for a removal); given the save fails, then the list returns to its stored state and an inline error "Couldn't save. Try again." shows under it; given a save carries a place code that is not in the places table (06, AC-06-12), then the server refuses the whole save, nothing is stored and the same inline error shows.
- AC-05-36 (added 2026-12-26, owner decision): Given the user has no home (skipped in onboarding, or removed the last one), then the Home screen shows the onboarding skipped note (01, AC-01-09) in place of the list, with the place search and list under it to add one; the identity card shows no home line (AC-05-01).
- AC-05-37 (added 2026-12-26, owner decision): Given homes were changed, then the next Today picks build (Show my picks or Refresh picks, 02 AC-02-03, AC-02-08) and the next Swipe batch (03) read the new `user_homes`: P(eaten) uses the new homes (12, AC-12-09), the home slot and the Taste of home guarantee follow 12 AC-12-27 and 02 AC-02-11 / AC-02-12 over the new homes, with no home the home slot is a best match pick and no Taste of home tag or marker shows (12 AC-12-27, 02 AC-02-13, AC-02-40), and a starter stack counts `HOME_CARD_MAX` over all homes together (12 AC-12-11, 01 AC-01-24). Picks already on screen and a batch in progress do not change. A home change writes, rewrites or deletes no answer, list row, signal, favourite, meal, stamp or taste-profile snapshot.
- AC-05-38 (added 2026-12-26, owner decision; data source; rewritten 2026-12-27, coordinator default): Given the Home row or the Home screen loads, then it reads the signed-in user's `user_homes` rows (`place_code`, `position`) joined to the places table (06, AC-06-12); after the load every row has a non-null `place_code`, `position` and display name (allowed null rate 0); the flag may be null when the places row exists with a display name, and then the neutral location icon of AC-06-12 shows. Given the load fails, then the Home screen shows "Couldn't load your homes." with a Try again action that repeats the load. Reads and writes go only to the user's own rows (09, AC-09-07); a database test checks that one user cannot read, add, reorder or remove another user's homes. **[privacy]**
- AC-05-39 (added 2026-12-27, coordinator decision, #320): Given a save of homes from any writer (onboarding step 1, 01 AC-01-05–AC-01-09, and the Home screen, AC-05-32–AC-05-35), then the app stores it only by one call to the database function `public.save_homes(place_codes text[])`, and no app code deletes, inserts or updates `user_homes` rows any other way. One call replaces the signed-in user's whole home list in one transaction: afterwards the user's `user_homes` rows are exactly the given codes, in the given order, with `position` 1..n (no gap, no duplicate); an empty list leaves the user with no home (Skip for now, 01 AC-01-09; removing the last home, AC-05-33). Given any error inside the call, including one raised after the old rows were removed, then the call fails and the user's stored rows are exactly those before the call (a database test forces such an error and checks this). Given a list with a code that is not an `iso2` in the `places` table (06 AC-06-12), a code listed twice, or a code that is not two upper-case letters, then the call fails and nothing is written. Given two calls for the same user at the same time, then the stored rows afterwards equal one of the two lists in full, never a mix and never a position gap. A failed call is the failed save of AC-05-35 (a refused code is its refused save); no new copy. **[privacy]**
- AC-05-40 (added 2026-12-27, coordinator decision, #320): Given `public.save_homes`, then it takes no user id parameter and acts only on `auth.uid()`; it runs as `security invoker` (so the own-rows policies of AC-05-38 and 09 AC-09-07 apply to every row it touches) with a fixed `search_path`; only the `authenticated` role may execute it (not `anon` or `public`), and a call with no signed-in user fails and writes nothing. A database test checks that user A's call never reads, adds, reorders or removes user B's rows. The function ships as a migration in `supabase/migrations/` and goes live only through the owner's live-database step. **[privacy]**
- AC-05-41 (added 2026-12-28, coordinator default pending, #309): Given My Taste after onboarding, then a "Favourites" row sits under the Home row (AC-05-31) and shows the user's onboarding favourites in position order as dish names joined by " · ", or "No favourites" when the user has none; its screen reader name always starts with "Favourites:"; tapping it pushes the Favourites screen (DESIGN 6.9b). The Favourites screen lists the favourites in position order (image tile, name, flag + place, as the onboarding step-2 rows, 01 AC-01-11), each removable, and while fewer than 3 are kept it shows under them the onboarding step-2 search with its suggestions, "Find this dish" AI lookup, pending, "Which one?" and failure rows (01, AC-01-10 to AC-01-14; 08). The user may keep 0 to 3 favourites (`MAX_FAVOURITES`); a dish already a favourite is never stored twice; search results are not filtered by the user's rules, and a favourite that breaks a rule is kept as a taste signal and never recommended (01 AC-01-16; 07 AC-07-20 for looked-up dishes). Replacing a favourite is a Remove followed by an add; there is no separate replace control. Liked keeps showing favourites as display-only Favourite rows without Remove (AC-05-17).
- AC-05-42 (added 2026-12-28, coordinator default pending, #309): Given the user removes a favourite on the Favourites screen, then it is removed at once with no confirmation, also when it is the last one, and the toast "Removed {dish} from favourites." with Undo shows (DESIGN 5.11); Undo puts it back at its old position. Given the user adds one, then it takes the lowest free position (1 to 3) and the toast "Saved. Your picks update on the next refresh." shows. Each add, remove or Undo is one single-row write to `user_favourites` (one insert or one delete, so a failure never leaves part of a change stored; the onboarding whole-list save, `saveFavourites`, is not used for these edits); given the write fails, then the list returns to its stored state and the inline error "Couldn't save. Try again." shows under it. Given favourites changed, then the next Today picks build and the next Swipe batch read the new favourites as Crave anchors (12, AC-12-04), a batch in progress and picks already on screen do not change (as homes, AC-05-37), and the taste-profile tags and the starting-dishes fallback follow the new favourites (AC-05-03, AC-05-28). Removing a favourite writes, rewrites or deletes no answer, list row, signal, meal, stamp or taste-profile snapshot; a dish that is also answered stays on Liked as its answer row. Removing a looked-up favourite keeps its `custom_dishes` row (so Undo can restore it; Start over and Delete account remove it, 09).
- AC-05-43 (added 2026-12-28, coordinator default pending, #309; data source): Given the Favourites row or screen loads, then it reads the signed-in user's `user_favourites` rows (`position`, `dish_id` or `custom_dish_id`) joined to `dishes` (catalog) or the user's own `custom_dishes` (lookup); after the load every row has a non-null `position` and display name (allowed null rate 0); the flag may be null where the place has none (06, AC-06-12). Positions may have gaps after a removal; every reader orders by `position`. Given the load fails, then the Favourites screen shows "Couldn't load your favourites." with a Try again action that repeats the load. Reads and writes go only to the user's own rows through the existing own-row policies (09, AC-09-07; no new policy or migration); a database test checks that one user cannot read, add or remove another user's favourites, or point a favourite at another user's custom dish. **[privacy]**

**My dishes (revised 2026-12-23; was the ledger)**

- AC-05-17 (revised 2026-12-23): Given My Taste, then a "My dishes" section shows three rows with counts: Liked (Crave and Would order answers, Crave marked ★ and listed first; plus the onboarding favourites (AC-01), display only: no ★, a caption-1 secondary "Favourite" caption in place of the date, sorted by their onboarding date with the other non-Crave rows; they stay non-answers for the replay and scoring (AC-12), and a favourite row has no Remove action (favourites are edited on the Favourites screen, AC-05-41, added 2026-12-28); when a favourite dish also has an answer, Remove on its Liked row withdraws the answer and the row turns into its Favourite row with the toast "Answer removed. Still a favourite." and Undo; coordinator defaults 2026-12-26), Want to eat, Not for me; each pushes a list screen sorted newest first. There is no No impression list.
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

- Reads: profile state and tags (12), `taste_profile_snapshots` (previous tag set for change lines), list tables, `stamps`, `profiles`, `user_rules`, `user_heat`, `user_skip_terms`, `user_homes` with the places table (AC-05-38, added 2026-12-26), `user_favourites` with `dishes` and `custom_dishes` (AC-05-43, added 2026-12-28).
- The engine exposes tags with example dish ids only; the UI never receives raw model parameters or layer-1 values.
- Writes: list moves and removals (answer changes, `user_signals.undone_at`; each removed list row records why, 11 AC-11-58, citation added 2026-12-26), hidden tags, rules (07), display name, homes (`user_homes` only, AC-05-35, added 2026-12-26; through `public.save_homes`, AC-05-39, added 2026-12-27), favourites (`user_favourites`, one row per write, AC-05-42, added 2026-12-28).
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
| `homes_changed` (added 2026-12-26, #288) | `action` (`add` / `remove` / `undo` / `reorder`), `n_homes` (after the change); no place code | — |
| `favourites_changed` (added 2026-12-28, #309) | `action` (`add` / `remove` / `undo`), `source` (`catalog` / `lookup`), `n_favourites` (after the change); no dish id or typed text | — |

## Open questions

1. ~~Ledger lists (Q2)~~, ~~tolerance bands (Q5)~~ and ~~identity tags (Q7)~~: decided 2026-12-23 (decisions.md: My dishes lists; no layer-1 display; taste-profile tags from fixed naming rules, no AI call).
4. **Eat this on Want to eat rows** (Q18, PRD open question 2). *Default: yes.*
5. ~~My rules vs PRD §6.3 (Q25)~~: retired 2026-12-24 (owner, spec-gap sweep): the heat setting is a hard user rule (07, AC-07-25); the learned ceiling applies inside it and a Crave never lifts the user's own setting (12, AC-12-28). There is no heat band to re-seed.
6. ~~Which 6 dimensions show by default~~: moot, no dimensions are shown (2026-12-23).
7. **Home editing look and copy** (#288, added 2026-12-26). The owner decided the scope (decisions.md 2026-12-26); these user-visible details are proposed defaults awaiting owner sign-off with the DESIGN 6.9a screenshots: (a) the entry is a "Home" row under Food rules (AC-05-31), not a Settings row; (b) removing a home, even the last one, needs no confirmation and shows "Removed {place}." with Undo (AC-05-33); (c) the empty row reads "No home set" (AC-05-31); (d) no accent mark on the Home row or screen (DESIGN 6.9a); (e) no maximum number of homes, as onboarding sets none (AC-01-07, AC-05-32). *Default: as written.*
8. **Favourites editing look and copy** (#309, added 2026-12-28, coordinator default pending). (a) The entry is a "Favourites" row under the Home row (AC-05-41), and Liked rows stay display only; (b) 0 to 3 favourites may be kept, removing the last one needs no confirmation; (c) replace is Remove then add, no replace control; (d) toast "Removed {dish} from favourites." with Undo, and "Saved. Your picks update on the next refresh." after an add (AC-05-42); (e) a removed looked-up favourite keeps its `custom_dishes` row until Start over or Delete account. *Default: as written; look signed off with the DESIGN 6.9b screenshots.*
