# 06 · Passport

| | |
|---|---|
| Status | Build in v1 |
| Source | design.md §9.2 (level), §9.5, §7.7, §8.3; prototype screens [Passport on My Taste](../design/reference/light/mytaste-passport.png), [full Passport](../design/reference/light/mytaste-passport-all.png), [stamp toast](../design/reference/light/today-eating-toast.png), [tab dot](../design/reference/light/swipe-after-refresh-tab-dot.png); audit rows K13, K14, K15, A16, D3, D6, N2 |
| Depends on | 02/03/05 (Eat this), 11 (country codes, place display names, regions), 09 (data deletion) |

## Summary

The Passport is a record of real meals. Every **Eat this** creates a stamp for that dish; stamps are grouped and
counted by place (country or territory), and the number of places sets the user's level on the identity card.
Want to eat dishes appear as outline stamps. Place names and flags come from one places table (11), so every
screen names a place the same way.

## User stories

1. As someone exploring food from many places, I want a stamp for each dish I actually ate, so that I can see how far my eating has travelled. (P1, P2, P4: best memories are discoveries)
2. As someone who eats the same favourite often, I want repeat meals to count on one stamp, so that the Passport is about range, not volume.
3. As someone from a region with a contested name, I want places named in a neutral, internationally accepted way, so that the app never disrespects where I or my friends come from.
4. As someone who saved dishes to try, I want to see them as empty outlines next to my stamps, so that I know what is left to taste.

## Acceptance criteria

**Stamps**

- AC-06-01: Given the user taps Eat this (Today card, Recipe screen, Swipe detail sheet or Want to eat row), then one stamp record is created for that dish with the meal time; this is the only way a stamp is created (saving, viewing a recipe, swiping or sharing never stamps). **[rule PRD §6.5]**
- AC-06-02: Given the user eats a dish that already has a stamp, then no new stamp appears; the stamp shows a count badge "×{n}".
- AC-06-03: Given the Eat this is undone (toast Undo), then that meal's contribution to the stamp (and the count, level and place totals) is removed; if it was the only meal, the stamp disappears.
- AC-06-04: Given the first stamp from a place the user has never stamped (and it is not their first stamp ever), then the toast reads "Stamped! {flag} First stamp from {place}."; otherwise "Stamped! {Dish} added to your Passport."
- AC-06-05 (rewritten 2026-12-21, owner decision): Given a new stamp, then the My Taste tab shows a dot badge until My Taste is opened, a light haptic plays where supported, and on the first My Taste or Passport visit after it the new stamp plays once: its flag fades in while its accent ring draws around it (about 450 ms, DESIGN 7 `stamp-in`); under Reduce Motion it simply appears complete. No spring or drop. The first visit to either My Taste or Passport marks the new stamp seen, so the ring plays once in total, not once per screen, and under Reduce Motion the stamp shows its final state with no animation (added 2026-12-26, coordinator default).
- AC-06-06 (revised 2026-12-25 to the shared answer scale): Given any feedback answer on an eaten dish (Wouldn't order and Don't show again included; 04, AC-04-08), then the stamp stays.

**Passport on My Taste**

- AC-06-07: Given My Taste, then a "Food passport" section shows the most recent stamps in a 4-column grid (flag, short dish name, accent ring (DESIGN 5.14), ×n badge), at most one row of faint empty slots, and "See all" when there are more than 8 stamps.
- AC-06-08: Given no stamps, then the section shows one line: "Tap Eat this on a pick to collect your first stamp." and one row of empty slots.

**Full Passport**

