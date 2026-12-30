# 07 · Dietary rules and safety

| | |
|---|---|
| Status | Build in v1 (must) |
| Source | design.md §13 (no-gos as hard filters), §7.4; PRD §6.2, §7 Safety, §8; decisions.md (13 rules, unknown hidden); research E6, E9, H9, H13; prototype screens [no-gos](../design/reference/light/onboarding-3-nogos.png), [heat](../design/reference/light/onboarding-4-heat.png), [card diet tags](../design/reference/light/today-card.png), [no picks](../design/reference/light/today-no-picks.png), [My rules](../design/reference/light/mytaste-full.png); audit rows O6, O7, M7, C13, C14, R3, R5, R7, D4, D5, T9 |
| Depends on | 11 (dietary statuses, ingredient data, quality gates), 01/05 (rule input), 02/03/08/10 (every surface that shows a dish or recipe) |

## Summary

A recommendation that breaks a user's rules is the one failure the product cannot afford (PRD anti-goal). v1 supports
13 rules: Vegetarian, Vegan, Halal, No pork and the US "big 9" allergens (Milk/dairy, Eggs, Fish, Shellfish, Tree nuts,
Peanuts, Wheat/gluten, Soy, Sesame). Every dish has an explicit status per rule; **`unknown` is never treated as
compatible** and such dishes are hidden by default. Heat, numbing and free-text skips are personal limits applied the
same way. One shared eligibility function decides every surface, and automated tests prove zero violations.

## User stories

1. As someone with an allergy, I want dishes that contain my allergen never to be recommended, so that I can trust every pick without re-checking. (P6: no seafood; P1: no raw fish)
2. As a vegetarian, halal or pork-avoiding eater, I want my diet respected in picks and in recipes, so that the app is usable at all. (P2: vegetarian; "I might not have the best vegetarian dishes in all the restaurants.")
3. As someone cooking for another person with needs, I want rules to cover hidden ingredients (fish sauce, lard, peanut oil), so that I am warned about what a dish name does not say. (P5)
4. As someone with a heat or numbing limit, I want dishes above it left out, so that I am not surprised at the table.
5. As someone who simply hates one ingredient (cilantro), I want to skip it without calling it an allergy, so that I see fewer dishes built on it.

## Acceptance criteria

**Status model**

- AC-07-01: Given the app catalog, then every servable dish has exactly one status for each of the 13 rules, from `compatible`, `omit_on_request`, `variant_only`, `unknown`, `not_compatible`; a missing status fails the pipeline's load gate (11). **[safety]**
- AC-07-02: Given a user rule and a dish status `not_compatible` or `variant_only`, then the dish is ineligible for that user on every surface. **[safety]**
- AC-07-03: Given a user rule and status `unknown`, then the dish is ineligible for that user on every surface (no opt-in in v1; Q16). **[safety]**
- AC-07-04: Given a user rule among Vegetarian, Vegan or No pork and status `omit_on_request`, then the dish is eligible and its card shows the note "Ask for it without {the meat / the pork / animal products}." Given any of the 9 allergens or Halal with `omit_on_request`, then the dish is ineligible. (Q9) **[safety]**
- AC-07-05: Given status `compatible`, then the dish is eligible for that rule; given several rules, the dish must pass every one. **[safety]**
- AC-07-06: Given Vegan, then eligibility uses the dish's vegan status (which already requires no meat, fish, shellfish, dairy or egg); it does not require the user to also tick Eggs or Dairy. **[safety]**
- AC-07-07: Given Halal, then eligibility uses the halal status, and a dish whose pork status is not `compatible` can never have halal `compatible` (dbt test, 11). **[safety]**

**New rules: shellfish, egg, soy**

