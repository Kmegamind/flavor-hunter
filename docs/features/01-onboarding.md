# 01 · Onboarding

| | |
|---|---|
| Status | Build in v1 |
| Source | design.md §13, §7.3, §9.2; prototype screens [cover](../design/reference/light/cover.png), [home empty](../design/reference/light/onboarding-1-home-empty.png), [home selected](../design/reference/light/onboarding-1-home-selected.png), [favs search](../design/reference/light/onboarding-2-favs-search.png), [favs lookup](../design/reference/light/onboarding-2-favs-lookup.png), [favs done](../design/reference/light/onboarding-2-favs-done.png), [no-gos](../design/reference/light/onboarding-3-nogos.png), [heat](../design/reference/light/onboarding-4-heat.png), [building](../design/reference/light/onboarding-building-taste.png), [reveal](../design/reference/light/onboarding-reveal.png); audit rows O1–O10, D4, D5, D6, D10 |
| Depends on | 09 (account must exist), 07 (rule definitions), 08 (dish lookup), 11 (catalog, region priors, place names), 05 (taste-profile tags) |

## Summary

Four short steps and one card stack turn a new account into a first taste profile: where home is (country level),
three dishes the user loves, what they cannot eat, how they handle heat, then a 10-card stack answered on the shared
scale (03, 12). Home sets familiarity and the reference baseline; favourites become the first Crave anchors; rules
and heat set the hard filters, so the first Today picks are safe and personal. It ends on a short reveal of the
user's starting dishes and lands on Today. (Revised 2026-12-23, decisions.md.)

## User stories

1. As someone living away from home, I want to say where home is (more than one place if needed), so that my picks always include a taste of home. (P1, P3, P4, P5, P7)
2. As someone who can describe dishes I love but not why, I want to name three favourite dishes, even ones the app does not list, so that it learns my taste from food rather than a survey. (P1; indirect H6 evidence P2, P6, P7)
3. As someone with firm food rules, I want to set them once at the start, so that I never have to double-check whether a pick is safe. (P1, P2, P5, P6, P7)
4. As someone with a clear heat limit, I want to say how much spice and numbing I handle, so that I am not shown food I cannot eat comfortably.
5. As a busy person, I want setup to be short and skippable where it can be, so that I get to picks quickly. (P3: would try an app "maybe later")
6. As a new user, I want a short, clear summary of what the app now thinks of my taste, so that I trust the first picks.

## Acceptance criteria

**Flow and progress**

- AC-01-01 (revised 2026-12-23): Given a signed-in user with no completed onboarding, when they open the app, then they see step 1 of 5 ("Where's home?") with a visible progress indicator and no tab bar.
- AC-01-02 (rewritten 2026-12-27, coordinator default): Given step 2, 3 or 4, when the user taps Back, then the previous step shows with their earlier answers kept. Step 5 has no Back (AC-01-26).
- AC-01-03 (step-5 exception added 2026-12-27, coordinator default): Given the user leaves the app mid-onboarding, when they return (same or another device), then onboarding resumes at the same step with answers kept (answers are saved per step on the server); a user who left during step 5 resumes at step 4 (AC-01-26).
- AC-01-04: Given a user who completed onboarding, when they open the app, then onboarding never shows again (until Start over, see 09).

**Step 1 · Where's home?**

- AC-01-05: Given step 1 (home is chosen at country or territory level in v1; no region or province), when the user types in the search field, then the place list filters by name and common alternative names (e.g. "Korea" finds South Korea), and each row shows flag + name.
- AC-01-06: Given the place list, when places are shown, then each name is the display name from the places table (06, AC-06-12).
- AC-01-07: Given the user selects two or more places, then all are kept as homes, listed in a "Selected" section, each removable.
- AC-01-08: Given step 1, an optional first-name field is shown; when it is left empty, then the app never shows a name (greeting and reveal use neutral wording).
- AC-01-09: Given no place is selected, when the user taps "Skip for now", then they go to step 2 and a one-line note says "No home set, so we won't promise a taste of home." (sentence about adding a home in My Taste removed 2026-12-25, owner decision); Continue is disabled until a place is selected.

**Step 2 · Your top 3 dishes**

