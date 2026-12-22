# 05 · My Taste

| | |
|---|---|
| Status | Build in v1 |
| Source | design.md §9.1–9.4, §10, §17; prototype screens [My Taste](../design/reference/light/mytaste.png), [full](../design/reference/light/mytaste-full.png), [new user](../design/reference/light/mytaste-new-user.png), [tolerance bands](../design/reference/light/mytaste-tolerance-bands-unmounted.png), [explain sheet](../design/reference/light/mytaste-explain-sheet.png), [ledger](../design/reference/light/mytaste-ledger-open.png), [ledger full](../design/reference/light/mytaste-ledger-open-full.png), [undo toast](../design/reference/light/mytaste-undo-toast.png), [settings](../design/reference/light/mytaste-settings.png), [start over](../design/reference/light/mytaste-start-over-confirm.png); audit rows M1–M11, D2, D9, B5, K11, K12 |
| Depends on | 11 (profile snapshots, band derivation), 03/04 (signals), 06 (Passport section, level), 07 (My rules), 09 (Settings, Start over) |

## Summary

My Taste shows people why the app knows them and lets them correct it. It has an identity card (name, level,
2–3 flavour identity tags, dishes and places eaten, home), read-only **tolerance bands** ("Your comfort zone"),
a My rules summary, the ledger (Loved, Want to try, Not for me) with one-tap Undo, and the Passport (06).
Users never edit the model directly: they steer with food (Too spicy, Not for me, Want to try, Had it, Eat this).

## User stories

1. As someone who distrusts black-box picks, I want to see in plain words what the app thinks my taste is, so that I trust its picks. (P4, P5, P6: ratings and photos are not trusted)
2. As someone whose taste is drifting since moving, I want to see my comfort zone change as I teach the app, so that I know it keeps up with me. (P1, P3, P4, P5, P7)
3. As someone who said "Not for me" by mistake, I want to undo it from a list at any time, so that a dish type comes back. (PRD §6.4)
4. As someone who saved dishes to try, I want to find them again, so that I can eat them later.
5. As someone whose rules change (new allergy, trying vegetarian), I want to edit my rules in one place, so that picks stay safe. (P2, P5, P6, P7)
6. As someone proud of my food range, I want to share my identity card, so that friends see what I'm into.

## Acceptance criteria

**Identity card**

- AC-05-01: Given My Taste opens, then the identity card shows: level as "Level {n} · {name}" (06), the display name (or nothing when no name is set), 2–3 identity tags, "{d} dishes · {c} places" (from Passport stamps), home place(s), and a progress bar with the caption "{k} more places to {next level}" (or no bar at the top level).
- AC-05-02: Given identity tags, then they come from a fixed, owner-reviewed list of culinary phrases (one per flavour dimension and direction, e.g. "Bright & sour", "Warm-spice devotee"), chosen from the profile; when no dimension stands out the single tag is "Open to anything". (Q7)
- AC-05-03: Given tags are shown, then they change only when a Picks Refreshed happens or onboarding completes, never mid-session.
- AC-05-04: Given the user taps the card, then the system share sheet opens with a short text ("I'm a {tag}, {tag} eater. Level {n} · {name} on Flavor Hunter.") and no personal data beyond the display name.

**Tolerance bands ("Your comfort zone")**

- AC-05-05: Given My Taste, then a "Your comfort zone" section shows 6 rows: Heat (mild ↔ hot), Sour (gentle ↔ puckery), Sweet (barely ↔ very), Umami (light ↔ deep), Richness (light ↔ rich), Funk (clean ↔ funky). Each row has a track, a band (comfort range) and a marker (sweet spot), with end labels and no numbers.
- AC-05-06: Given a dimension with little evidence, then its band is drawn as uncertain (dashed edge) with the caption "Still learning".
- AC-05-07: Given a Picks Refreshed changed a band, then on the next visit that band animates once from its old to its new extent (jumps under Reduce Motion) and shows "Changed"; the caption is gone on the visit after.
- AC-05-08: Given each band row, then its accessible label reads in words, e.g. "Heat: you enjoy mild to medium, sweet spot is medium. Still learning."
- AC-05-09: Given bands, then nothing on them is draggable or looks tappable (no handles, no hover state).
- AC-05-10: Given "What do these mean?" under the bands, then a sheet explains: "The shaded band is your comfort zone — dishes inside it are ones you're likely to enjoy. The dot is your sweet spot. To change it, tell us how dishes taste to you — tap Too spicy or Not for me on any pick." with a "Got it" button.
- AC-05-11: Given "Show all flavors", then a pushed screen lists every dimension that carries ranking weight (11) in the same row style; dimensions that failed validation are not shown.
- AC-05-12: Given a brand-new user who has not finished onboarding, then the bands section is not shown; given onboarding done but no Swipe or feedback yet, then all bands show "Still learning".

**My rules**

