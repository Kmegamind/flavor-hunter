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

- **Layer 1, 17 taste dimensions** (sweet, salty, sour, heat, …): gives **ceilings**, and half of the similarity
  between two dishes (`closeness`, `SIM_L1_SHARE`, AC-12-13). Values of liked dishes are never averaged into a
  "sweet spot".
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

**Answered** means a live Crave, Would order or Wouldn't order answer; No impression does not count (AC-12-25).
**Eaten** means a Crave (or favourite), Would order, Wouldn't order, Eat this or cooked; Want to eat and No impression never count (AC-12-07).

## Acceptance criteria

**Profile state**

- AC-12-01 (rewritten 2026-12-24, owner decision): Given a user, then exactly one profile state exists with: `home_countries` (a list; the user may pick several homes, 01; built from `user_homes.place_code` in `position` order each time the profile is read: `user_homes` is the only stored copy and no `profiles.home_countries` column exists); `region_baseline` (each home country's 17-dim offsets vs all countries, used only as a reference for display and analytics, never averaged into scores); `anchors` (version_id, weight); `answers` (version_id → answer value); `ceilings` (per dim: value or none, plus the dish that set it); `avoid_ingredients` (the same list as the user's skip terms, `user_skip_terms` in 07; AC-12-05); `downranked`; `excluded`; `p_eaten_adj` (per country and family); `version_choice` (concept → chosen version; read from `user_version_choices`, 11 AC-11-54; citation added 2026-12-26).
- AC-12-02: Given any user event (answer, chip, Eat this, cooked, saved, list move), then it references a `version_id`, not only a concept.
- AC-12-03: Given the profile, then no field stores an averaged layer-1 value or a sweet spot, and no screen shows a layer-1 number (05).

**Event handling**

