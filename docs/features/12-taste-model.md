# 12 · Taste model (internal)

| | |
|---|---|
| Status | Build in v1 (rules spec frozen 2026-12-23; constants tunable) |
| Source | Owner taste-model review 2026-12-23 (rules spec v0.1 plus its amendment; consolidated spec §9–13); decisions.md 2026-12-23 |
| Depends on | 11 (catalog fields, version rows, popularity, engine config), 07 (dietary floor) |
| Feeds | 01 (onboarding stack), 02 (Today slots, reasons), 03 (card stack, answers), 04 (feedback answers), 05 (taste profile tags, My dishes lists) |

## Summary

The taste model turns a user's answers about dishes into a ranking. It has three layers and a separate familiarity
channel, under a hard dietary floor:

- **Layer 1, 17 taste dimensions** (sweet, salty, sour, heat, …): gives **range and ceilings only**. Values of liked
  dishes are never averaged into a "sweet spot".
- **Layer 2, flavour sources** (aroma families, umami source, pungent, funk type, main ingredient) and **layer 3,
  signature slots** (pattern, carrier, main, main × plain, pattern × carrier, texture incl. crispy element, format,
  aroma = top 2 layer-2 sources): these do the ranking, through nearest loved dishes and learned slot weights.
- **Familiarity** (P(eaten), "has this user probably eaten it?") is its own channel. It chooses swipe cards and fills
  Today's familiar slot; it never lowers new dishes elsewhere.
- **Dietary rules** (07) are a filter before any scoring. They are never traded against taste.

Slot weights are learned **per user** from a shared neutral start. One user's answers change only that user's profile,
never the shared rules. Every number is a named constant (table below) so it can be tuned without changing the structure.

## User stories

1. As a user, I want the app to learn from dishes I crave, would order or wouldn't order, so that picks get closer without a survey.
2. As a user, I want "no impression" to teach nothing about my taste, so that dishes I don't remember don't count against me.
3. As a user who turned a dish down because it was too spicy, I want the app to stop showing dishes hotter than that, unless I loved one that is hotter.
4. As the data scientist, I want every constant named, versioned and traceable to where it came from, so that it can be recalibrated with rating-study data.

## Answer scale (shared by 01, 02, 03, 04, 05)

| Answer | Meaning | Model effect |
|---|---|---|
| ★ Crave | I love this | Loved anchor, weight `W_CRAVE`; slot value `V_CRAVE` |
| ♥ Would order | I'd happily order it | Anchor, weight `W_LIKE`; slot value `V_LIKE` |
| × Wouldn't order | Not for me right now | Slot value `V_NO`; dish and its twins down-ranked, nothing excluded |
| No impression | I may have eaten it but can't recall | No taste change; familiarity only |

