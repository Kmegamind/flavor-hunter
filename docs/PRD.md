# Flavor Hunter — Product Requirements (v2)

| | |
|---|---|
| Status | Approved by owner 2026-12-17 (feature PRD defaults Q1–Q26 accepted) |
| Date | 2026-12-17 |
| Replaces | PRD Draft v1 (October 2026, from 7 interviews) |
| Platform | Mobile web (Next.js), iOS-native look, English UI. A SwiftUI app comes later as a separate project. |
| Related | Feature PRDs in [`features/`](features/) · design spec [`DESIGN.md`](DESIGN.md) (Step 4) · decisions [`decisions.md`](decisions.md) · plan [`plans/2026-12-17-master-plan.md`](plans/2026-12-17-master-plan.md) |

## 1. Problem

People who live away from where they grew up decide their own meals several times a day, and the decision often goes badly.
They are rarely short of options. What they lack is **confidence that a new option will suit them**. Without it they fall back
on repetition (order history, the same few dishes), randomness (a coin, a die) or whatever is easiest.

What the interviews showed (7 Mom Test interviews, October 2026, anonymised as P1–P7):

| Finding | Evidence |
|---|---|
| Deciding is a frequent, real cost | 5 of 7 told recent stories with real time lost: 10–20 minutes scrolling a delivery app, walking in and out of the kitchen, "a few hours" for a weekend meal. One skipped a meal because nothing appealed. |
| Existing tools help people *order*, not *decide* | 6 of 7. Delivery apps and maps show what is popular or nearby. Ratings and photos are distrusted ("nothing but good reviews", "it doesn't match the picture"). |
| Fear of a bad new pick keeps people in a rut | 4 of 7. Their best food memories were unplanned discoveries pushed by a friend or luck ("I never thought that I would like fish soup"). |
| Personal rules come before taste | 5 of 7 have firm rules: vegetarian, no seafood, no raw fish, a child's needs, health goals. |
| Home food matters, and taste drifts | 5 of 7. Home dishes drive the strongest behaviour (one participant drove ~45 minutes for one dish from home), while tastes shift after moving. |
| Group meals default to "safe" food | 3 of 7 described failed or compromised meals with people of other food cultures; 2 of 7 said it is not a problem. |
| People will teach an app only if it pays off fast | Not tested directly. Indirect signs: people log dishes to reorder them and trust feedback from other cooks. |

Transcripts and recordings are not stored in this repository.

## 2. Users

**v1 audience:** the owner and a small circle of friends. This round is a first version; broad-user validation comes later.

**Target user (from the interviews):** someone living away from home who decides their own meals every day, cooks most of the time,
eats out when tired, busy or bored, and is curious about other cuisines but cautious with time and money.

## 3. Product

Flavor Hunter answers **"What should I eat?"** with a few specific dishes chosen for one person, to cook at home or to eat out,
each explained in plain words, and always including a taste of home.

Three jobs, one per tab:
- **Today (primary):** turn "I'm hungry and can't decide" into one confident choice.
- **Swipe (secondary):** build taste confidence when not hungry, so picks improve without feeling like a survey.
- **My Taste (supporting):** show people why the app knows them (a taste profile of dish-named tags), let them correct it (My dishes lists), and keep a Passport of what they ate.

Two capabilities make this work: a **taste model per user** (initialised from a few onboarding answers, updated from feedback)
and a **curated dish library** with flavour, texture and dietary data for dishes from many cuisines.
The model learns from one shared answer scale on every surface: Crave, Would order, Wouldn't order, No impression ([`features/12-taste-model.md`](features/12-taste-model.md)).

## 4. Goals, non-goals, anti-goals

**Goals (this round)**
- A working mobile web app the owner and friends use for real.
- Every feature in design.md v2.1 and the prototype, rebuilt as a real product with accounts and a database.
- A dish library with external reference checks and a re-runnable pipeline (data engineering).
- A taste model in code, evaluated with real people's ratings against a popular-dish baseline, with confidence intervals (data science).

**Non-goals (not this round)**
- Restaurant integration: distance, open status, "Find a spot", price bands, delivery or booking.
- Group recommendations as a built feature (specified now, built next round; see feature 10).
- SwiftUI native app, other languages, monetisation.