- AC-12-04: Given a favourite or a Crave answer, then the dish is added as an anchor with weight `W_CRAVE` and `answers[d] = V_CRAVE`; given Would order, then weight `W_LIKE` and `V_LIKE`; given Wouldn't order, then `answers[d] = V_NO` and the dish joins `downranked`.
- AC-12-05 (rewritten 2026-12-24, owner decision; picker-cancel sentence added 2026-12-24, owner decision; picker citations added 2026-12-26, coordinator default): Given chips on a Wouldn't order answer, then: Don't show again adds the dish to `excluded` (it and every twin with sim ≥ `TWIN_SIM` are filtered out); a dimension chip (Too spicy → heat, Too sweet → sweet, and so on) on a dish d, unless an anchor has `a[k] ≥ d[k]`, sets `ceilings[k] = d[k] − CEIL_MARGIN` when dim k has no ceiling, and `ceilings[k] = min(ceilings[k], d[k] − CEIL_MARGIN)` when it has one (d is recorded as the dish that set it only when the value goes down), so a chip only ever lowers a ceiling and never raises one (example: heat ceiling 0.55, Too spicy on a dish at 0.80 leaves 0.55; Too spicy on a dish at 0.50 lowers it to 0.45); only AC-12-22 raises a ceiling; Has something I don't eat opens an ingredient picker built from that dish's `dish_ingredients` (11; its rows and the stored term: AC-12-32) and adds the chosen ingredient to `avoid_ingredients`, which is the same list as the user's skip terms (`user_skip_terms`, 07, AC-07-12) and shows in Food rules (05, AC-05-29); the chip counts only once an ingredient is confirmed in the picker: when the user cancels the picker, then nothing is recorded for that chip (no chip, no `avoid_ingredients` entry, and on a Today card no answer) and no "Noted" caption or toast shows (02, AC-02-36); Not the version I know opens a picker of the concept's other versions, undoes the answer, stores the picked version in `version_choice` (stored in `user_version_choices`, 11 AC-11-54; it then decides the version Today and Swipe show for that concept, AC-12-24) and re-asks with that version (in "How was it?": 04, AC-04-17; on a Today card and in the Swipe recap there is no re-ask: 02 AC-02-36, 03 AC-03-37, citation added 2026-12-27). (Picker and skip-list parts added 2026-12-24, owner decision, spec-gap sweep.)
- AC-12-06: Given No impression, then no taste field changes; `p_eaten_adj` for (country, family) is multiplied by `NOIMP_FAMILY_MULT` and other families of that country by `NOIMP_COUNTRY_MULT`; the dish cools down (03, AC-03-32).
- AC-12-07 (rewritten 2026-12-24, owner decision; eaten list rewritten 2026-12-24, owner decision, sweep follow-up; one-answer sentence added 2026-12-25, owner decision): Given an eaten signal (a Crave answer or favourite, a Would order answer, a Wouldn't order answer (the user knows the dish), Eat this, or cooked) on a dish of country c and family f (AC-12-23), then `p_eaten_adj` for (c, f) is multiplied by `EATEN_FAMILY_MULT` and `p_eaten_adj` for every other family of c by `EATEN_COUNTRY_MULT`; the two multipliers are never applied together to one cell; other countries do not change; P(eaten) after the adjustment is capped at `P_CAP`. One answer is one eaten signal, however many rows store it (AC-12-08). Given Want to eat (saved, from Today, Swipe or a recap chip) or a No impression answer, then it is not an eaten signal and `p_eaten_adj` gets no eaten multiplier from it. `cooked` stays an eaten signal in the spec; v1 has no screen that records it.
- AC-12-08 (rewritten 2026-12-24, owner decision; skip-term sentence rewritten 2026-12-25, owner decision; one-answer sentence added 2026-12-25, owner decision): Given the user's live answers (with their chips), then the profile is the result of replaying them in the order they were given under AC-12-04 to AC-12-07 and AC-12-22. Given one answer that is stored in several rows, then it is read and replayed once: the rows one user action writes are one answer, keyed by the answer's id (the row that holds the answer: the `feedback` row of a "How was it?" answer (04), the `swipe_actions` row of a Swipe answer (03), the answer signal of a Today card action (02)). For a "How was it?" answer that is the `feedback` row, the `user_signals` rows listed in its `signal_ids` (the answer's own kind and one row per chip) and the `user_dish_lists` row it wrote (source `feedback`, same `version_id`). A row that belongs to an answer already read adds no second answer, no second eaten signal (AC-12-07), no second chip step (AC-12-05) and no second list entry (05); reason chips are attributes of that one answer. The same holds for old rows (11, AC-11-48 rule (b)). Example (test): one Wouldn't order with two chips (Too spicy and Don't show again) from "How was it?", read from its `feedback` row, its three `user_signals` rows and its Not for me list row, replays as exactly one answer, one heat-ceiling step and one `p_eaten_adj` update (`EATEN_FAMILY_MULT` once on its family, `EATEN_COUNTRY_MULT` once on the other families of its country). Given an answer that is undone, or a dish moved between lists in My dishes (05) or between recap piles (03), then the old answer is removed (a move replaces it with the new answer, under the same rules) and the profile is rebuilt by replaying the remaining live answers in order, so nothing the old answer caused survives: its anchor, its `answers` entry, a ceiling its chip set or lowered (AC-12-05), a ceiling lift it caused (AC-12-22), its `downranked` or `excluded` entry. Given an answer whose "Has something I don't eat" chip added a skip term (AC-12-05, 07 AC-07-26), when that answer is undone or moved, then the skip term stays in `user_skip_terms` (= `avoid_ingredients`) and in Food rules (05, AC-05-29), and only the user removes it there (05, AC-05-14); replaying answers never adds or removes a skip term (the term is written once, when the ingredient is confirmed in the picker), and removing the term in My rules does not change the answer or its chip. Apart from that skip term, the result equals the profile of a user who never gave the old answer (example: heat ceiling 0.55, a Crave on a dish at 0.80 lifts it to 0.80; undoing that Crave brings it back to 0.55). Given a re-ask of a dish that has a No impression answer (03, AC-03-32), then a Crave, Would order or Wouldn't order answer replaces the No impression answer, the same as a pile move; a "Not the version I know" answer does not replace it (added 2026-12-24, coordinator default 2026-12-24).
- AC-12-22 (added 2026-12-24, owner decision): Given a ceiling on dim k (`ceilings[k]` is set) and a Crave (or favourite) or Would order answer on a dish d with `d[k] > ceilings[k]`, then the ceiling is raised to `d[k]` (it is not removed) and d is recorded as the dish that set it; given a No impression answer, then no ceiling changes. This applies to every dim with a ceiling, salty included (its block point then moves to `d.salty + SALTY_CEIL_MARGIN`, AC-12-14), and to answers given through a list or pile move (AC-12-08). Given the answer that caused a lift is undone or moved to a pile that does not lift (Wouldn't order, No impression), then the profile is rebuilt by replay (AC-12-08) and the lift is gone.

**Familiarity**

- AC-12-09 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given a dish, then P(eaten) = `P_HOME_WEIGHT` × home score for dishes of any of the user's home countries (with several homes, the highest home score across them), and `P_GLOBAL_WEIGHT` × `pop_global` (11) for all other dishes, then times the personal adjustment (AC-12-06, AC-12-07), capped at `P_CAP`. The home score is:
  - **China homes**: for a user whose home is CN, HK, TW or MO, a dish of China (catalog region China, which includes the Taiwanese rows) that has a `pop_home_CN` value is a home dish and its home score is `pop_home_CN` (0–1, 11), with no Wikipedia data; a dish with no `pop_home_CN` (null, for example a version whose region is outside China) is not a home dish for that user and takes the non-home path, `P_GLOBAL_WEIGHT` × `pop_global`, never 0.05 (sentence added 2026-12-24, owner decision, sweep follow-up);
  - **other homes**: `pop_global`, so P = `P_HOME_WEIGHT` × `pop_global`, until a tier list exists for that country.

  `home_tier` is defined as `china_tier`, the source tier from the popularity step (everyday / well_known / regional / rare); it is not a score and only chooses the Today home slot pool (AC-12-27). Home stays at country level in v1. Dishes with no popularity data (`pop_source` = `none`, `pop_global` 0.05) count as obscure (constants table, `P_FLOOR`).

**Swipe card stack**

- AC-12-10 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given a batch is built (03), then the steps apply in this order:
  - (0) filters: the same candidate filters as Today (AC-12-12: dietary floor, avoid ingredients, ceilings, `excluded` and twins), meal-eligible only, not in Want to eat and not stamped with Eat this (03, AC-03-02; these never come back, even after a cooldown; added 2026-12-25, owner decision), not answered (AC-12-25; an answer on any version of a concept counts as answering the concept, and the user changes version only through the "Not the version I know" picker, AC-12-05), not in a No impression cooldown (a No impression dish can come back on the day its cooldown ends, also after an eaten sign, at most `NO_IMPRESSION_MAX_REASKS` times; 03, AC-03-32), one per concept, and the version shown is the user's `version_choice` for that concept, else the concept's shown common version (AC-12-24);
  - (1) familiarity gate P(eaten) ≥ `P_GATE_ONBOARDING` in onboarding and ≥ `P_GATE_BATCH` later (the surprise card is exempt down to `SURPRISE_P_MIN`, AC-12-11);
  - (2) coverage: greedily the dish covering the most uncovered values of the rubric v2.4 vocabularies (11): 14 patterns, 10 carriers, 17 main ingredients and 16 flavour-source families (a value is covered after 2 answered dishes), weighted by how common the value is among reachable dishes; there are no "main groups";
  - (3) twins of a Crave or favourite that differ in one slot;
  - (4) a ceiling-ladder card: the dims are checked in the order heat (`chili_heat`), numbing, funk (`funky_ferment`), sour, sweet, and the card is for the first dim in that order not yet checked; numbing uses the layer-3 `numbing` column (0 / 1 / 2, 11) for card picking only, and sour is the higher of `sour_citrus` and `sour_ferment`; a dim counts as checked once it has an answer on a dish above its ceiling, or a reason chip for it; the ladder starts one `LADDER_STEP` above the highest value answered on that dim; it never goes above a ceiling the user has set (for example with a Too spicy chip), and a ladder card passes the same ceiling filter as every other card (AC-12-12) (ladder details added 2026-12-24, owner decision, sweep follow-up);
  - (5) in onboarding only, one easy yes from the home staples (AC-12-26); later batches have no easy yes (they follow AC-12-11's 5-card mix), and in staple mode (step 7) every card is a staple, so each is an easy yes (step rewritten 2026-12-24, owner decision);
  - (6) order: onboarding opens with the easy yes; in every batch, never two of the same family (AC-12-23) or country in a row;
  - (7) after `NOIMP_STREAK` No impression answers in a row, the next cards come from the home staples (AC-12-26) until the next Crave or Would order answer; in this staple mode, dishes from the same country may come back to back (the country part of step 6 does not apply; added 2026-12-24, owner decision, sweep follow-up). When the only staples left share the family of the card just shown, one normal card (built by steps 0 to 4) goes between them (added 2026-12-24, coordinator default 2026-12-24). When staple mode finds no eligible staple, the batch is a normal batch (steps 0 to 6 and AC-12-11's mix); a batch is never empty for this reason and no message is shown (added 2026-12-27; owner decision 2026-12-25, built in #292).
- AC-12-11 (rewritten 2026-12-24, owner decision, spec-gap sweep; starter-stack sentence added 2026-12-25, owner decision): Given a card stack is built for a user who has no live answer on the shared scale (no Crave, Would order, Wouldn't order or No impression from any surface, no list move in My dishes, and no old row read as one of these through 11 AC-11-48), then the stack is the onboarding stack below (the 10 starter cards), also when the user has favourites, saved dishes (Want to eat) or "Eat this" / "I'm eating this" meals; once the user has one live answer, every stack is a later batch. Example (test): a user whose only rows are favourites, two Want to eat saves and one "I'm eating this" gets a stack built as the onboarding stack (`ONBOARDING_CARDS` counted cards, the easy yes first). For a user who has finished onboarding (01), these starter cards show in normal Swipe: the normal Swipe progress bar of 03 (AC-03-12) and the normal batch recap (AC-03-33), with no "Step 5 of 5" label and no taste reveal (01); a user still in onboarding is unchanged (01, AC-01-24, AC-01-25) (added 2026-12-25, owner decision). Given the onboarding stack (`ONBOARDING_CARDS` = 10 answered cards: 1 easy yes, 6 coverage, 2 twins, 1 ceiling), then a No impression answer does not count toward the 10 and draws a replacement card, at most `ONBOARDING_REPLACEMENTS_MAX` replacements, so onboarding shows at most `ONBOARDING_CARDS` + `ONBOARDING_REPLACEMENTS_MAX` cards; at most `HOME_CARD_MAX` cards come from the user's homes, counted over all home countries together; and at least `NONHOME_COVERAGE_MIN` coverage cards come from outside the home cuisine (a dish of none of the user's home countries) when the pool allows. Later batches have no easy yes (the easy yes appears only in onboarding and in staple mode, AC-12-10 steps 5 and 7; added 2026-12-24, owner decision) and follow this mix (`SWIPE_BATCH_SIZE` = 5 cards, where a No impression answer counts as one of the 5; added 2026-12-24, owner decision, sweep follow-up): 2 coverage, 1 twin of the latest Crave or Wouldn't order, 1 ceiling or crave check (a crave check is a twin of a Crave anchor), 1 surprise (exempt from `P_GATE_BATCH`, but P(eaten) ≥ `SURPRISE_P_MIN`). A later batch always has `SWIPE_BATCH_SIZE` cards while enough eligible unseen dishes exist; only AC-03-04 makes it shorter. When no twin, ceiling or crave-check card fits, that slot is filled with a coverage card, and a coverage card passes the same filters as every other card (AC-12-10 step 0). An empty twin slot is not filled with a ceiling card: a later batch has at most one ceiling or crave-check card (added 2026-12-24, owner decision). The twin sources are two rules for two contexts and do not conflict (added 2026-12-25, owner decision): the onboarding twin cards come from AC-12-10 step 3 (twins of a Crave or favourite); the twin slot of a later batch is a twin of the user's latest Crave or Wouldn't order answer, as written in this mix.
- AC-12-26 (added 2026-12-24, owner decision, spec-gap sweep): Given a user with at least one home, then a home staple is a dish of any of the user's homes with P(eaten) ≥ `STAPLE_P`; given a user with no home, then a staple is a dish of any country with P(eaten) ≥ `STAPLE_P`. Staples feed the easy yes (AC-12-10 step 5) and the No impression switch (step 7).

**Scoring**

- AC-12-12 (rewritten 2026-12-24, owner decision): Given a candidate x, then it is dropped when: a dietary rule is broken (07); it contains an avoid ingredient that is not optional; `x[k] > ceilings[k]` for any dim except salty, or `x.salty > ceilings.salty + SALTY_CEIL_MARGIN` (AC-12-14); x or a twin is in `excluded`; x is already answered (AC-12-25) and is a candidate for a new Swipe card (03). (Answered clause rewritten 2026-12-24, owner decision, spec-gap sweep.) Every other clause applies to Today and Swipe alike: Swipe cards pass the same dietary, ceiling and avoid-ingredient filters as Today picks (added 2026-12-24, owner decision, sweep follow-up). The answered clause applies to new Swipe cards only: on Today the familiar slot may use Liked dishes (AC-12-16), and a Wouldn't order dish is ranked lower by the penalty (AC-12-13), never excluded; only Don't show again excludes.
- AC-12-13 (rewritten 2026-12-24, owner decision): Given a remaining candidate, then `score(x) = SCORE_KNN_SHARE × nearest_loved + (1 − SCORE_KNN_SHARE) × combination − penalty`, where: `closeness(x, a) = max(0, 1 − mean_abs_diff(x.dims, a.dims) / DIST_SCALE)` over the dims whose layer-1 role allows closeness (AC-11-23; today 14: all 17 except salty, bitter and serving_temp), with hardness and elasticity binned by `DIM_BIN_EDGES` and compared by bin centre; `overlap(x, a)` = share of `SLOT_WEIGHTS` on slots where x and a match; `sim = SIM_L1_SHARE × closeness + (1 − SIM_L1_SHARE) × overlap`; `nearest_loved = max over anchors of w × sim`; `C[s, v]` = sum of answer values of answered dishes with slot s = v, divided by (count + `SHRINK_K`); `combination` = `SLOT_WEIGHTS`-weighted mean of `C[s, x.slot[s]]`; `penalty` = max over downranked dishes with sim ≥ `TWIN_SIM` of `NO_PENALTY × sim`, else 0. The layer-3 slots of a dish (added 2026-12-24, owner decision, spec-gap sweep) are: pattern = `pattern`; carrier = `carrier`; main = `main_ingredient`; main × plain = `main_ingredient` × `main_seasoned`; pattern × carrier = `pattern` × `carrier`; texture = `crisp_element`; format = `eat_format`; aroma = the top `AROMA_SOURCES_MAX` flavour sources with strength ≥ `AROMA_SOURCE_MIN`, taken from the 11 aroma families only: `citrusy`, `fruity`, `herbal`, `roasted_smoky`, `spicy_warm`, `nutty`, `mushroom`, `caramel`, `cheesy`, `dairy_cream`, `coconut` (never `numbing`, `marine`, `fermented_bean`, `pickled` or `pungent_funk`; list added 2026-12-24, owner decision, sweep follow-up), ties broken alphabetically by family name. Two dishes match on a slot when the values are equal, except aroma: they match on aroma when they share at least one source. Aroma (added 2026-12-25, coordinator default): a dish with no source (an empty aroma) matches nothing on aroma, not even another empty aroma; `C[aroma, v]` is kept per source v; a candidate's aroma part of `combination` is the mean of `C[aroma, v]` over its sources, where a source with no answered dish counts 0, and an empty aroma gives 0.
- AC-12-14 (rewritten 2026-12-24, owner decision): Given salty, then it is stored with confidence `l` and used only as a ceiling with a wide margin: the learned salty ceiling `ceilings.salty` is set by a salty chip like any dim chip (AC-12-05: `d.salty − CEIL_MARGIN`) and lifted like any ceiling (AC-12-22), and a dish x is blocked only when `x.salty > ceilings.salty + SALTY_CEIL_MARGIN` (example: a salty chip on a dish at 0.80 sets the ceiling to 0.75, so dishes up to 0.90 stay and 0.95 is blocked); with no salty ceiling, salty blocks nothing. `SALTY_CEIL_MARGIN` is read from the constants table, with no local copy. Salty is never part of `closeness`, `combination`, a tag or a reason.
- AC-12-15 (rewritten 2026-12-24, owner decision): Given bitterness, then it gets a learned ceiling like other dims; a dish is **bitter-led** when its bitter dim is ≥ `BITTER_LED_MIN` (derived; there is no catalog flag); no bitter-led dish enters Today before the user has answered one. The same definition serves AC-03-03.

**Today slots (02)**

- AC-12-16 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given Today is built, then 6 dishes are chosen: 1 **home** (AC-12-27); 1 **familiar**: first the user's own Liked dish (Crave or Would order) not eaten or answered in the last `FAMILIAR_REST_DAYS` days, by highest score; when there is none (new users), a dish from another country with P(eaten) ≥ `P_FAMILIAR_MIN`, ranked by score + P(eaten); 2 **best match** (highest score, not yet answered, P(eaten) ≥ `P_FLOOR`); 2 **explore** (pattern or main aroma not yet among the user's answered dishes, P(eaten) ≥ `P_FLOOR`, ranked by score with P(eaten) only as a tie-break). No two share a family (AC-12-23); P(eaten) is used only for the familiar fallback, the home slot pool (AC-12-27) and the floors.
- AC-12-27 (added 2026-12-24, owner decision, spec-gap sweep; rewritten 2026-12-25, owner decision): Given a user with at least one home, then the home slot candidates are, across all the user's homes: for a China home (CN, HK, TW or MO; AC-12-09), the eligible dishes of China in the highest `china_tier` that still has a dish (everyday, then well_known, then regional, then rare); for any other home, that home's eligible dishes with P(eaten) ≥ `P_FAMILIAR_MIN`, or, when none of that home's eligible dishes reaches `P_FAMILIAR_MIN`, all of that home's eligible dishes (so an eligible home dish is always picked, 02 AC-02-11); when the catalog has fewer than `HOME_REGION_FALLBACK_MIN` dishes from a home country, that home's cuisine region stands in for the country (02, AC-02-11). The slot takes the candidate with the highest score (AC-12-13). Given a user with no home (skipped in onboarding, or removed every home in My Taste, 05 AC-05-36; wording 2026-12-26, #288), then the home slot becomes a third best match pick, and no Taste of home tag shows (02, AC-02-13).
- AC-12-17 (rewritten 2026-12-24, owner decision, spec-gap sweep; rewritten 2026-12-25, owner decision): Given the 6 dishes, then in v1 they are split by the hunger level's time limits only (02, AC-02-06; difficulty is not used): a dish whose `make_time_min` is within the limit can be cooked, a dish with no `make_time_min` cannot be cooked and goes to Eat out, and the highest-ranked such dishes, up to 3, go to Cook at home; when fewer than 3 dishes can be cooked, the remaining places are filled with Eat out dishes. The home pick goes to Cook at home when it can be cooked, otherwise to Eat out. One ranking, not two recommenders.
- AC-12-18: Given a pick's reason, then it is built from the slot it shares with the nearest loved dish, in dish terms ("sweet-savory sauce over rice, like your red-braised pork"); it never names the user, a score or a dimension number.

**Tags (05)**

- AC-12-19 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given the tag rules (the tag list and naming rules in Appendix A; name the dish, not the person; [main] + [pattern] + [carrier]), then:
  - a tag shows only when ≥ `TAG_MIN_EVIDENCE` dishes answered Crave or Would order match it, its share is ≥ `TAG_POS_SHARE`, and its C is positive; share = (Crave + Would order) / (Crave + Would order + Wouldn't order) over the answered dishes that carry the tag (No impression is left out); a tag's C = the mean of C[s, v] (AC-12-13) over the slots that define it; a tag on pattern and carrier uses the combined pattern × carrier slot once; an aroma-source tag's aroma part of its C is `C[aroma, v]` of its own source v (AC-12-13) (added 2026-12-25, coordinator default); when a tag allows several values on one slot (for example "Crispy & sauced", any crisp element), that slot's part of its C is the mean of C[s, v] over the distinct values v present in the user's own evidence dishes for the tag, each value counted once however many evidence dishes have it, the same values a hide applies `V_NO` to (AC-12-20) (added 2026-12-24, owner decision; tightened 2026-12-24, owner decision); a flavour-source tag with no slot behind it (Sichuan pepper, Sea umami, Soy & bean paste) takes its C from the dishes it matches: the sum of the answer values (`V_CRAVE`, `V_LIKE`, `V_NO`) of the answered dishes that carry the tag, divided by (count + `SHRINK_K`), as C[s, v] is computed (AC-12-13) (added 2026-12-24, owner decision);
  - at most `TAG_MAX_SHOWN` show, ranked by evidence (Crave = `TAG_EVIDENCE_CRAVE`, Would order = `TAG_EVIDENCE_LIKE`, summed over the tag's matching dishes), then the newest ★, then the most specific tag (the tag with more conditions; for this count the combined pattern × carrier slot counts as 2 conditions; added 2026-12-24, owner decision);
  - a parent tag (Appendix A groups C, D and E) is hidden when a shown child tag covers all its evidence;
  - each tag shows `TAG_EXAMPLES_MIN` to `TAG_EXAMPLES_MAX` example dishes the user answered (Crave first); a dish is the example on at most `TAG_EXAMPLE_MAX_TAGS` shown tags; a dish that breaks one of the user's dietary rules (07) still counts as tag evidence but is never shown as an example, and a tag with no showable example is hidden (added 2026-12-24, owner decision, sweep follow-up);
  - main prefix: a tag's name starts with its main when at least `TAG_MAIN_PREFIX_MIN` of its dishes share that `main_ingredient`; `varies` and `mixed` never give a prefix or a standalone main tag (labels in Appendix A, naming rule 6); a standalone main tag needs at least `TAG_MAIN_CRAVE_MIN` Crave dishes with that main across at least `TAG_MAIN_PATTERNS_MIN` patterns;
  - a flavour-source tag (Appendix A group E) needs source strength S ≥ `TAG_SOURCE_MIN` on its dishes and must span at least `TAG_SOURCE_SPAN_MIN` patterns or `TAG_SOURCE_SPAN_MIN` carriers;
  - "Yu xiang (fish-fragrant)" is used in a tag name only when every example dish is Chinese; otherwise the tag is "Sweet-sour-spicy sauce"; this tag never takes a main prefix, in either name (added 2026-12-24, owner decision).
- AC-12-20 (rewritten 2026-12-24, owner decision, spec-gap sweep): Given the user hides a tag ("Not right"), then it is stored as hidden and `V_NO` is applied to the C of each slot that defines it (AC-12-19), for future scoring. When two hidden tags share a slot value, that value's C drops by `V_NO` only once; hiding a tag that is already hidden changes nothing (added 2026-12-24, owner decision, sweep follow-up). When a tag allows several values on one slot (for example "Crispy & sauced"), hiding it applies `V_NO` only to the values its own evidence dishes have. In v1, hiding a flavor-source tag with no slot behind it (Sichuan pepper, Sea umami, Soy & bean paste: `numbing`, `marine` and `fermented_bean` are not aroma families, so no slot holds them) only hides the tag and has no scoring effect (known-issues) (added 2026-12-24, owner decision).

**Family, versions, answered and user rules (added 2026-12-24, spec-gap sweep)**

- AC-12-23 (added 2026-12-24, owner decision): Given a catalog dish, then its `family` is derived in dbt as `eat_format` + "·" + `main_ingredient` (for example `noodle_soup·beef`), or `eat_format` alone when `main_ingredient` is `varies` (11, field table). Family is the unit of `p_eaten_adj` (AC-12-06, AC-12-07), of Today's "no two share a family" rule (AC-12-16) and of the card-stack order (AC-12-10 step 6). Given `main_ingredient` is `mixed`, then the family keeps the suffix (`eat_format` + "·" + `mixed`, for example `plate·mixed`); only `varies` drops it. This differs on purpose from the tag rule in Appendix A, where `mixed` gets no main prefix (added 2026-12-25, coordinator default). Data source and null rate: AC-11-53.
- AC-12-24 (added 2026-12-24, owner decision; common-version source rewritten 2026-12-25, coordinator default): Given a concept with more than one version, then Today and Swipe show the user's `version_choice` for it when one is stored (AC-12-05), else the concept's `shown_common_version` row (11, AC-11-53), never a row picked by the delivered `is_common_version`; v1 does not collect where the user lives and uses no location. The card shows that version's `variant_label` and `version_note` (02, AC-02-14; 03, AC-03-06).
- AC-12-25 (added 2026-12-24, owner decision): Given any rule in 01, 02, 03, 05 or 12 that says "answered", then it means a live Crave, Would order or Wouldn't order answer; a No impression answer does not count. An answer on any version of a concept counts as answering the dish (the concept); to change version the user uses the "Not the version I know" picker (AC-12-05) (sentence added 2026-12-24, owner decision, sweep follow-up).
- AC-12-28 (added 2026-12-24, owner decision): Given the user's heat setting (07, AC-07-10), then it is a hard user rule applied by the shared eligibility function; the learned heat ceiling (AC-12-05, AC-12-22) applies inside it, and a Crave or Would order answer only ever lifts the learned ceiling, never the user's own setting.
- AC-12-29 (added 2026-12-24, owner decision): Given a favourite found by AI lookup (08, a custom dish), then it is not an anchor and changes no profile field until it is matched to a catalog dish; once matched, it counts as a favourite on that catalog version (AC-12-04).
- AC-12-30 (added 2026-12-25, owner approved 2026-12-25): Given the "Not the version I know" picker on any surface (02, 03, 04), then it lists only the concept's other versions that pass the shared eligibility function for this user (07, AC-07-17), so the version Today then shows and the re-asked Swipe card always pass the user's rules; given no other version passes, then the picker says "No other version fits your rules." and closing it records nothing (AC-12-05). **[safety]**
- AC-12-32 (added 2026-12-26, coordinator default 2026-12-26, #282; AC-12-31 is reserved for #280): the ingredient picker of "Has something I don't eat" on any surface (02, 03, 04).
  - Given a dish, when the picker opens, then it lists one row per distinct stored term (below) among that dish's `public.dish_ingredients` rows, in tier order (base, body, accent) and then `position`; a row shows the first `ingredient` text with that term, as the catalog writes it; a term that appears twice in the dish is listed once; a dish with no `dish_ingredients` row lists no row.
  - Given the user confirms a row, then the term written to `user_skip_terms` (= `avoid_ingredients`, AC-12-05; 07, AC-07-26) is: the canonical term of the ingredient lexicon's skip-synonym group (`skip_synonyms` in `data/seed/ingredient_lexicon.json`, 11 AC-11-17) whose canonical term or synonym the row's `ingredient_norm` contains as whole words (example: "Fresh cilantro" is stored as `cilantro`, "chopped spring onion" as `scallion`); when `ingredient_norm` contains terms of no group, then `ingredient_norm` itself (trimmed, lower case, single spaces, as `user_skip_terms` requires), never dropped; when it contains terms of more than one group, then each group's canonical term is written (one row each). The stored term is matched by AC-07-12 (no change to that matching), so picking "Fresh cilantro" makes a dish whose non-optional ingredient is "coriander leaves" ineligible when the lexicon groups the two. Food rules and My rules (05, AC-05-29, AC-05-13) show the stored term, not the dish's phrase. Given a confirmed row whose `ingredient_norm` contains terms of two lexicon groups, then Food rules (05, AC-05-29) shows both group terms (S4 added 2026-12-26, coordinator default). **[safety]**
  - Data source: `public.dish_ingredients` (`ingredient`, `ingredient_norm`, `tier`, `position`, `is_optional`; all `not null` in the table, loaded from `marts.dish_ingredients`, checked by the dbt test `assert_dish_ingredients_cover_grammar`), and the lexicon file read by `src/engine/lexicon/lexicon.ts` (the one copy the eligibility function uses). Allowed null rate of these fields: 0.

**Regression checks**

- AC-12-21 (rewritten 2026-12-25, coordinator default 2026-12-25): Given any change to a constant, a rule or catalog data, then before merge: (a) the owner's round-2 craves rank in the top 30 of the reachable pool; (b) the median rank among unanswered mains is Crave < Would order < Wouldn't order on the owner's labels; (c) the 7 benchmark dishes keep their slots unless a change is approved. The owner's labels and the benchmark file are private and stay outside the public repo; CI runs a synthetic fixture with the same checks, and the coordinator runs the real one locally. Inputs, label counting and report output: AC-12-31.
- AC-12-31 (added 2026-12-25, coordinator default 2026-12-25): Given the real regression run (AC-12-21), then:
  - inputs: the owner's private labels and a private benchmark file (the 7 benchmark dishes with their recorded slots) are both passed by path with a sha256 check, and both paths are outside git or git-ignored; the tool refuses a path git would commit, and the repo holds no benchmark file (test fixtures use synthetic ids only);
  - catalog: the exporter writes the regression catalog file from the published catalog (`public.dishes` and `public.dish_dietary`, dietary values unchanged); when any catalog dish has a null layer-3 slot input (AC-12-13), it writes nothing and stops with the count of such dishes (expected 0 after the v2.4 load);
  - check (c) fails when fewer than 7 benchmark dishes are present in the benchmark file or the catalog;
  - version labels: a label on a version that is not the version the user is shown counts for the concept's shown version, which is decided by the run profile's `version_choice`, else `is_common_version` (AC-12-24); when two labels map to one shown version, it counts once: the label already on the shown version wins, else the first in file order, and the other is listed as "duplicate, not counted";
  - report: always prints the count of remapped labels; it prints one "labelled -> shown" line per remapped or duplicate label (catalog dish ids only) only with a local-only flag, and never prints a label value or owner text; those lines never go into a committed file or a CI log.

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
| P_HOME_WEIGHT | 0.9 | P(eaten) = 0.9 × home score (home country; AC-12-09: `pop_home_CN` for China homes, `pop_global` otherwise; there is no per-tier score) | Owner approval 2026-12-23 |
| P_GLOBAL_WEIGHT | 0.7 | P(eaten) = 0.7 × global popularity (other dishes) | Owner approval 2026-12-23 |
| P_GATE_ONBOARDING / P_GATE_BATCH | 0.6 / 0.4 | Familiarity gate for swipe cards | Owner approval 2026-12-23 |
| P_FAMILIAR_MIN | 0.4 | Floor for the familiar-slot fallback | Rules spec |
| FAMILIAR_REST_DAYS | 14 | A Liked dish returns as the familiar pick after this many days without being eaten or answered | **Provisional** (owner decision 2026-12-23) |
| P_FLOOR | 0.15 | "Heard of it" floor for best-match and explore slots. A dish with no popularity data (`pop_global` 0.05) has P(eaten) 0.035 for a user from another country, so it is effectively never a best-match or explore pick: accepted, "no data = obscure" (owner, 2026-12-24) | **Provisional: fitted to one tester; recalibrate with rating-study data** |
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
| LADDER_STEP | 0.15 | A ceiling-ladder card sits this far above the highest value answered on its dim (AC-12-10 step 4) | **Provisional** (owner approval 2026-12-24, spec-gap sweep) |
| SURPRISE_P_MIN | 0.1 | Lowest P(eaten) for the surprise card of a later batch (AC-12-11) | **Provisional** (owner approval 2026-12-24, spec-gap sweep) |
| ONBOARDING_REPLACEMENTS_MAX | 3 | Most replacement cards drawn for No impression answers in onboarding (AC-12-11) | Owner approved 2026-12-24 (spec-gap sweep) |
| HOME_REGION_FALLBACK_MIN | 3 | Fewer catalog dishes than this from a home country turns on the home's cuisine-region fallback (AC-12-27, 02 AC-02-11) | Owner approved 2026-12-24 (spec-gap sweep) |
| AROMA_SOURCES_MAX / AROMA_SOURCE_MIN | 2 / 0.3 | Most flavour sources in the aroma slot, and the least strength a source needs to be one (AC-12-13) | Owner approved 2026-12-24 (spec-gap sweep) |
| TAG_EVIDENCE_CRAVE / TAG_EVIDENCE_LIKE | 3 / 1 | Evidence a Crave and a Would order dish add to a tag's rank (AC-12-19) | Owner approved 2026-12-24 (spec-gap sweep) |
| TAG_EXAMPLE_MAX_TAGS | 2 | Most shown tags one dish is the example on (AC-12-19) | Owner approved 2026-12-24 (spec-gap sweep) |
| TAG_MAIN_PREFIX_MIN | 3 | Fewest tag dishes sharing a main for the main prefix (AC-12-19) | Owner approved 2026-12-24 (spec-gap sweep) |
| TAG_NAME_MAX_WORDS_WITH_MAIN | 4 | Most words in a tag name with a main prefix, counted without "&" and the "& <word>" part of a main label (Appendix A naming rule 5) | Owner 2026-12-24 |
| TAG_MAIN_CRAVE_MIN / TAG_MAIN_PATTERNS_MIN | 3 / 2 | Standalone main tag: fewest Crave dishes with that main, and fewest patterns they span (AC-12-19) | Owner approved 2026-12-24 (spec-gap sweep) |
| TAG_EXAMPLES_MIN / TAG_EXAMPLES_MAX | 2 / 3 | Fewest and most example dishes a shown tag lists (AC-12-19) | Owner approved 2026-12-24 (spec-gap sweep) |
| TAG_WOK_HEI_ROASTED_MIN | 0.4 | Least roasted / smoky source strength for the "Wok hei" tag (Appendix A, tag 29) | Owner approved 2026-12-24 (spec-gap sweep) |
| TAG_SOURCE_MIN / TAG_SOURCE_SPAN_MIN | 0.5 / 2 | Flavour-source tag: least source strength, and fewest patterns or carriers its dishes span (AC-12-19) | Owner approved 2026-12-24 (spec-gap sweep) |
| COOK_TIME_LIMIT_PECKISH_MIN / COOK_TIME_LIMIT_HUNGRY_MIN / COOK_TIME_LIMIT_STARVING_MIN | 15 / 45 / 25 | Cook at home time limit in minutes at each hunger level: Peckish, Hungry, Starving (02 AC-02-06, AC-02-40) | 02 AC-02-06 (moved into this table 2026-12-25, no change in value) |

Provisional values come from one tester (the owner) in the 2026-12-23 dry run. The owner's approval stands; the label
records where the numbers came from.

## Out of scope (v1)

- Population priors for cold start (need many users); a sub-region home (cuisine or province level).
- Extreme badges from layer 1 (postponed).
- Predicting dislikes: dish-specific dislikes are recorded one by one, never predicted.
- Repeated recipe tweaks (08, My version) turning into a suggested ceiling (known-issues).
- A per-country home tier list outside China (other homes use `pop_global`, AC-12-09); where the user lives (versions use the global shown common version, AC-12-24).

## Data dependencies

- Catalog (11): 17 dims with confidence, layer-2 flavour sources, layer-3 slot inputs (pattern, carrier, sauce scales, crisp element, main ingredient, main seasoned, eat format), derived `family` (AC-12-23), country and region, version rows (`variant_label`, `version_note`, `shown_common_version`, AC-11-53), `meal_eligible`, `gated`, `dish_ingredients` (for the ingredient picker), popularity fields `pop_global`, `pop_source`, `pop_home_CN` and `china_tier` (= `home_tier`; field rows owned by #258 / #259), practicality fields.
- User: homes, rules (07), answers, lists, profile state (AC-12-01).
- Engine: `applyAnswer`, `pEaten`, `buildBatch`, `scoreDish`, `rankToday`, `tagsFor`; deterministic given a seed.

## Analytics events

Uses `swipe_action`, `swipe_recap_changed`, `swipe_reason_chip` (03), `picks_shown` with `slot_kind` `home` / `familiar` / `best_match` / `explore` (02), and `eat_this`. No new events.

## Open questions

1. ~~Home tier score per tier~~: closed 2026-12-24 (owner, spec-gap sweep): no per-tier numbers. China homes score with `pop_home_CN`, other homes with `pop_global`; `home_tier` is `china_tier` and only chooses the Today home slot pool (AC-12-09, AC-12-27).
2. ~~`SALTY_CEIL_MARGIN` value~~: 0.15, provisional (owner, 2026-12-23).
3. ~~Aroma families~~: closed 2026-12-24 (owner, sweep follow-up): `pickled` and `pungent_funk` are not aroma families; the 11 aroma families are listed in AC-12-13.
4. ~~Ceiling ladder dims~~: closed 2026-12-24 (owner, sweep follow-up): numbing uses the layer-3 `numbing` column for card picking only, sour is the higher of the two sour dims, the ladder starts one `LADDER_STEP` above the highest value answered and never goes above a ceiling the user has set (AC-12-10 step 4).
5. ~~Aroma C~~: closed 2026-12-25 (coordinator default under the owner's 2026-12-25 speed-up rule): C[aroma, v] is kept per source; a candidate's aroma C is the mean over its sources (an unseen source counts 0, an empty aroma gives 0); an empty aroma matches nothing; an aroma-source tag's C is the C of its own source (AC-12-13, AC-12-19).
6. ~~Tag triggers~~: closed 2026-12-25, proposed by the coordinator from the #245 implementation (`apps/web/src/engine/taste/tags/rules.ts`) and confirmed by the owner 2026-12-25 (`rice_cooked_dry` is not part of "dry / crisp"). The trigger words map to v2.4 enum values as in "Trigger mapping" in Appendix A.
7. ~~Skip term from a chip~~: closed 2026-12-25 (owner): undoing or moving the answer keeps the skip term; it stays in Food rules and the user removes it there; removing it in My rules does not change the answer (AC-12-08).
8. ~~Cook at home with unknown make time~~: closed 2026-12-25 (owner): a dish with no `make_time_min` cannot be cooked and goes to Eat out (AC-12-17); where `make_time_min` comes from: AC-11-52.

## Appendix A: taste-tag naming rules and tag list (added 2026-12-24, owner decision, spec-gap sweep)

Adopted from the research note "Taste-tag and feature naming" (2026-12-23, kept outside the repo), §1 and §2, in
English. The selection, ranking and display rules are AC-12-19; where the note and AC-12-19 differ, AC-12-19 wins.
v1 is English only; translated tag names would go in a locale data file if a locale is added (decisions 2026-12-26, #257), not here. Example dishes are catalog English names. Triggers keep
the note's wording; "Trigger mapping" below maps them to the v2.4 enum values (open question 6, closed 2026-12-25).

**Naming rules**

1. **Name the dish, not the person.** A tag is a noun phrase about food ("Sweet-savory sauce") and must read
   naturally in front of its examples ("Sweet-savory sauce: Red-braised pork belly · Char siu · Lu rou fan").
2. **Banned forms** (they label the eater): Lover, Fan, Addict, Sweet tooth, Adventurous eater, Foodie, and any
   "You are…" wording; no intensity or rank words (Extreme, Hardcore, Super, Pro).
3. **Reuse established food words**: plain food-writing terms such as mala, hot & sour, sweet-savory, wok hei,
   crispy-bottom rice. English uses "Hot & sour" (the established phrase); the internal pattern keeps `sour_spicy`.
   "Clean & savory" replaces the internal word "plain star"; "bland" is never used.
4. **Build names from slots in a fixed order: [main] + [pattern] + [carrier]**, using only the slots the evidence
   shares, main first ("Hot & sour broth"; with a shared seafood main, "Seafood hot & sour broth"; "Fish curry").
   (Main-first rewritten 2026-12-24, owner decision.) Tag 3 (Sweet-sour-spicy / Yu xiang) never takes a main prefix.
5. **Length**: 1–3 words, `TAG_NAME_MAX_WORDS_WITH_MAIN` (4) with a main. US spelling ("savory", "flavor"), following the 2026-12-19 decision that
   UI copy uses US spelling (rewritten 2026-12-24, owner decision); catalog field names such as `flavour_grammar`
   keep their spelling. Words are counted without "&" and without the "& <word>" part of a main label, so
   "Cheese & dairy clear savory broth" counts as 4 words and keeps its prefix. If a name with a main prefix is still
   over `TAG_NAME_MAX_WORDS_WITH_MAIN` words, the prefix is dropped and the base tag name is shown with the same examples; no name in today's
   list reaches that, the rule is there for future tags (added 2026-12-24, owner decision).
6. **Main modifier** (group F): the prefix, standalone and `varies` rules are in AC-12-19. Main labels in tag names
   (rewritten 2026-12-24, owner decision; they replace the note's list): `poultry` "Chicken & duck", `grain_noodle`
   "Noodle & rice", `legume` "Bean"; every other main ingredient uses its plain English name: `pork` "Pork", `beef`
   "Beef", `lamb_goat` "Lamb & goat", `fish` "Fish", `shellfish` "Shellfish", `mixed_seafood` "Seafood",
   `game` "Game", `insect` "Insect", `tofu_soy` "Tofu & soy", `egg` "Egg", `vegetable` "Vegetable", `cheese_dairy`
   "Cheese & dairy". `mixed` and `varies` get no label: no main prefix and no standalone main tag.
7. **"Yu xiang (fish-fragrant)"** only when every example dish is Chinese (AC-12-19); otherwise tag 3 is
   "Sweet-sour-spicy sauce". Tag 3 never takes a main prefix, in either name (added 2026-12-24, owner decision).
8. **Most specific** (ranking tie-break, AC-12-19): the tag with more conditions wins; the combined pattern × carrier
   slot counts as 2 conditions for this count, but as one slot for C (added 2026-12-24, owner decision).

Notation: P = pattern, C = carrier, X = crispy element, E = eaten-with / eat format, S = flavor-source strength
(≥ `TAG_SOURCE_MIN` unless stated), M = main ingredient.

**A. Pattern × carrier** (most specific)

| # | Tag | Trigger | Examples |
|---|---|---|---|
| 1 | Sweet-savory sauce | P = sweet-savory and C = thick sauce | Red-braised pork belly · Char siu · Lu rou fan |
| 2 | Sweet & sour sauce | P = sweet-sour and C = thick sauce | Sweet and sour pork · Squirrel-shaped mandarin fish · Tamarind shrimp |
| 3 | Sweet-sour-spicy sauce ("Yu xiang (fish-fragrant) sauce" when every example is Chinese; never a main prefix) | P = sweet-sour-spicy and C = thick or light sauce | Fish-fragrant shredded pork · Fish-fragrant eggplant · Kung pao chicken |
| 4 | Dry mala | P = mala and C = dry / crisp | Mala xiang guo · Chongqing chili chicken · Spicy crayfish |
| 5 | Mala broth | P = mala and C = broth | Water-boiled fish · Maoxuewang · Chongqing hot pot |
| 6 | Hot & sour broth | P = sour-spicy and C = broth | Tom yum goong · Sour soup fish · Hot and sour sweet potato noodles |
| 7 | Hot & sour salad | P = sour-spicy and C = cold dressing | Som tam · Smashed cucumber salad · Liangpi |
| 8 | Chili-oil cold dish | P = spicy-savory and C = cold dressing | Saliva chicken · Bang bang chicken · Zhong dumplings |
| 9 | Spicy-savory sauce | P = spicy-savory and C = thick sauce | Tteokbokki · Dak galbi · Chili crab |
| 10 | Dry & spicy | P = spicy-savory and C = dry / crisp | Cumin lamb · Jerk chicken · Typhoon shelter crab |
| 11 | Clear savory broth | P = clean-savory and C = broth | Wonton noodle soup · Phở bò · Galbitang |
| 12 | Clean & savory | P = clean-savory and C = light sauce / plain | Cantonese steamed fish · Hainanese chicken rice · Longjing shrimp |
| 13 | Sweet-savory grill | P = sweet-savory and C = dry and S roasted | Char siu · Galbi · Satay |
| 14 | Coconut broth | C = broth and S coconut | Tom kha gai · Laksa · Khao soi |
| 15 | Curry sauce | C = thick sauce and S spicy-warm | Japanese curry rice · Butter chicken · Rendang |

**B. Crispy element** (the crust is its own reason to crave)

| # | Tag | Trigger | Examples |
|---|---|---|---|
| 16 | Crispy-bottom rice | X = rice crust | Paella valenciana · Clay pot rice · Bibimbap |
| 17 | Crispy skin | X = crisp skin | Peking duck · Crispy roast pork belly · Cantonese roast duck |
| 18 | Crispy fried | X = fried coating and C ≠ thick sauce | Tonkatsu · Karaage · Taiwanese fried chicken |
| 19 | Crispy & sauced | X = any and C = thick sauce | Korean fried chicken · Sweet and sour pork · Squirrel-shaped mandarin fish |
| 20 | Crisp-fried bottom | X = pan-fried base | Shengjian bao · Gyoza · Bánh xèo |
| 21 | Crispy pancake | X = crisp flatbread / pancake | Scallion pancake · Okonomiyaki · Bindaetteok |

**C. Carrier and how it is eaten** (parents; shown only when not covered by A or B)

| # | Tag | Trigger | Examples |
|---|---|---|---|
| 22 | Sauce over rice | C = thick sauce and E = over rice | Lu rou fan · Japanese curry rice · Katsudon |
| 23 | Noodle soup | C = broth and E = noodles | Ramen · Phở bò · Wonton noodle soup |
| 24 | Tossed noodles | C = sauce / dressing and E = noodles, no broth | Dan dan noodles · Hot dry noodles · Scallion oil noodles |
| 25 | Cold-dressed | C = cold dressing | Liangpi · Smashed cucumber salad · Saliva chicken |
| 26 | Shared pot | E = shared pot | Chongqing hot pot · Chaoshan beef hot pot · Sukiyaki |
| 27 | Wraps & buns | E = wrap / bread | Peking duck · Tacos al pastor · Bánh mì thịt |
| 28 | Dumplings | E = dumpling | Xiaolongbao · Jiaozi · Wontons |
| 29 | Wok hei | C = dry stir-fry and S roasted ≥ `TAG_WOK_HEI_ROASTED_MIN` | Beef chow fun · Char kway teow · Yangzhou fried rice |

**D. Pattern only** (parents; shown when the evidence spans several carriers)

| # | Tag | Trigger | Examples |
|---|---|---|---|
| 30 | Mala | P = mala | Mala xiang guo · Water-boiled fish · Mapo tofu |
| 31 | Hot & sour | P = sour-spicy | Tom yum goong · Fish with pickled mustard greens · Som tam |
| 32 | Sweet-savory | P = sweet-savory | Red-braised pork belly · Teriyaki chicken · Thịt kho trứng |
| 33 | Sweet & sour | P = sweet-sour | Sweet and sour pork · Tamarind shrimp · Lemon chicken |
| 34 | Spicy-savory | P = spicy-savory | Tteokbokki · Chongqing chili chicken · Saliva chicken |
| 35 | Clean savory | P = clean-savory | Cantonese steamed fish · Hainanese chicken rice · Wonton noodle soup |

**E. Flavor sources** (layer 2; parents; the S and span rule is in AC-12-19)

| # | Tag | Source | Examples |
|---|---|---|---|
| 36 | Citrusy | citrusy (lime, lemongrass, yuzu) | Tom yum goong · Steamed fish with lime · Ceviche |
| 37 | Fresh herbs | herbal | Phở bò · Larb · Bún chả |
| 38 | Sichuan pepper | numbing | Mala xiang guo · Water-boiled fish · Saliva chicken |
| 39 | Soy & bean paste | fermented bean | Red-braised pork belly · Zhajiangmian · Jjajangmyeon |
| 40 | Sea umami | marine (fish sauce, shrimp paste, dashi) | Pad thai · Laksa · Bún riêu cua |
| 41 | Caramelized | caramel / glaze | Char siu · Thịt kho trứng · Teriyaki chicken |
| 42 | Smoky & charred | roasted / smoky | Yakitori · Texas brisket · Tea-smoked duck |
| 43 | Coconut | coconut | Green curry · Nasi lemak · Tom kha gai |
| 44 | Creamy | dairy | Butter chicken · Spaghetti alla carbonara · New England clam chowder |
| 45 | Cheesy | cheesy | Cheese fondue · Mac and cheese · Khachapuri |
| 46 | Nutty | nutty / sesame / peanut | Satay · Dan dan noodles · Gado-gado |
| 46a | Earthy mushroom | woody / mushroom | Risotto ai funghi porcini · Wild mushroom hot pot · Chicken stewed with mushrooms |
| 46b | Fruity-tart | fruity | Fesenjan · Tamarind shrimp · Sinigang |
| 46c | Warm spices | spicy-warm | Biryani · Massaman curry · Cumin lamb |

Optional, if the funk split lands: "Pickled & tangy" (Fish with pickled mustard greens · Pickled cabbage with pork
belly · Kimchi jjigae) and "Funky-fermented" (Stinky mandarin fish · Stinky tofu), both as dish tags; never a word
for the eater.

**F. Main-ingredient modifier**: not a standalone tag by default; see naming rule 6 and AC-12-19.

**Trigger mapping** (added 2026-12-25, proposed by the coordinator from the #245 implementation; owner confirmed
2026-12-25, including that `rice_cooked_dry` is not part of "dry / crisp"). The trigger words in the tables above map to the rubric v2.4 enum values (11) as follows; the engine keeps
this mapping in one place.

| Trigger word | Slot | v2.4 values |
|---|---|---|
| P = sweet-savory | pattern | `sweet_salty` |
| P = sweet-sour | pattern | `sweet_sour_vinegar`, `sweet_sour_fruit` |
| P = sweet-sour-spicy | pattern | `sweet_sour_spicy` |
| P = mala | pattern | `mala` |
| P = sour-spicy | pattern | `sour_spicy` |
| P = spicy-savory | pattern | `spicy_savoury` |
| P = clean-savory | pattern | `clean_savoury` |
| C = thick sauce | carrier | `thick_sauce` |
| C = thick or light sauce | carrier | `thick_sauce`, `light_sauce` |
| C = light sauce / plain | carrier | `light_sauce`, `plain` |
| C = dry / crisp, and C = dry (tag 13) | carrier | `dry_stirfry`, `dry_grill_roast`, `fried_dry` (not `rice_cooked_dry`) |
| C = dry stir-fry (tag 29) | carrier | `dry_stirfry` |
| C = broth | carrier | `broth` |
| C = cold dressing | carrier | `cold_dressed` |
| C = sauce / dressing, no broth (tag 24) | carrier | any carrier except `broth` |
| X = rice crust / crisp skin / fried coating / pan-fried base / crisp flatbread or pancake | crisp element | `rice_crust` / `crisp_skin` / `fried_coating` / `pan_fried_base` / `crisp_flatbread` |
| X = any (tag 19) | crisp element | every value except `none` (includes `crunchy_topping`) |
| E = over rice / noodles in broth (tag 23) / noodles, tossed (tag 24) | eat format | `rice_plate` / `noodle_soup` / `noodles_tossed` |
| E = shared pot / wrap or bread / dumpling | eat format | `shared_pot` / `wrap_bread` / `dumpling_bun` |
| S roasted / coconut / spicy-warm | flavour source | `roasted_smoky` / `coconut` / `spicy_warm` |
| Group E sources: citrusy, herbal, numbing, fermented bean, marine, caramel, roasted / smoky, coconut, dairy, cheesy, nutty, mushroom, fruity, spicy-warm | flavour source | `citrusy`, `herbal`, `numbing`, `fermented_bean`, `marine`, `caramel`, `roasted_smoky`, `coconut`, `dairy_cream`, `cheesy`, `nutty`, `mushroom`, `fruity`, `spicy_warm` |
| Main labels (Chicken, Duck, …) | main ingredient | naming rule 6 (for example Chicken & duck = `poultry`) |