- AC-01-10: Given the user types 2 or more characters, then up to 5 catalog suggestions show (name, flag + place), matched on the English name, native names in any script (with simplified/traditional Chinese and romanised variants) and aliases (#175, #176), plus a "Find this dish" row with the typed text when there is no exact match.
- AC-01-11: Given the user taps a suggestion, then the dish is added as a row (image tile, name, place, up to 3 plain flavour words) with a remove control and swipe-to-delete.
- AC-01-12: Given the user taps "Find this dish", then a pending row shows "Looking it up…" and the AI lookup in 08 runs; the user can keep adding other dishes meanwhile.
- AC-01-13: Given the lookup returns several candidates, then the row shows "Which one?" with one button per candidate; tapping one resolves the row.
- AC-01-14: Given the lookup fails or finds nothing, then the row shows "We couldn't find this dish" with Try again and Remove; it never blocks the step.
- AC-01-15: Given fewer than 3 resolved dishes, then Continue is disabled; given 3, it is enabled; a 4th cannot be added (the search field hides).
- AC-01-16: Given a favourite that breaks the user's own rules (e.g. adobo, then "No pork" in step 3), then it is kept as a taste signal, and it is never recommended back to that user (07).

**Step 3 · Anything you can't eat?**

- AC-01-17: Given step 3, then the 13 rules show as multi-select rows in two groups: Allergies (Peanuts, Tree nuts, Shellfish, Fish, Dairy, Eggs, Gluten, Soy, Sesame) and Diet (Vegetarian, Vegan, Halal, No pork), plus a "Skip" field that turns typed ingredients into removable tokens. Selecting none is valid. **[safety]**
- AC-01-18: Given the user selects rules, then exactly those rules are stored; no rule silently adds another (Vegan is enforced through the dish's own vegan status, which already excludes dairy and egg; see 07). **[safety]**
- AC-01-19: Given the user selects a rule whose catalog coverage is still incomplete (Shellfish, Eggs or Soy while most dishes are `unknown`), then a footnote under the rule says "We're still checking dishes for this, so you'll see fewer picks for now." **[safety]**

**Step 4 · How do you handle heat?**

- AC-01-20: Given step 4, then heat is a single choice of Not spicy, Mild, Medium (preselected), Hot, Extra hot, and numbing a single choice of No numbing, A little, Bring the tingle (preselected: A little). The primary button reads "Build my taste".

**Step 5 · Card stack (added 2026-12-23)**

- AC-01-24: Given the user taps "Build my taste" after step 4 (exceptions: AC-01-26), then the profile is created (homes, favourites as Crave anchors, heat, rules stored) and a stack of `ONBOARDING_CARDS` (10) cards shows with the Swipe card, gestures and buttons of 03 (no edge labels: AC-03-35 retired 2026-12-28, owner decision); cards come from the onboarding stack in 12 (AC-12-11): at most `HOME_CARD_MAX` (6) home-country cards and at least `NONHOME_COVERAGE_MIN` (2) coverage cards from outside the home cuisine when the pool allows. No impression answers do not count toward the 10; the stack draws a replacement, at most `ONBOARDING_REPLACEMENTS_MAX` (3) replacements (12; at most 13 cards shown; sentence added 2026-12-24, owner decision, spec-gap sweep; how the server keeps and repairs this count: AC-01-27). Home cards are counted over all the user's home countries together, and "home cuisine" means any of them. The stack shows the onboarding progress bar labelled as the last step ("Step 5 of 5"); it is not frozen at 100 %: it reads 0 of 10 at the first card, gains one step for each answer that counts toward the 10, and is full when the 10th counted card is answered, before the recap and the reveal (DESIGN 6.2; progress sentence added 2026-12-24, owner decision).
- AC-01-25: Given the 10th answered card, then the batch recap (03, AC-03-33) shows; "Done" applies the answers and opens the reveal.
- AC-01-26 (added 2026-12-27, coordinator default; spec gaps found building #250, #330): Given step 5, then the screen is the Swipe screen of 03 with the inline title "Swipe" and the Undo button (AC-03-13), the one onboarding progress bar of AC-01-24, no Back and no tab bar (DESIGN 6.2). Given building the onboarding stack (AC-12-11) finds no eligible card, then the reveal (AC-01-21) shows at once. Given the stack fails to load (network or server error), then the error view shows with the shared error copy (title "Something went wrong", message "We couldn't load this. Check your connection and try again.") and a "Try again" button, and step 5 is never skipped silently; when Try again loads cards, the stack shows; when it finds no eligible card, the reveal shows. Given the user leaves during step 5, when they return, then onboarding resumes at step 4 with its answers kept; when they tap "Build my taste" again, the same open batch resumes at the same card, with the answers already given kept and no new stack built. Given the onboarding batch is already applied (the user left on the reveal and came back), when they tap "Build my taste", then the reveal (AC-01-21) shows at once and step 5 is skipped; a later batch is never shown as "Step 5 of 5" (coordinator default 2026-12-27).
- AC-01-27 (added 2026-12-28, coordinator default pending, #356): Given step 5, then the open onboarding batch holds exactly `ONBOARDING_CARDS` (10) cards plus one replacement card per No impression still answered in it, at most `ONBOARDING_REPLACEMENTS_MAX` (3) (AC-01-24), never fewer than the cards already answered and never more than 13; the server keeps this count from the batch's answers on every write and every read, never from the card list's length. Given two No impressions stored at nearly the same time (two fast taps, two tabs), then each draws its own replacement and neither is lost: a write of the card list succeeds only when the list is still the one it read, and otherwise reads again and retries, so no card shows twice. Given drawing a replacement fails after the No impression is stored, or trimming the extra card fails after the Undo of a No impression (AC-03-13) is stored, then that answer or Undo still counts as done (no answer is lost, AC-03-23), and the next read of the batch draws the missing card or trims the extra one, so step 5 never ends after fewer than 10 counted answers while an eligible card is left, and never shows an 11th counted card. Given a rule added mid-step-5 (on this device or another, 05 AC-05-15) that removes unanswered cards (03, AC-03-24), then the next read of the batch tops it up to the count above with new cards from the onboarding stack (12, AC-12-11, the same `HOME_CARD_MAX` and coverage rules) that the shared eligibility function returns (07, AC-07-17); these top-up cards are not replacements and do not count toward the 3; when the eligible pool has no card left, the batch ends with fewer than 10 counted answers and the recap shows (AC-01-25). No card that the shared eligibility function does not return is ever drawn, kept or shown. **[safety]**
- AC-01-28 (added 2026-12-28, coordinator default pending, #356): Given a replacement or top-up card was added on the server (AC-01-27) but its text fails to load in step 5, then the cards already shown stay usable and the error view does not show while any loaded card is left to answer; the stack tries to load the card again in the background after the next answer and when the user reaches it; only when the user reaches that card and the load fails again does the error view of AC-01-26 show, and its "Try again" resumes at the same card with the answers given kept.

**Finish**

- AC-01-21 (revised 2026-12-23; rewritten 2026-12-24, owner decision): Given the recap's "Done", then within 2 s the answers are applied and the reveal shows the title "Your starting dishes" (the same with or without a first name), the user's starting dishes (the three favourites and any Crave answers), any taste-profile tag that already meets the evidence rule in 12 (AC-12-19), and a "Show my picks" button (DESIGN 6.2). No "You're a…" line or label of the person appears (05).
- AC-01-22: Given profile creation fails (network or server error), then the reveal does not show; a message "We couldn't save your answers. Try again." with Try again appears, and no answers are lost.
- AC-01-23: Given the user taps "Show my picks", then Today opens with Hungry selected and picks loading (02), and `onboarding_completed` is recorded.

## Out of scope (v1)

- Location permission and "Choose a city" (restaurant layer, deferred).
- A grid of 12 iconic dishes as the favourites step (design.md §13); replaced by search + lookup (Q15).
- More than 3 favourites; rating the favourites; asking why each is loved (research E5 clarification questions).
- "No raw fish" rule (next round candidate, decisions.md).
- Any decorative "Building your taste" animation; whether a short progress step exists is decided in DESIGN (audit §10).

## Data dependencies

- Reads: catalog dishes (name, aliases, country code, region, 3 top flavour words) via a search endpoint; `places` list with display names (11); region priors per place (11).
- Writes: `profiles` (display name, onboarding step, completed_at), `user_homes` (place code, order; one call to `public.save_homes`, 05 AC-05-39, added 2026-12-27), `user_favourites` (dish_id or custom_dish_id, position), `user_rules` (13 booleans), `user_skip_terms`, `user_heat` (level 0–4, numbing 0–2), first `taste_profile` snapshot.
- Model: initial profile = home country (familiarity and reference baseline) + favourites as Crave anchors + the 10 stack answers (12); heat and rules are filters (07).
- AI: dish lookup (08) for favourites not in the catalog; result stored as a user-only provisional dish, never recommended.

## Analytics events

| event_name | props | Feeds |
|---|---|---|
| `onboarding_started` | — | M9 |
| `onboarding_step_completed` | `step` (1–5), `duration_ms`, `skipped` (bool), for step 5 `n_no_impression` | M9 |
| `favourite_added` | `source` (`catalog` / `lookup`), `lookup_outcome` (`found` / `choice` / `not_found` / `error`) | M9, 08 quality |
| `onboarding_completed` | `duration_ms`, `n_homes`, `n_rules`, `n_skip_terms`, `heat`, `numbing`, `has_name` | M9 |
| `onboarding_failed` | `step`, `error_code` | M9 |

## Open questions

1. **Favourites step** (Q15): grid of 12 (design.md) or search + AI lookup with exactly 3 (prototype)? *Default: prototype.*
2. **Heat levels** (Q3): 5 + numbing (prototype) or 4 (design.md)? *Default: 5 + numbing.*
3. **Skip field** (Q14): keep free-text ingredient skips? *Default: keep, as flexible no-gos (07).*
4. **Sign-in before onboarding** (Q20)? *Default: yes; the cover's button leads to sign-in, then step 1.*
5. Should numbing default to "A little" or to "Bring the tingle" (the prototype default)? *Default: "A little", the safer starting point; the user can change it.*
6. ~~Adding a home later~~: closed 2026-12-25 (owner): the "You can add one in My Taste." sentence is removed from AC-01-09; editing homes after onboarding is a separate P2 issue, not v1 scope here (specified 2026-12-26 in 05, AC-05-31–AC-05-38, #288).