**Anti-goals (failure even if it works)**
- Any recommendation that breaks a user's dietary rules.
- Internal model terms on screen: scores, percentages, vectors, "algorithm".
- Any cuisine framed as strange or exotic; any place named in a way that disrespects it.
- A pipeline that can only be run once by hand; statistical claims without confidence intervals.
- Personal interview data or secrets in the public repository.

## 5. Feature map

| # | Feature | v1 | PRD |
|---|---|---|---|
| 01 | Onboarding: home (country), three favourite dishes, no-gos, heat, 10-card stack | Build | [`features/01-onboarding.md`](features/01-onboarding.md) |
| 02 | Today: hunger level, 1 home + 1 familiar + 2 best match + 2 explore split Cook at home (up to 3, by the hunger level's time limit) / Eat out (the rest), Taste of home guarantee, "Why this", swaps, Eat this | Build (restaurant layer deferred) | [`features/02-today.md`](features/02-today.md) |
| 03 | Swipe: Crave / Would order / Wouldn't order / No impression, card stack, batch recap, Picks Refreshed | Build | [`features/03-swipe.md`](features/03-swipe.md) |
| 04 | Feedback and learning: "How was it?" on the shared answer scale, reason chips | Build | [`features/04-feedback.md`](features/04-feedback.md) |
| 05 | My Taste: identity card and level, taste profile tags and food rules, My dishes lists with undo | Build | [`features/05-my-taste.md`](features/05-my-taste.md) |
| 06 | Passport: stamps from Eat this, counted by place (country or territory) | Build | [`features/06-passport.md`](features/06-passport.md) |
| 07 | Dietary rules and safety | Build (must) | [`features/07-dietary-safety.md`](features/07-dietary-safety.md) |
| 08 | AI dish lookup, recipes and explanations (server-side) | Build | [`features/08-ai.md`](features/08-ai.md) |
| 09 | Account and privacy: email + Google sign-in, delete account | Build | [`features/09-account-privacy.md`](features/09-account-privacy.md) |
| 10 | Group recommendations | Specify only; build next round | [`features/10-group.md`](features/10-group.md) |
| 11 | Data and model (internal) | Build | [`features/11-data-model.md`](features/11-data-model.md) |
| 12 | Taste model (internal): answer scale, familiarity, scoring, Today slots, tags | Build | [`features/12-taste-model.md`](features/12-taste-model.md) |

Main flow for v1: **sign up → onboarding (ends with a 10-card stack) → Today → Eat this → Swipe batch → recap → Picks Refreshed → My Taste / Passport.**

## 6. Product rules (apply to every feature)

1. **Today recommends main dishes.** Sides and desserts are never Today picks. Exception: at the Peckish hunger level, snacks and small plates are eligible. Swipe shows meal-eligible dishes only (features 03 AC-03-30, 12 AC-12-10; revised 2026-12-25).
2. **Dietary rules are never broken.** Strict exclusions are hard filters. A dish whose composition is unknown for a user's rule is hidden by default. AI-generated recipes are re-checked against the user's rules before they are shown.
3. **Users steer with food, not with controls.** No sliders or editable numbers; food actions are the only way to change the taste profile: the answer scale Crave / Would order / Wouldn't order / No impression with its reason chips, Eat this, moving a dish between My dishes lists, and hiding a taste-profile tag ("Not right") (features 12 AC-12-08, AC-12-20; revised 2026-12-25). Dietary rules, heat ceiling, numbing and skipped ingredients in My rules are filtering settings, not profile edits.
4. **Every signal can be undone** in one tap (swipe undo within a batch, Not for me undo in My dishes, toast undo for mis-taps).
5. **"Eat this" is the only way to log a meal** and the only source of Passport stamps.
6. **Home is always on the table:** when the user has at least one home (several are allowed, feature 01) and an eligible home dish exists, at least one of the picks is a Taste of home pick, and the user can always see where it is.
7. **Explain like a food writer, never like a model** (vocabulary mapping in design.md §10, carried into DESIGN.md).
8. **Every culture at full size:** native-script names where known; no "exotic" framing; every place name and flag comes from the one places table.

## 7. Non-functional requirements

| Area | Requirement |
|---|---|
| Safety | Dietary violation rate 0 in automated tests over the whole catalog and every rule combination supported by onboarding. |
| Privacy | Row Level Security on every user table; a user can see and delete only their own data. Deleting an account deletes the user's data. |
| Secrets | LLM and database keys only on the server; none in client code or git. |
| Speed | Today shows picks within 2 seconds on a normal mobile connection, or shows partial results. |
| AI failures | Any AI call can fail without breaking the screen: templates or a clear retry message instead. Calls are rate-limited per user. |
| Accessibility | WCAG 2.2 AA contrast; every gesture has a button; no information by colour alone; Reduced Motion respected. |
| Device | Designed for a 375–430 pt wide phone screen; usable on desktop but not optimised. |

## 8. Data and model requirements

Details in feature 11. Summary:
- **Master data is our own catalog** (2,237 dishes, 1,680 mains, 17 flavour dimensions, dietary statuses, flavour grammar). All labels are currently LLM drafts.
- **External reference sources:** WorldCuisines (first), Wikidata (second). Used for matching, aliases and country/course consistency flags; never to overwrite our values without review.
- **Pipeline:** one command rebuilds the catalog from raw sources; dbt tests and validation checks pass before anything loads into the app database.
- **Dietary rules in v1 (13):** vegetarian, vegan, halal, no pork, and the US "big 9" allergens: milk/dairy, egg, fish, shellfish, tree nuts, peanuts, wheat/gluten, soy, sesame. Shellfish, egg and soy are new. The legacy fish status covered fish **and** shellfish, so the Fish rule keeps using it. Until the pipeline labels the new rules, a dish is `unknown` for them (hidden for users who choose them) unless its ingredient list proves `not_compatible`, or a definition implies the status (vegan ⇒ egg, dairy, shellfish compatible; vegetarian or legacy fish compatible ⇒ shellfish compatible), recorded as `implied`. Ingredient evidence never sets `compatible`.
- **Practicality fields** (`make_time_min`, `home_make_difficulty`, `eat_out_us`) and `numbing_level` are needed by Today, swaps and the hunger levels; the practicality fields come from the v2.4 relabel (feature 11, AC-11-52), and features use their documented fallbacks only for a dish without a value.
- **Dietary data quality:** every dish has an explicit status per rule (`compatible`, `omit_on_request`, `unknown`, `variant_only`, `not_compatible`); `unknown` is never treated as compatible.
- **Model evaluation:** the full model is compared with a region-only model and a popular-dish baseline on held-out real ratings; the decision rule is written before results are seen; results carry bootstrap confidence intervals.

## 9. Metrics (recorded, no targets in v1)

Success for v1 is **the owner's judgement after using it with friends**. These events are logged so behaviour can be reviewed and the model evaluated:

| ID | Metric | Why it matters |
|---|---|---|
| M1 | Time from opening Today to tapping Eat this | Is deciding faster? (PRD v1 said < 1 min, design.md said < 45 s; no target in v1.) |
| M2 | Share of Today sessions that end in Eat this | Is the core loop working? |
| M3 | Taste of home pick chosen vs other picks | Is the guarantee used? |
| M4 | Swap use per session | Was the first pick close but not right? |
| M5 | Swipe batch completion (reaching the recap) | Will people teach the app? (untested hypothesis H6) |
| M6 | Today acceptance before vs after the first completed batch | Does Swipe improve picks? |
| M7 | Feedback response rate and reason-chip use | Is the learning signal flowing? |
| M8 | Not for me undo rate | Is Don't show again too easy to trigger? |
| M9 | Onboarding completion and duration | Is setup short enough? |

## 10. Risks

| Risk | Mitigation |
|---|---|
| LLM-drafted dish labels are wrong (flavour or dietary) | Unknown-hides-by-default; pipeline checks; human pilot annotation and agreement measurement (feature 11) |
| Three favourites are too little to personalise | The 10-card onboarding stack and familiarity from home and popular dishes (feature 12; region priors are a reference only, feature 11 AC-11-19); Swipe batches; honest "still learning" wording |
| Users do not give feedback | Feedback is one tap and optional; the model must degrade to sensible picks without it |
| AI text is inaccurate or culturally insensitive | Prompt rules, template fallback, "Report this"; editorial review before any public launch |
| Small friend group gives too little data for a confident model comparison | Report confidence intervals honestly; treat v1 results as a pilot |

## 11. Open questions

1. Which taste model ships (prototype heuristic vs Bayesian ordinal); decided after evaluation (feature 11).