- AC-07-08: Given the catalog before the pipeline labels shellfish, egg and soy, then every dish is `unknown` for them, except dishes whose ingredient list names a non-optional matching ingredient, which are `not_compatible` (Q10), and except statuses implied by definitions (vegan or vegetarian `compatible`, legacy fish `compatible`; Q26, 11). Ingredient evidence never sets `compatible`. **[safety]**
- AC-07-09: Given the fish rule, then until fish and shellfish are relabelled separately, the legacy fish status (which covered fish **and** shellfish) is used, so a fish-allergic user also does not see shellfish dishes (Q11). Ingredient evidence may also set `fish_free` from `unknown` to `not_compatible`, never toward `compatible` (11 AC-11-87, rewritten 2026-12-29, coordinator decision, #391). **[safety]**

**Personal limits**

- AC-07-10: Given a heat level (Not spicy, Mild, Medium, Hot, Extra hot), then dishes whose chili heat exceeds that level's ceiling (0.12, 0.35, 0.60, 0.82, 1.00 on the 0–1 scale, plus 0.03 tolerance) are ineligible on Today and Swipe (Q12).
- AC-07-11: Given numbing "No numbing", then dishes with a non-optional numbing ingredient (Sichuan pepper, timur, sansho and similar) are ineligible, and dishes where it is optional show "Skip the {ingredient}."; given "A little", only strongly numbing dishes (level 2) are ineligible; given "Bring the tingle", no numbing limit applies (Q13).
- AC-07-12: Given a skip term (e.g. "cilantro"), then dishes with a non-optional ingredient matching the term or a listed synonym (e.g. cilantro = coriander leaf) are ineligible, and dishes where it is optional show "Skip the {ingredient}." (Q14)
- AC-07-13 (rewritten 2026-12-25, owner decision): Given a dish the user marked Not for me (Wouldn't order with Don't show again, 12 AC-12-05; old rows read that way count too, for example an old Swipe "Nope", 11 AC-11-48, cite added 2026-12-25, owner decision), then it is ineligible until the user undoes it, and its twins (sim ≥ `TWIN_SIM`) are left out too until then. The twin rule lives in the engine's candidate filter (12, AC-12-12), not in dietary status data; the dish itself is left out by the shared eligibility function (AC-07-17).
- AC-07-25 (added 2026-12-24, owner decision, spec-gap sweep): Given the user's heat setting (AC-07-10), then it is a hard user rule: the learned heat ceiling (12, AC-12-05, AC-12-22) applies inside it and can only hide more dishes, and a Crave or Would order answer on a hotter dish never raises the setting or shows a dish above it. **[safety]**
- AC-07-26 (added 2026-12-24, owner decision, spec-gap sweep): Given the user picks an ingredient through the "Has something I don't eat" chip (03, 02, 04), then it is added to the user's skip terms (`user_skip_terms`, the same list as the profile's `avoid_ingredients`, 12; which term is stored: 12, AC-12-32, citation added 2026-12-26) and is applied as in AC-07-12; it shows in Food rules and My rules (05). Undoing or moving the answer that added it keeps the term; only the user removes it, in My rules (12, AC-12-08; sentence added 2026-12-25, owner decision). Given the term makes dishes already on screen ineligible, then AC-07-18 applies (they are dropped and replaced). **[safety]**

**Display and copy**

- AC-07-14: Given a card or detail for a user with rules, then diet tags show for the user's rules with symbol + word, never colour alone: "✓ No dairy", "⚠ Ask without the meat"; and for dishes with recorded hidden-ingredient risks, a note "Check with the cook: {risk}." **[safety]**
- AC-07-15: Given any screen, then the app never claims a dish is "safe", "allergen-free" or "guaranteed"; Recipe and dish detail show "Check labels and ask the cook — we can't rule out cross-contact." **[safety]**
- AC-07-16: Given the user's rules leave no eligible dish for a surface, then that surface shows its empty state ("Nothing fits all your rules right now" + "Review my rules"), never a dish that breaks a rule to fill the space. **[safety]**

**Enforcement points**

- AC-07-17: Given any surface that shows a dish to a user (Today picks, swaps, Swipe batches, "Eat this" on Want to eat rows (05), Taste of home fallback, group picks in 10), then eligibility comes from one shared server-side function; no surface filters on its own. **[safety]**
- AC-07-18: Given a rule is added, then within the same request any already-computed picks or batch cards that break it are dropped and replaced (02, 03, 05). **[safety]**
- AC-07-19: Given an AI-generated recipe (08), then before it is shown its ingredient list is checked against the user's 13 rules and skips with the same ingredient lexicon; a violating recipe is regenerated once with the rule restated, and if it still violates, the "Couldn't write this recipe" state shows. A violating recipe is never displayed. **[safety]**
- AC-07-20: Given an AI-looked-up favourite (custom dish), then it is never recommended to anyone (its statuses are all `unknown`). **[safety]**
- AC-07-21: Given a user-requested recipe change ("make it with prawns") that would break a rule, then the change is refused with "That would break your rules (Shellfish)." and the recipe is unchanged. **[safety]**

