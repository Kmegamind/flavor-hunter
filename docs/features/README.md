# Feature PRDs

One file per feature. They expand [`../PRD.md`](../PRD.md) §5 and must stay consistent with its product rules (§6),
NFRs (§7), data requirements (§8) and metrics (§9), and with every decision in [`../decisions.md`](../decisions.md).
Looks and motion are decided in `DESIGN.md`, not here; these files say **what** must happen.

Status: **approved** (2026-12-17). The owner accepted every proposed default in the question table at the end of this file; the defaults are now decisions, except the rows marked **Superseded**, where a later decision (named in the row) wins.

## Index

| # | Feature | v1 status | User stories | Acceptance criteria |
|---|---|---|---:|---:|
| 01 | [Onboarding](01-onboarding.md): sign-in hand-off, home (country), top 3 dishes, no-gos, heat, 10-card stack, reveal | Build | 6 | 25 |
| 02 | [Today](02-today.md): hunger level, 6 slots split Cook at home (up to 3) / Eat out (the rest), Taste of home, Why this, swaps, Eat this | Build (restaurant layer deferred) | 8 | 40 (+ 1 retired) |
| 03 | [Swipe](03-swipe.md): Crave / Would order / Wouldn't order / No impression, card stack, recap, Picks Refreshed | Build | 7 | 30 (+ 2 retired) |
| 04 | [Feedback](04-feedback.md): "How was it?" on the shared scale (Crave / Would order / Wouldn't order), reason chips, card feedback | Build | 4 | 13 (+ 3 retired) |
| 05 | [My Taste](05-my-taste.md): identity card, level, taste profile tags, food rules, My dishes lists with undo, settings | Build | 6 | 20 (+ 10 retired) |
| 06 | [Passport](06-passport.md): stamps from Eat this, counted by place | Build | 4 | 18 |
| 07 | [Dietary rules and safety](07-dietary-safety.md): 13 rules, unknown hidden, heat, numbing, skips | Build (must) | 5 | 26 |
| 08 | [AI features](08-ai.md): dish lookup, Why this, recipes, card back with My version, enrichment (server-side) | Build | 5 | 26 |
| 09 | [Account and privacy](09-account-privacy.md): email + Google sign-in, Start over, delete account | Build | 5 | 17 |
| 10 | [Group recommendations](10-group.md) | Specify only (next round) | 5 | 17 |
| 11 | [Data and model](11-data-model.md): pipeline, quality gates, dietary completeness, 17-dim validation, model comparison, rating tool, frozen taste-model field list | Build | 5 | 46 (+ 1 retired) |
| 12 | [Taste model](12-taste-model.md): answer scale, profile state, familiarity, card stack, scoring, Today slots, tags, constants | Build | 4 | 30 |

Counts are maintained by hand; recount when a file changes.

## Conventions

- **Acceptance criteria** are numbered `AC-NN-XX` and written Given / When / Then. Each becomes one or more GitHub issues.
  Dietary-safety criteria are marked **[safety]**; they need an automated test before the issue can close.
- **Interview evidence** is cited as participant labels only (P1–P7), with short anonymised quotes. Transcripts are
  not in this repository.
- **Prototype screenshots** live in [`../design/reference/light/`](../design/reference/light/) (dark versions alongside).
  They are the reference for content, order and states, not for styling. Audit row IDs (e.g. `T7`, `D2`) refer to
  [`../design/prototype-audit.md`](../design/prototype-audit.md).
- **design.md** means the old design spec v2.1 (kept outside the repo); section numbers are cited for traceability.
- **On-screen copy** in quotes is the intended wording; DESIGN.md may adjust tone but not meaning.

## Metric IDs (PRD §9)

PRD §9 has no IDs; these short IDs are used in every "Analytics events" section. No numeric targets in v1: events are
recorded for review and for model evaluation.

| ID | PRD §9 metric |
|---|---|
| M1 | Time from opening Today to tapping Eat this |
| M2 | Share of Today sessions that end in Eat this |
| M3 | Taste of home pick chosen vs other picks |
| M4 | Swap use per session |
| M5 | Swipe batch completion (reaching the recap) |
| M6 | Today acceptance before vs after the first completed batch |
| M7 | Feedback response rate and reason-chip use |
| M8 | Not for me undo rate |
| M9 | Onboarding completion and duration |

## Event envelope (all features)

Every product event is one row in `app_events`: `event_id`, `user_id`, `event_name`, `props` (jsonb), `client_ts`,
`server_ts`, `session_id` (new after 30 min idle), `app_version`, `engine_version`. Events are written from the
server or via an authenticated insert under RLS (see [09](09-account-privacy.md)). Feature files list only
`event_name` and the feature-specific `props`. Dish references always use `dish_id`, never the name.

## Owner questions (all files)

Each question also appears, with its reasoning, in the named file. Defaults apply until the owner answers.

| # | Question | Proposed default | File |
|---|---|---|---|
| Q1 | Right-swipe label: "Like" (prototype) or "Want to try" (design.md, PRD)? | **Superseded** 2026-12-23 (decisions.md, shared answer scale): right swipe is ♥ Would order | 03 |
| Q2 | Ledger lists: Loved / Liked / Curious / Not for me (prototype) or Loved / Want to try / Not for me (design.md)? | **Superseded** 2026-12-23 (decisions.md, My dishes): Liked (★ = Crave) / Want to eat / Not for me; "Save to Want to eat" | 05 |
| Q3 | Heat: 5 levels + Numbing (prototype) or 4 levels (design.md)? | **Prototype**: Not spicy, Mild, Medium, Hot, Extra hot + No numbing / A little / Bring the tingle | 01, 07 |
| Q4 | Keep "Easy to find / Findable / Harder to find" on Eat out cards? | **Keep**; hidden for a dish without the dish-level field (`eat_out_us`, from the relabel, AC-11-52) | 02, 11 |
| Q5 | Tolerance bands (coded but not mounted in the prototype) | **Superseded** 2026-12-23 (decisions.md): tolerance bands are retired; no layer-1 display (05, 12 AC-12-03) | 05 |
| Q6 | Passport outline stamps: for Curious (prototype) or Want to try (design.md)? | **Want to try** (follows Q2); the list is named Want to eat since 2026-12-23 | 06 |
| Q7 | Identity tags: LLM-generated (design.md §9.2) or a fixed phrase per flavour (prototype)? | **Superseded** 2026-12-23 (decisions.md): taste-profile tags from fixed naming rules (12, AC-12-19, Appendix A), no AI call | 05, 08 |
| Q8 | Level basis: countries and regions (design.md) or stamped countries 0/2/4/7/11/16 (prototype)? | **Prototype** thresholds on stamped places | 06 |
| Q9 | Dishes marked `omit_on_request` (LLM-drafted, not verified) | Shown with an "Ask for it without …" note for **vegetarian, vegan, no pork** only; **hidden** for the 9 allergens and halal | 07 |
| Q10 | Shellfish / egg / soy before labelling: all `unknown` (decisions) or read from ingredients (prototype)? | Ingredient evidence may set **`not_compatible` only**; everything else stays `unknown` (hidden) | 07, 11 |
| Q11 | The legacy `fish_status` covers fish **and** shellfish | Keep using it for the fish rule (over-strict but safe) until relabelled | 07, 11 |
| Q12 | Heat: hard ceiling (prototype) or only a wide starting band (design.md §13)? | **Superseded** 2026-12-24 (decisions.md): the heat setting is a hard user rule and the learned ceiling applies inside it (07 AC-07-25, 12 AC-12-28); no seeded band; the Too mild chip is retired (04) | 07 |
| Q13 | Numbing has no catalog dimension | Pipeline derives a 0/1/2 numbing level from ingredients (Sichuan pepper, timur, sansho…) | 07, 11 |
| Q14 | Free-text "Skip" ingredients (prototype only) | **Keep** as flexible no-gos: non-optional match hides the dish, optional match shows "Skip the …" | 01, 07 |
| Q15 | Favourites: grid of 12 (design.md §13) or search + AI lookup, exactly 3 (prototype)? | **Prototype**: search + AI lookup, Continue at 3 | 01 |
| Q16 | Is there an opt-in to see dishes with unknown composition? | **No** opt-in in v1 | 07 |
| Q17 | "How was it?" timing (PRD open question 1) | Decided 2026-12-19: no automatic prompt and no notifications; asked from Recently eaten on My Taste | 04 |
| Q18 | Want to eat dishes eaten outside the app (PRD open question 2; the list was named Want to try) | Add **Eat this** on Want to eat rows (still the only logging action) | 05, 06 |
| Q19 | What does "Start over" erase? | Taste answers, signals, My dishes lists, Passport, rules; keeps the account | 09 |
| Q20 | Sign in before or after onboarding? | **Before** (cover → sign in → onboarding) | 01, 09 |
| Q21 | Can `seasonal` dishes be Today picks? | **No**. Superseded in part 2026-12-24 (decisions.md): Hungry and Starving use `meal_eligible`, not only `main`; Peckish allows `main`, `snack` and `small plate` (02, AC-02-05) | 02 |
| Q22 | Place names: which list? | ISO 3166 English short names, with the overrides in `data/seed/places/place_overrides.csv` | 06 |
| Q23 | Popular baseline and minimum useful improvement for the model decision | **Superseded** 2026-12-23 (decisions.md, shared answer scale): leave-one-user-out Crave rate (11, AC-11-24); MUI = 0.05 NDCG@6; fixed before unblinding | 11 |
| Q24 | Group members without an account? | Not in the next round's first build: every member signs in | 10 |
| Q25 | My rules lets users change heat and numbing, which PRD §6 rule 3 seems to forbid ("no controls") | Rules are **settings, not profile edits**; PRD wording to be clarified | 05 |
| Q26 | May the pipeline imply statuses from definitions (vegan `compatible` ⇒ egg, dairy, shellfish `compatible`; vegetarian or legacy fish `compatible` ⇒ shellfish `compatible`)? | **Yes**, recorded as `implied` | 07, 11 |