Reason chips (on Wouldn't order only): Too spicy, Too sweet (and any other dim chip), Has something I don't eat,
Not the version I know, Don't show again. Only **Don't show again** excludes. Onboarding favourites count as Crave.

## Acceptance criteria

**Profile state**

- AC-12-01 (rewritten 2026-12-24, owner decision): Given a user, then exactly one profile state exists with: `home_countries` (a list; the user may pick several homes, 01; built from `user_homes.place_code` in `position` order each time the profile is read: `user_homes` is the only stored copy and no `profiles.home_countries` column exists); `region_baseline` (each home country's 17-dim offsets vs all countries, used only as a reference for display and analytics, never averaged into scores); `anchors` (version_id, weight); `answers` (version_id → answer value); `ceilings` (per dim: value or none, plus the dish that set it); `avoid_ingredients`; `downranked`; `excluded`; `p_eaten_adj` (per country and family); `version_choice` (concept → chosen version).
- AC-12-02: Given any user event (answer, chip, Eat this, cooked, saved, list move), then it references a `version_id`, not only a concept.
- AC-12-03: Given the profile, then no field stores an averaged layer-1 value or a sweet spot, and no screen shows a layer-1 number (05).

**Event handling**

- AC-12-04: Given a favourite or a Crave answer, then the dish is added as an anchor with weight `W_CRAVE` and `answers[d] = V_CRAVE`; given Would order, then weight `W_LIKE` and `V_LIKE`; given Wouldn't order, then `answers[d] = V_NO` and the dish joins `downranked`.
- AC-12-05 (rewritten 2026-12-24, owner decision): Given chips on a Wouldn't order answer, then: Don't show again adds the dish to `excluded` (it and every twin with sim ≥ `TWIN_SIM` are filtered out); a dimension chip (Too spicy → heat, Too sweet → sweet, and so on) on a dish d, unless an anchor has `a[k] ≥ d[k]`, sets `ceilings[k] = d[k] − CEIL_MARGIN` when dim k has no ceiling, and `ceilings[k] = min(ceilings[k], d[k] − CEIL_MARGIN)` when it has one (d is recorded as the dish that set it only when the value goes down), so a chip only ever lowers a ceiling and never raises one (example: heat ceiling 0.55, Too spicy on a dish at 0.80 leaves 0.55; Too spicy on a dish at 0.50 lowers it to 0.45); only AC-12-22 raises a ceiling; Has something I don't eat adds the chosen ingredient to `avoid_ingredients` (soft filter); Not the version I know undoes the answer, records the other version in `version_choice` and re-asks with that version.
- AC-12-06: Given No impression, then no taste field changes; `p_eaten_adj` for (country, family) is multiplied by `NOIMP_FAMILY_MULT` and other families of that country by `NOIMP_COUNTRY_MULT`; the dish cools down (03, AC-03-32).
- AC-12-07 (rewritten 2026-12-24, owner decision): Given an eaten signal (a Crave, Would order or Wouldn't order answer, or Eat this, cooked or saved from Today) on a dish of country c and family f, then `p_eaten_adj` for (c, f) is multiplied by `EATEN_FAMILY_MULT` and `p_eaten_adj` for every other family of c by `EATEN_COUNTRY_MULT`; the two multipliers are never applied together to one cell; other countries do not change; P(eaten) after the adjustment is capped at `P_CAP`.
- AC-12-08 (rewritten 2026-12-24, owner decision): Given the user's live answers (with their chips), then the profile is the result of replaying them in the order they were given under AC-12-04 to AC-12-07 and AC-12-22. Given an answer that is undone, or a dish moved between lists in My dishes (05) or between recap piles (03), then the old answer is removed (a move replaces it with the new answer, under the same rules) and the profile is rebuilt by replaying the remaining live answers in order, so nothing the old answer caused survives: its anchor, its `answers` entry, a ceiling its chip set or lowered (AC-12-05), a ceiling lift it caused (AC-12-22), its `downranked`, `excluded` or `avoid_ingredients` entry. The result equals the profile of a user who never gave the old answer (example: heat ceiling 0.55, a Crave on a dish at 0.80 lifts it to 0.80; undoing that Crave brings it back to 0.55).
- AC-12-22 (added 2026-12-24, owner decision): Given a ceiling on dim k (`ceilings[k]` is set) and a Crave (or favourite) or Would order answer on a dish d with `d[k] > ceilings[k]`, then the ceiling is raised to `d[k]` (it is not removed) and d is recorded as the dish that set it; given a No impression answer, then no ceiling changes. This applies to every dim with a ceiling, salty included (its block point then moves to `d.salty + SALTY_CEIL_MARGIN`, AC-12-14), and to answers given through a list or pile move (AC-12-08). Given the answer that caused a lift is undone or moved to a pile that does not lift (Wouldn't order, No impression), then the profile is rebuilt by replay (AC-12-08) and the lift is gone.

**Familiarity**

- AC-12-09: Given a dish, then P(eaten) = `P_HOME_WEIGHT` × home tier score for dishes of any of the user's home countries (with several homes, the highest home-tier score across them), and `P_GLOBAL_WEIGHT` × global popularity (`pop_global`, 11) for all other dishes, then times the personal adjustment. Home stays at country level in v1. Dishes with no popularity data count as obscure.

**Swipe card stack**

- AC-12-10: Given a batch is built (03), then the steps apply in this order: (0) filters: dietary floor, meal-eligible only, not answered, not in cooldown, one per concept, the version common where the user lives; (1) familiarity gate P(eaten) ≥ `P_GATE_ONBOARDING` in onboarding and ≥ `P_GATE_BATCH` later (the surprise card is exempt); (2) coverage: greedily the dish covering the most uncovered layer-3 patterns, carriers, main groups and layer-2 sources (a value is covered after 2 answered dishes), weighted by how common the value is among reachable dishes; (3) twins of a Crave or favourite that differ in one slot; (4) a ceiling-ladder card on the strongest dim not yet checked; (5) one easy yes from the top home staples; (6) order: open with the easy yes, never two of the same family or country in a row; (7) after `NOIMP_STREAK` No impression answers in a row, next cards come from home staples with P(eaten) ≥ `STAPLE_P`.
- AC-12-11: Given the onboarding stack (`ONBOARDING_CARDS` = 10: 1 easy yes, 6 coverage, 2 twins, 1 ceiling), then at most `HOME_CARD_MAX` cards are from the home country and at least `NONHOME_COVERAGE_MIN` coverage cards come from outside the home cuisine when the pool allows. Later batches (`SWIPE_BATCH_SIZE` = 5): 2 coverage, 1 twin of the latest Crave or Wouldn't order, 1 ceiling or crave check, 1 surprise (lower P allowed).

**Scoring**

- AC-12-12 (rewritten 2026-12-24, owner decision): Given a candidate x, then it is dropped when: a dietary rule is broken (07); it contains an avoid ingredient that is not optional; `x[k] > ceilings[k]` for any dim except salty, or `x.salty > ceilings.salty + SALTY_CEIL_MARGIN` (AC-12-14); x or a twin is in `excluded`; x is already answered.
- AC-12-13 (rewritten 2026-12-24, owner decision): Given a remaining candidate, then `score(x) = SCORE_KNN_SHARE × nearest_loved + (1 − SCORE_KNN_SHARE) × combination − penalty`, where: `closeness(x, a) = max(0, 1 − mean_abs_diff(x.dims, a.dims) / DIST_SCALE)` over the dims whose layer-1 role allows closeness (AC-11-23; today 14: all 17 except salty, bitter and serving_temp), with hardness and elasticity binned by `DIM_BIN_EDGES` and compared by bin centre; `overlap(x, a)` = share of `SLOT_WEIGHTS` on slots where x and a match; `sim = SIM_L1_SHARE × closeness + (1 − SIM_L1_SHARE) × overlap`; `nearest_loved = max over anchors of w × sim`; `C[s, v]` = sum of answer values of answered dishes with slot s = v, divided by (count + `SHRINK_K`); `combination` = `SLOT_WEIGHTS`-weighted mean of `C[s, x.slot[s]]`; `penalty` = max over downranked dishes with sim ≥ `TWIN_SIM` of `NO_PENALTY × sim`, else 0.
- AC-12-14 (rewritten 2026-12-24, owner decision): Given salty, then it is stored with confidence `l` and used only as a ceiling with a wide margin: the learned salty ceiling `ceilings.salty` is set by a salty chip like any dim chip (AC-12-05: `d.salty − CEIL_MARGIN`) and lifted like any ceiling (AC-12-22), and a dish x is blocked only when `x.salty > ceilings.salty + SALTY_CEIL_MARGIN` (example: a salty chip on a dish at 0.80 sets the ceiling to 0.75, so dishes up to 0.90 stay and 0.95 is blocked); with no salty ceiling, salty blocks nothing. `SALTY_CEIL_MARGIN` is read from the constants table, with no local copy. Salty is never part of `closeness`, `combination`, a tag or a reason.
- AC-12-15 (rewritten 2026-12-24, owner decision): Given bitterness, then it gets a learned ceiling like other dims; a dish is **bitter-led** when its bitter dim is ≥ `BITTER_LED_MIN` (derived; there is no catalog flag); no bitter-led dish enters Today before the user has answered one. The same definition serves AC-03-03.

**Today slots (02)**

- AC-12-16: Given Today is built, then 6 dishes are chosen: 1 **home** (from any of the user's home countries, most commonly eaten tier, highest score); 1 **familiar**: first the user's own Liked dish (Crave or Would order) not eaten or answered in the last `FAMILIAR_REST_DAYS` days, by highest score; when there is none (new users), a dish from another country with P(eaten) ≥ `P_FAMILIAR_MIN`, ranked by score + P(eaten); 2 **best match** (highest score, not yet answered, P(eaten) ≥ `P_FLOOR`); 2 **explore** (pattern or main aroma not yet among the user's answered dishes, P(eaten) ≥ `P_FLOOR`, ranked by score with P(eaten) only as a tie-break). No two share a family; P(eaten) is used only for the familiar fallback and the floors.
- AC-12-17: Given the 6 dishes, then they are split into 3 Cook at home and 3 Eat out by complexity (make time and difficulty within the hunger level, 02): one ranking, not two recommenders.
- AC-12-18: Given a pick's reason, then it is built from the slot it shares with the nearest loved dish, in dish terms ("sweet-savoury sauce over rice, like your red-braised pork"); it never names the user, a score or a dimension number.

**Tags (05)**

- AC-12-19: Given a tag rule (layer-2/3 slot values, named by the tag naming rules: name the dish, not the person; [main] + [pattern] + [carrier]), then the tag shows only when ≥ `TAG_MIN_EVIDENCE` dishes answered Crave or Would order match it, its positive share is ≥ `TAG_POS_SHARE`, and its C value is positive; at most `TAG_MAX_SHOWN` show; ties go to the tag with the newest ★, then the most specific tag; each shows 2–3 example dishes the user answered (Crave first).
- AC-12-20: Given the user hides a tag ("Not right"), then it is stored as hidden and its slot values' C drop by `V_NO` for future scoring.

**Regression checks**

- AC-12-21: Given any change to a constant, a rule or catalog data, then before merge: the owner's round-2 craves rank in the top 30 of the reachable pool; the median rank among unanswered mains is Crave < Would order < Wouldn't order on the owner's labels; the 7 benchmark dishes keep their slots unless a change is approved. The owner's labels are private and stay outside the public repo; CI runs a synthetic fixture with the same checks, and the coordinator runs the real one locally.

## Constants (one table; `engine_config`, versioned with `engine_version`)

| Name | Value | Meaning | Provenance |
|---|---|---|---|
| W_CRAVE | 1.0 | Anchor weight for Crave and favourites | Rules spec |
| W_LIKE | 0.85 | Anchor weight for Would order (was 0.4) | **Provisional: fitted to one tester; recalibrate with rating-study data** |
| V_CRAVE / V_LIKE / V_NO | +1.0 / +0.3 / −0.3 | Answer values in slot statistics | Rules spec |
| SHRINK_K | 2 | Prior count when averaging answer values per slot value | Rules spec |
| SLOT_WEIGHTS | pattern × carrier 1.0, main × plain 1.0, pattern 0.6, carrier 0.6, main 0.6, aroma 0.6, texture 0.3, format 0.3 | Slot importance | Rules spec |
| DIST_SCALE | 0.30 | Layer-1 distance at which closeness reaches 0 | Rules spec |
| SIM_L1_SHARE | 0.5 | Share of similarity from layer-1 closeness | Rules spec |
| SCORE_KNN_SHARE | 0.8 | Share of score from the nearest loved dish (was 0.6) | **Provisional: fitted to one tester; recalibrate with rating-study data** |
| TWIN_SIM | 0.8 | Similarity at which a dish counts as a twin | Rules spec |
| NO_PENALTY | 0.3 | Down-rank strength for twins of Wouldn't order dishes | Rules spec |
| CEIL_MARGIN | 0.05 | Ceiling sits this far below the triggering dish | Rules spec |
| SALTY_CEIL_MARGIN | 0.15 | Wide margin for the salty ceiling | **Provisional** (owner approval 2026-12-23); must exceed CEIL_MARGIN |
| BITTER_LED_MIN | 0.5 | Bitter value at or above which a dish counts as bitter-led | **Provisional** (owner decision 2026-12-24; rubric anchors kale salad 0.3, bitter melon with beef 0.65) |
| DIM_BIN_EDGES | 0.35, 0.65 | Bin edges for hardness and elasticity: 3 bins [0, 0.35), [0.35, 0.65), [0.65, 1]; a value on an edge belongs to the bin above; closeness compares bin centres | Owner decision 2026-12-18 (decisions.md "Ranking weights"), restated 2026-12-24 |
| P_HOME_WEIGHT | 0.9 | P(eaten) = 0.9 × home tier score (home country) | Owner approval 2026-12-23 |
| P_GLOBAL_WEIGHT | 0.7 | P(eaten) = 0.7 × global popularity (other dishes) | Owner approval 2026-12-23 |
| P_GATE_ONBOARDING / P_GATE_BATCH | 0.6 / 0.4 | Familiarity gate for swipe cards | Owner approval 2026-12-23 |
| P_FAMILIAR_MIN | 0.4 | Floor for the familiar-slot fallback | Rules spec |
| FAMILIAR_REST_DAYS | 14 | A Liked dish returns as the familiar pick after this many days without being eaten or answered | **Provisional** (owner decision 2026-12-23) |
| P_FLOOR | 0.15 | "Heard of it" floor for best-match and explore slots | **Provisional: fitted to one tester; recalibrate with rating-study data** |
| P_CAP | 0.95 | Cap after personal adjustment | Owner approval 2026-12-23 |
| NOIMP_FAMILY_MULT / NOIMP_COUNTRY_MULT | 0.5 / 0.8 | No impression adjustment | Owner approval 2026-12-23 |
| EATEN_FAMILY_MULT / EATEN_COUNTRY_MULT | 1.3 / 1.1 | Eaten-signal adjustment | Owner approval 2026-12-23 |
| NOIMP_STREAK / STAPLE_P | 3 / 0.8 | Stop rule: switch to home staples | Consolidated spec §9.3 |
| NO_IMPRESSION_COOLDOWN_DAYS / NO_IMPRESSION_MAX_REASKS | 60 / 2 | Re-ask policy | Owner decision 2026-12-23 |
| ONBOARDING_CARDS / SWIPE_BATCH_SIZE | 10 / 5 | Stack lengths | Consolidated spec §1.3 |
| HOME_CARD_MAX | 6 | Most home-country cards in onboarding | **Provisional: fitted to one tester; recalibrate with rating-study data** |
| NONHOME_COVERAGE_MIN | 2 | Fewest non-home coverage cards in onboarding | **Provisional: fitted to one tester; recalibrate with rating-study data** |
| GATED_UNLOCK | 3 | Crave or Would order answers before gated dishes appear (replaces the Curious count) | **Provisional** (owner approval 2026-12-23) |
| TAG_MIN_EVIDENCE / TAG_MAX_SHOWN | 3 / 5 | Tag evidence and display limit | Rules spec |
| TAG_POS_SHARE | 0.75 | Least positive share of a tag's evidence | **Provisional: fitted to one tester; recalibrate with rating-study data** |

Provisional values come from one tester (the owner) in the 2026-12-23 dry run. The owner's approval stands; the label
records where the numbers came from.

## Out of scope (v1)

- Population priors for cold start (need many users); a sub-region home (cuisine or province level).
- Extreme badges from layer 1 (postponed).
- Predicting dislikes: dish-specific dislikes are recorded one by one, never predicted.

## Data dependencies

- Catalog (11): 17 dims with confidence, layer-2 flavour sources, layer-3 slot inputs (pattern, carrier, sauce scales, crisp element, main ingredient, main seasoned, eat format), family, country, version rows, `meal_eligible`, `home_tier`, `pop_global`, practicality fields.
- User: homes, rules (07), answers, lists, profile state (AC-12-01).
- Engine: `applyAnswer`, `pEaten`, `buildBatch`, `scoreDish`, `rankToday`, `tagsFor`; deterministic given a seed.

## Analytics events

Uses `swipe_action`, `swipe_recap_changed`, `swipe_reason_chip` (03), `picks_shown` with `slot_kind` `home` / `familiar` / `best_match` / `explore` (02), and `eat_this`. No new events.

## Open questions

1. Home tier score per tier (everyday / well-known / regional / rare) as numbers. *Default: set in Stream 3 from the owner-reviewed China list; other countries use popularity rank within the country.*
2. ~~`SALTY_CEIL_MARGIN` value~~: 0.15, provisional (owner, 2026-12-23).