**Tests (CI)**

- AC-07-22: Given the full catalog and every combination of the 13 rules (8,192 sets), then for each set the eligibility function returns no dish with a status other than `compatible` (or `omit_on_request` for Vegetarian/Vegan/No pork only); the test runs in CI on every change to the engine or catalog. **[safety]**
- AC-07-23: Given a fixed set of synthetic users (each rule alone, all rules, typical pairs) and seeded runs of Today, swaps and Swipe, then zero shown dishes violate any rule, heat ceiling, numbing or skip. **[safety]**
- AC-07-24: Given the recipe checker, then a fixture set of recipes with known violations (fish sauce for Fish, ghee for Dairy, soy sauce for Soy and Gluten, lard for No pork and Halal, peanut oil for Peanuts) is flagged 100 %. **[safety]**

## Out of scope (v1)

- "No raw fish", low-FODMAP, kosher, Jain, other diets (next round candidates).
- Severity levels (trace vs ingredient), cross-contact guarantees, restaurant-specific allergen data.
- An opt-in to see dishes with unknown composition (Q16).
- Verified omittability (research E6): needs reviewed records; until then `omit_on_request` is LLM-drafted.

## Data dependencies

- Catalog statuses: `veg_status`, `vegan_status`, `halal_status`, `pork_status`, `dairy_status`, `egg_status`, `fish_status`, `shellfish_status`, `treenut_status`, `peanut_status`, `gluten_status`, `soy_status`, `sesame_status`; `hidden_ingredient_risks` text; flavour grammar ingredients with `optional` flags; derived `numbing_level` (0/1/2) (11).
- Ingredient lexicon (11): rule → ingredient terms, including hidden forms (fish sauce, shrimp paste, lard, ghee, whey, casein, tahini, miso, tamari, seitan, peanut oil…); skip-term synonyms.
- User: `user_rules`, `user_heat` (level, numbing), `user_skip_terms`, Not for me signals.
- Coverage report per rule (share `unknown`) from the pipeline, shown to the owner, and used by the onboarding footnote in 01.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `eligibility_summary` (server, per Today/Swipe build) | `n_candidates`, `excluded_by` counts per rule / heat / numbing / skip / unknown | coverage review |
| `rules_empty_state` | `surface`, `n_rules` | — |
| `recipe_rule_check` | `dish_id`, `result` (`pass` / `regenerated_pass` / `blocked`), `rules_hit` | safety review |
| `recipe_change_refused` | `dish_id`, `rules_hit` | — |

No event stores which allergens a user has beyond the user's own `user_rules` row; analysis exports use rule counts only.

## Open questions

1. **`omit_on_request`** (Q9): prototype shows these with "Ask for it without…" for every rule; research E6 says LLM inference alone never verifies omittability. *Default: show for Vegetarian, Vegan, No pork; hide for allergens and Halal.*
2. **Shellfish / egg / soy** (Q10). *Default: ingredient evidence may set `not_compatible`; never `compatible`.* Consequence: until labelling, a user with any of these rules sees very few dishes; labelling them is the first pipeline task (11).
3. **Legacy fish status** (Q11). *Default: keep using it for Fish until relabelled.*
4. ~~Heat ceiling (Q12)~~: decided 2026-12-24 (owner, spec-gap sweep): the heat setting is a hard user rule; the learned ceiling applies inside it (AC-07-25).
5. **Numbing** (Q13). *Default: derive a 0/1/2 level from ingredients in the pipeline.*
6. **Skip terms** (Q14). *Default: keep as flexible no-gos with a small synonym list.*
7. **Opt-in for unknown dishes** (Q16). *Default: none in v1.*
8. **Implied statuses** (Q26): may the pipeline set shellfish/egg/dairy `compatible` when the dish is vegan- or vegetarian-`compatible`, or legacy fish-`compatible`? *Default: yes, recorded as `implied`; it follows from the rule definitions and removes most `unknown` shellfish values without new labelling. An error in the source label then also affects these rules.*