- AC-06-09: Given "See all", then a pushed screen shows the subtitle "{d} dishes from {p} places" and one section per place, sorted by number of stamps (then name), with header "{flag} {place} ({count})" and the stamps of that place.
- AC-06-10 (revised 2026-12-23): Given the user has Want to eat dishes, then a last section "Want to eat" shows them as outline stamps (no ring fill); tapping one opens the dish with Eat this. (Q6)
- AC-06-11: Given a dish whose country is unknown in the catalog, then its stamp is grouped under its cuisine region name (e.g. "West Africa") and does not count toward places or level.
- AC-06-19 (added 2026-12-28, coordinator default 2026-12-28, owner can change; #306, 11 AC-11-65): Given a published catalog that changes a dish's place, then the user's existing stamps of that dish follow the new place the next time any stamp view loads (My Taste, Passport, the "Stamped · {place}" line): stamps are derived from `meal_logs` by `dish_id` and the place is read from the current catalog, so no `meal_logs` row is written, moved or deleted. For `SEA-MCL-027/ref` Lao sticky rice (no place before, LA after; "stamps move OK", coordinator default 2026-12-28): its stamp leaves the region section `Myanmar, Cambodia, Laos` (AC-06-11) for the Laos section (flag and name from the places table, AC-06-12), keeps its count and first and last meal times, and Laos counts once toward places and level (AC-06-13, AC-06-14). The change shows no stamp toast, no "First stamp from" toast, no level-up toast and no stamp animation, and writes no `stamp_created` or `level_up` event, because no Eat this happened (AC-06-04, AC-06-05, AC-06-15, AC-06-18); the level and "{d} dishes from {p} places" may simply read higher. A later Eat this of the dish is a repeat stamp (AC-06-02), never a "First stamp from Laos" toast for a user who already had it. Given the 5 `shared` dishes with no place (`ME-CA-007/ref` Shashlik; `ME-LEV-029/ref`, `ME-LEV-045/ref`, `ME-LEV-047/ref`, `ME-LEV-055/ref`), then their stamps stay under their catalog region (`Central Asia & Caucasus` for Shashlik, `Levant` for the other four) and count toward no place and no level, and none of their `inspired_by` places receives a stamp (AC-06-11, AC-06-17).

**Place names and counting**

- AC-06-17: Given Eat this on any dish, then the stamp counts only for the dish's own place (`country_code`), whatever its origin kind; the places in `inspired_by` never receive a stamp or count toward places or level. A `shared` dish stamps the place the catalog files it under (its `country_code`, which is always one of its `inspired_by` places), or follows AC-06-11 when it has none.
- AC-06-12: Given any place name shown anywhere in the app (Passport, card origin line, home picker, share text), then it is the display name from the single `places` table (11): the ISO 3166 English short name, or the override kept as data in `data/seed/places/place_overrides.csv`. The mark before it is the table's flag, or the neutral location icon when the table gives the place no flag. No screen builds its own place name or flag.
- AC-06-13: Given counting places, then each ISO code counts once, as its own place, matching how it appears in the Passport.
- AC-06-14: Given the user's level, then it is computed from the number of stamped places: Level 1 Homebody (0), 2 Taster (2), 3 Explorer (4), 4 Wanderer (7), 5 Navigator (11), 6 Cartographer (16); the progress caption names the next level and how many places are missing. (Q8)
- AC-06-15 (rewritten 2026-12-21, owner decision): Given a level-up after Eat this, then the stamp toast is followed by "You're now a {level name}." with a "Share" button (one toast at a time; the level toast waits until the stamp toast closes). Share opens the system share sheet with the identity-card text of AC-05-04, or copies it and shows "Copied" where the share sheet is missing; nothing else about the user is shared.
- AC-06-18 (added 2026-12-21, owner decision): Given a saved Eat this that is the first stamp from a place the user has never stamped, or that raises the level, then the small stamp mark on the card's "Stamped · {place}" line (AC-02-35) plays one short press (about 400 ms, DESIGN 7 `stamp-press`), once; no other Eat this plays it, and under Reduce Motion the mark appears still.
- AC-06-16: Given an account is deleted or Start over is confirmed (09), then all stamps, meal logs and counts for that user are deleted.

## Out of scope (v1)

- Country pages with a large stamp (design.md §9.5 milestones); continent milestones.
- Rotated "hand-collected" stamps, spring drop animation (audit G7, A16); any stamp motion beyond AC-06-05 and AC-06-18.
- Sharing the Passport as an image; public profiles; comparing with friends (could come with 10).
- Stamps for dishes eaten outside the app other than via Eat this on a Want to eat row.

## Data dependencies

- Tables: `meal_logs` (meal_id, user_id, dish_id, eaten_at, source: `today` / `recipe` / `swipe` / `want_to_try`, undone_at; `want_to_try` is the stored value for Eat this on a Want to eat row, kept from before the list was renamed), `stamps` view or table (user_id, dish_id, first_eaten_at, count), `places` (iso2, display_name, flag, region; from pipeline `countries.csv`, 11).
- Catalog: `dish.country_code` (ISO alpha-2, nullable), `dish.region`.
- Derived: places stamped, level, next-level gap; computed on the server so all screens agree.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `stamp_created` | `dish_id`, `place_code`, `first_for_place`, `count_after`, `source` | M2 (via eat_this), review |
| `stamp_removed` | `dish_id`, `reason` (`undo`) | — |
| `level_up` | `level` | — |
| `passport_opened` | `n_stamps`, `n_places` | — |

## Open questions

1. **Outline stamps** (Q6): for Curious (prototype) or Want to try (design.md)? *Default: Want to try (follows Q2).* The list is named Want to eat since 2026-12-23.
2. **Level basis** (Q8): design.md counts "countries and regions explored"; the prototype counts stamped countries with thresholds 0/2/4/7/11/16. *Default: prototype thresholds, counting places.*
3. **Place-name list** (Q22). *Default: ISO English short names everywhere, plus the overrides file `data/seed/places/place_overrides.csv`; any change to it needs the owner.*
4. Wording "places" vs "countries" in counts ("7 countries"). *Default: "places", because not every place is a country.*
5. Multi-country dishes (catalog flag) count for one place only. *Default: the dish's primary country code.*