- AC-05-13: Given My Taste, then one summary row shows the rules in short form ("Medium heat · No peanuts · Skip cilantro", or "No rules set") and pushes the My rules screen.
- AC-05-14: Given My rules, then it uses the same controls as onboarding steps 3 and 4 (13 rules, skips, heat, numbing), and each change is saved at once and confirmed with a short toast.
- AC-05-15: Given a rule is added, then Today picks and the Swipe batch that break it are removed before the user can see them again (07). **[safety]**
- AC-05-16: Given a rule is removed or heat is raised, then the change applies at the next Today refresh or new batch; a toast says "Your picks update on the next refresh."

**Ledger**

- AC-05-17 (rewritten 2026-12-21, owner decision): Given My Taste, then a section shows three rows with counts: Loved, Want to try, Not for me; each pushes a list screen sorted newest first. There are no other lists: Swipe's Had it answers go to Loved or Not for me, or to no list for It was fine (03, AC-03-17). (Q2)
- AC-05-18: Given a list row, then it shows image tile, dish name, flag + place, and the date or source ("from Swipe", "from Today", "from feedback").
- AC-05-19: Given a Loved row, then tapping it opens the dish detail; a "Cook" action opens the Recipe screen (08); Remove is available by swipe action and in Edit mode.
- AC-05-20: Given a Want to try row, then Remove is available, and an **Eat this** button logs the meal and stamps the Passport exactly as in 02 (Q18).
- AC-05-21: Given a Not for me row, then an always-visible "Undo" text button removes the negative signal and the row; a toast says "Moved back. We'll show dishes like this again. Your picks update on the next refresh." with its own Undo for 5 s.
- AC-05-22: Given a list is empty, then it shows one line: Loved "Dishes you loved after eating them show up here."; Want to try "Swipe right or save a pick to keep it here."; Not for me "Nothing here. Dishes you turn down show up here, and you can bring them back."

**Settings and states**

- AC-05-23: Given the Settings button, then a pushed Settings screen shows Name (editable), Account (09), Start over and Delete account (09).
- AC-05-24: Given the user taps the My Taste tab while it has a dot badge (after Picks Refreshed or a new stamp), then the badge clears.
- AC-05-25: Given My Taste fails to load, then an error message with Try again shows; cached data, if any, is shown read-only with "Couldn't refresh".
- AC-05-26: Given dark mode, then the identity card and every section use semantic colours (no fixed light colours; audit B6).
- AC-05-27 (added 2026-12-21, owner decision, default): Given the first My Taste visit after the first Picks Refreshed, then a one-line tip above the comfort zone says "Your comfort zone moves as you swipe and give feedback." with a dismiss button; it hides after dismiss and never shows again on this device.

## Out of scope (v1)

- Editing bands, sliders, radar charts, numeric scores (design.md §9.3, PRD §6.3).
- A 9:16 share image (text share only in v1).
- "Find" on Loved rows (restaurant layer; audit X2). "See all" rows (lists are pushed screens; audit M11).

## Data dependencies

- Reads: `taste_profile_snapshots` (per dimension: comfort low/high, sweet spot, confidence; previous snapshot for "Changed"), `identity_tag_phrases` (fixed list), ledger tables, `stamps`, `profiles`, `user_rules`, `user_heat`, `user_skip_terms`.
- Band derivation: the engine exposes for each shown dimension `{low, high, sweetSpot, uncertain}` on a 0–1 display scale; "uncertain" when confidence is below a fixed threshold (engine constant, 11). The UI never receives raw model parameters.
- Writes: ledger removals/undo (`user_signals.undone_at`), rules (07), display name.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `my_taste_opened` | `had_badge` | — |
| `bands_help_opened` | — | comprehension |
| `all_flavors_opened` | — | — |
| `ledger_list_opened` | `list` | — |
| `ledger_item_removed` | `list`, `dish_id` | — |
| `not_for_me_undone` | `dish_id`, `source` (`ledger` / `toast`), `days_since_signal` | M8 |
| `rules_changed` | `added`, `removed`, `heat_from`, `heat_to`, `numbing_from`, `numbing_to`, `skips_changed` | — |
| `identity_shared` | — | — |

## Open questions

1. **Ledger lists** (Q2): *Default: Loved / Want to try / Not for me; Save for later → Want to try.* Curious was removed from Swipe by the owner on 2026-12-21 (03); the three lists stay.
2. **Tolerance bands** (Q5): coded but never mounted in the prototype. *Default: in scope as specified here (design.md §9.3).*
3. **Identity tags** (Q7): LLM-generated (design.md) or fixed phrases (prototype)? *Default: fixed, owner-reviewed phrases; no AI call, no failure state, stable wording.*
4. **Eat this on Want to try rows** (Q18, PRD open question 2). *Default: yes.*
5. **My rules vs PRD §6.3** (Q25): heat and numbing are editable in My rules, while PRD §6.3 says users steer only with food. *Default: rules are settings that filter, not edits of the learned profile; changing heat re-seeds the heat band as "Still learning". PRD wording to be clarified.*
6. Which 6 dimensions show by default if Sour is split in the data (sour_citrus vs sour_ferment, 11)? *Default: "Sour" shows sour_citrus; sour_ferment appears only under "Show all flavors" if it passes validation.*
