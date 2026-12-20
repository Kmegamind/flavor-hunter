# How to build the first-batch ranking in this stack: a technical design study

Date: 2026-12-20 · Status: **research and proposal; nothing here is decided until the owner signs it in
`docs/decisions.md`** · Round 2 of `docs/research/2026-12-20-recommendation-rules.md` (round 1) · Serves: PRD §6,
AC-02-04, AC-02-11, AC-02-18 to AC-02-20, AC-03-03, AC-08-11, AC-08-13, AC-11-19, AC-11-23 to AC-11-28 · No code
change, live database or LLM call was used. Numbers in §0.2 come from a scratch simulation on the git-ignored
`data/staging/` catalog build of 2026-12-20 (method in Appendix A); they are descriptive, not a sample, so no CI.

## Summary

- **What 3 favourites + home tell the current engine:** a lot about the sweet spot, little about the ranking. The profile is 90 % favourites, 10 % region prior (weights 3+3+3 vs 1).
- **The first six are nearly a coin toss.** The fit gap between the 1st and 6th main is 0.012 (median), below the 0.02 seeded jitter. About 50 mains sit within 0.02 of the 6th. Swapping one favourite keeps a median 9 % of the top six (Jaccard).
- **Unfamiliar is the default today.** With 3 home favourites, a median 0 of the top six by fit come from the home cuisine (mean 14 %), before the Taste of home slot. The six span 5 cuisine regions.
- **So a portfolio is almost free.** Forcing 2 of 6 slots to the user's known cuisines costs a median 0.009 fit, less than the jitter. Allowing well-known dishes (top third by Wikidata fame within their own region) costs nothing measurable.
- **Cuisine closeness from flavour vectors is weak.** Region centroids sit 0.037 apart (median nearest), while dishes sit 0.107 from their own centroid. Do not infer "this cuisine is like yours" from flavour means.
- **Bridge dishes exist, but shared ingredients are rare.** A cross-region nearest neighbour sits a median 0.037 from the nearest favourite. Only 9 % of nearest cross-region pairs share a prominent ingredient by exact string. Reasons must use verified facts only.
- **Design:** one pure re-ranker after `eligible()`, with uncertainty-widened candidates, typed slots (home, familiar, bridge, top), greedy fill with an MMR-style redundancy term, and a seeded tie-break. Every slot falls back to the plain top score.
- **Log now, explore later:** add `slot_kind` and the seed to `picks_shown`. The seed is random and unlogged today, so batches logged that way could never be evaluated off-policy. A pure ranker plus a logged seed makes propensities computable.
- **Evaluation:** rules are checked exactly on a synthetic replay (34 rule personas × onboarding draws). Familiarity is validated against the rating study's "Haven't had it" answers (AUC with a CI). With 20 raters, only differences of about 0.06 to 0.13 NDCG are detectable.
- **Build first (all S–M, no eligibility change):** logging → familiarity → portfolio + replay → bridge + reason oracle. The challenge level, openness, the stretch slot and the ordinal model come later.

## 0. Where the engine is today

### 0.1 The code path

```
onboarding (homes, 3 favourites, rules, heat)                 catalog marts (dbt) → public.dishes, dish_dietary,
        │                                                      dish_ingredients, dish_external_refs, region_priors
        ▼                                                                      │
buildProfile()  profile/profile.ts  ◄── region_priors (mean, sd per region × dim) ┘
  sweet spot per dim = weighted mean: prior ×1, heat seed ×2 (chili only), each favourite ×3, signals ×1 (swipe ×0.5)
        │  taste_profile_snapshots
        ▼
rankToday()  today/rank-today.ts   (pure; seed = crypto random per request, server/today/picks.ts)
  1 eligible()  ← the dietary safety core (eligibility/eligibility.ts), hard filter
  2 meal roles by hunger
  3 score = tasteFit + 0.3·richness bias + Peckish bonus − 0.3 favourite concept + 0.02·jitter(seed, dish)
  4 no repeats   5 Taste of home reserved first   6 alternate Cook / Eat, no concept twice
        │
        ▼
today_sessions.picks (slot, segment, dish_id, tag)  +  app_events "picks_shown" (dish_ids, tags; no seed)
```

Swipe (`swipe/batch.ts`) does not use taste fit: 10 eligible unseen cards spread across countries, `isGated` hidden
until 3 Curious swipes. `engine_config` (one active JSON row, parsed by `profile/config.ts`) holds the version, the
15 weighted dimensions, the coarse bins and the profile constants. `TODAY_CONSTANTS` are still in code.

### 0.2 What the data say about the first batch (scratch simulation, Appendix A)

Setup: 36 cuisine regions × 40 random onboarding draws, mains only, Hungry, no dietary rules, heat Medium, the
buildProfile weights above, the 15 weighted dimensions with coarse bins. "Known" cuisines = the home region plus the
favourites' regions.

| Quantity | Median (p10–p90) | Reading |
|---|---|---|
| Fit of 1st minus fit of 6th pick | 0.012 (0.006–0.021) | Smaller than the 0.02 jitter: the seed, not the taste, picks the six |
| Mains within 0.02 of the 6th pick | 50 (32–71) | The real candidate set is about 50 dishes, not 6 |
| Mains within 0.05 of the 6th pick | 304 (200–423) | |
| Top-6 overlap after swapping one favourite (Jaccard) | 0.09 (0.00–0.50) | Very unstable: one favourite changes almost the whole list |
| Share of top six from the home cuisine (3 home favourites) | 0.00 (0.00–0.33); mean 0.14 | Before the Taste of home slot |
| Cuisine regions among the top six | 5 (4–6) | |
| Share of top six from known cuisines (2 home + 1 other favourite) | 0.17 (0.00–0.33) | |
| Gated mains in the top six | 0 (0–1); mean 0.21 | About 1 first batch in 5 has one (Today ignores `gated`) |
| Fit cost of filling 2 slots from known cuisines | 0.009 (−0.004–0.027) | Below the jitter amplitude |
| Fit cost of filling 2 slots from known cuisines **or** the top third by fame within their region | −0.001 (−0.009–0.003) | No measurable cost |
| Known-cuisine mains within 0.05 of the 6th pick | 15 (6–31) | Enough to fill 2 familiar slots in almost every case |
| Distance from the nearest favourite to the best other-cuisine dish (bridge) | 0.037 (0.023–0.052) | Fit to the favourite about 0.96 |
| Region centroid to its nearest other centroid | 0.037 (0.028–0.047) | vs 0.107 median distance of a dish to its own centroid |
| Cross-region nearest neighbour closer than the same-region one | 67 % of mains | Flavour vectors do not separate cuisines |
| Cross-region nearest neighbours sharing a prominent body/base ingredient (exact string) | 9 % (random pair: 1 %) | Lower bound; `ingredient_norm` and the lexicon would raise it |

Answer to the owner's question, in one line: **3 favourites + home fix a sweet spot, but they cannot tell apart the
~50 dishes that fit it equally well. Familiarity and safety can choose among those 50 at almost no cost in fit.**

## 1. Representing taste with uncertainty

### 1.1 What the current profile already is

`buildProfile` is a precision-weighted mean in disguise. The sweet spot after onboarding is
`(1·prior + 3·f1 + 3·f2 + 3·f3) / 10` per dimension (chili heat: `(2·seed + 9·mean(f)) / 11`). That is the posterior
mean of a normal–normal model with a prior worth 1 pseudo-observation and favourites worth 3 each
([Murphy 2007](https://cs.ubc.ca/~murphyk/Papers/bayesGauss.pdf): "the precision of the posterior is the precision of
the prior plus one contribution of data precision for each observed data point"; the mean is a convex combination,
"called shrinkage"). What is missing is the **posterior spread**. `confidence` counts in-app signals only, by design
(AC-05-12), so it says "still learning" but cannot drive ranking.

### 1.2 Proposal: carry a posterior SD per dimension and use it to widen the candidate set

Per weighted dimension *k*, with region prior `N(m0, s0²)` from `region_priors` and favourites as observations with
within-person spread `σf` (a constant in `engine_config`, tuned on development users only):

```
precision_k = 1/s0_k² + n_fav/σf²            # + signals with their weights later
mean_k      = (m0_k/s0_k² + Σ x_fk/σf²) / precision_k
sd_k        = sqrt(1 / precision_k)
```

Then, instead of ranking six dishes by a point fit, rank a **candidate band**:

```
fit(d)      = weighted mean_k (1 − |d_k − mean_k|)              # unchanged tasteFit
fit_sd(u)   = sqrt(Σ_k w_k² sd_k²) / Σ_k w_k                     # one number per user and snapshot
band(u)     = { d eligible : fit(d) ≥ fit(6th best) − z · fit_sd(u) }    # z in engine_config
```

The band is wide for a new user and narrows as signals arrive. Portfolio rules (§4) choose within the band.
Outside it, the plain score order holds. This makes explicit what the 0.02 jitter does today by accident (§0.2). It
also gives "uncertainty should widen candidate sets" a parameter that can be tuned and tested.

Why not a full Bayesian or ordinal model now: with zero users there is nothing to fit `σf`, cut points or slopes on.
The **ordinal step** comes after the rating study: an ordered logit of the answer (Not for me < Fine < Loved) on
`fit` with pooled cut points (3 parameters). It turns fit into `P(not "Not for me")`, which is the quantity the first
batch should maximise. It is fitted on development raters only (plan §4) and reported as exploratory.

**Shrinkage to region priors already exists** (`region_priors` has region → parent → global fallback,
`prior_level`). Keep it. Do not raise the prior weight to "trust home more": the simulation shows home dishes are
rare in the fit top six even when all three favourites are from home. The fix is a slot, not a heavier prior.

**Effort:** S for `fit_sd` and the band (pure engine, `engine_config` keys); M if `sd_k` is stored in
`taste_profile_snapshots` (a jsonb shape change only, no migration if kept inside the existing snapshot column;
otherwise a migration).

## 2. "Familiar" vs "unfamiliar" without travel data

We do not know where a user has eaten. We know three things. Each is computed the same way for every user and
every place, so no place is special-cased (PRD §6.8).

### 2.1 Signals and where they live

| Signal | Definition | Source in repo | Notes |
|---|---|---|---|
| Home cuisine | `dish.region` ∈ regions of `user_homes` (via `dim_place.cuisine_region`) | `homeMatcher()` already does country + region fallback | Same as AC-02-11 |
| Favourite cuisine | `dish.region` ∈ regions of the 3 favourites | `user_favourites` → `dishes.region`; a custom favourite → `custom_dishes.country_code` → `places` → region | A custom favourite is still evidence of exposure |
| Fame within region | percentile of `dish_external_refs.wd_sitelinks` among dishes of the same region; unmatched = lowest | dbt mart, one new column | Round 1: coverage 22–81 % by region; within-region ranks remove the 4-vs-27 median gap |
| Later: eaten | `meal_logs`, Loved, Eat this; Swipe "Want to try" is interest, not exposure | existing tables | Replaces the proxies as soon as it exists |

```
familiarity(u, d) = max( 1.0 if home(d),
                         0.8 if favourite_region(d),
                         0.6 if fame_pct(d) ≥ 2/3,       # "you have probably seen it"
                         0.0 otherwise )
```

The levels are ordinal labels for slot eligibility, not weights added to the score. Fame enters **only** here and
only in the first session (coordinator proposal). It never enters `score`.

### 2.2 Cuisine similarity: do not use flavour centroids

The tempting third signal, "cuisines close to yours", is weak in our data. Region flavour centroids are closer to each
other (median 0.037) than a typical dish is to its own centroid (0.107). For 67 % of mains the nearest dish in
flavour space is from another region. A centroid-similarity rule would call almost every cuisine "close".

If cuisine similarity is wanted later, compute it from **ingredients**, not flavour means: per region, a distribution
over `dish_ingredients.ingredient_norm` (prominence-weighted), compared with 1 − Jensen–Shannon divergence as in
[Sajadmanesh et al. 2017](https://ar5iv.labs.arxiv.org/html/1610.08469), who found that cuisines cluster by
geography and by migration and colonial history. It would be a dbt mart `region_similarity(region_a, region_b, sim)`,
computed by one formula for all pairs. Default: **not built** until §7.2 shows that the simpler signals miss.

### 2.3 Optional onboarding step "tap the dishes you've had"

Technically small: a new user table `user_exposures(user_id, dish_id, created_at, undone_at)`. It feeds familiarity
only, never `user_signals`, because having eaten a dish is not liking it. It needs an RLS migration and a Start-over
rule. **Flag:** `docs/features/01-onboarding.md` lists "a grid of 12 iconic dishes" as out of scope, so this is a PRD
change for the owner. Picking "8 well-known dishes" per user also raises an §6.8 question: well known to whom? The
within-region fame percentile answers it uniformly. Default: not added (coordinator's default), revisit with §7.2 data.

## 3. Bridge-dish selection

Goal: one dish from a cuisine the user has not shown, very close to one favourite, with a reason that is true.

### 3.1 Algorithm

```
bridge(u):
  for f in favourites (catalog or custom vector), in onboarding order:
    C_f = { d in band(u) : familiarity(u,d) == 0,           # new cuisine
                           challenge(d) ≤ 1,                 # when the level exists (§5); until then not gated
                           dist(d, f) ≤ τ,                   # τ in engine_config; start 0.05
                           concept(d) ∉ used }
    facts(d, f) = shared_facts(d, f)                         # §3.2; must be non-empty
    keep d in C_f only if facts(d, f) ≠ ∅
  pick argmax over ∪ C_f of  fit(d) − μ · dist(d, f)        # ties: seeded unit, then dish_id
  return (d, f, facts) or null                              # null → slot falls back to plain top
dist(a, b) = mean over weighted dims of |rank_value(a_k) − rank_value(b_k)|   # = 1 − tasteFit with b as sweet spot
```

At 2,237 dishes, brute force in TypeScript is about 2,237 × 3 distance computations per request, far below a
millisecond budget. pgvector is not needed. If a database-side search is ever wanted, pgvector supports an L1 operator
(`<+>`) and "by default performs exact nearest neighbor search, which provides perfect recall"
([pgvector README](https://github.com/pgvector/pgvector)). Exact search avoids an approximate index changing results
between runs. The coarse bins of hardness and elasticity are not native to pgvector, so the engine function stays the
single definition.

### 3.2 Making the reason true by construction

The reason may only state facts the server computed and an independent test re-checks:

| Fact kind | True when | Example wording (food-writer, no numbers) |
|---|---|---|
| Shared ingredient | the same `ingredient_norm` (after lexicon synonyms) is in body or base, prominence ≥ 0.5, in both dishes | "Like your {favourite}, it's built on {ingredient}." |
| Shared lean | both dishes ≥ `LEAN_MIN` (0.6) on the same weighted dimension with a `FLAVOR_WORDS` entry | "If you love the {flavor} in {favourite}, this is its cousin." |
| Shared texture | both ≥ `TEXTURE_MIN` on the same `TEXTURE_WORDS` dimension | "Same {texture} bite as your {favourite}." |

Exact-string ingredient sharing covers only 9 % of nearest cross-region pairs, so the shared-lean and
shared-texture facts carry most bridges. This extends `reasonLink()` (`templates/why-this.ts`) with a
`{ kind: "bridge", dishName, fact }` variant. The AI reason (08) receives only these facts, as it does now. Spotify's
BaRT explores and exploits over recommendations that each carry an explanation
([McInerney et al. 2018](https://static1.squarespace.com/static/5ae0d0b48ab7227d232c2bea/t/5ba85dac7817f764cdda68f4/1537760712983/bart_recsys.pdf)).
Here the explanation gates the choice: no verifiable fact, no bridge.

Test: for every bridge pick in the replay (§7), an oracle written from this table recomputes the fact from the two
dishes' raw data and fails on any mismatch. Target: 0 false facts (a rule, so exactly 0).

AC-08-13 says a still-learning user gets no flavour lean. A bridge fact is about **the favourite the user named**,
not an inferred lean, so it is allowed. The owner should confirm this reading.

## 4. First-batch portfolio as constrained re-ranking

### 4.1 Frameworks that fit, and why greedy is enough

- **MMR** picks each next item by relevance minus similarity to items already chosen, with one weight λ
  ([Carbonell and Goldstein 1998](https://www.cs.cmu.edu/~jgc/publication/MMR_DiversityBased_Reranking_SIGIR_1998.pdf)).
- **xQuAD** scores `(1 − λ)·P(d|q) + λ·P(d, S̄|q)`: relevance plus coverage of explicit aspects not yet covered,
  chosen greedily ([Santos et al. 2010](https://archives.iw3c2.org/www2010/proceedings/www/p881.pdf)). With binary
  coverage, an aspect stops earning credit once one chosen item covers it, so the method "makes minimal changes to the
  list" ([Abdollahpouri et al. 2019](https://ar5iv.labs.arxiv.org/html/1901.07555), who used it against popularity
  bias with a per-user weight `P(c|u)`).
- **Calibration** greedily maximises `(1 − λ)·s(I) − λ·KL(p ‖ q̃(I))` so that the list's mix matches the user's own
  mix. The greedy solution is (1 − 1/e)-optimal through a submodular surrogate
  ([Steck 2018](https://salanghei.github.io/download/paper/CalibratedRecommendations.pdf)).

For a 6-item list with hard quotas, **binary xQuAD with fixed aspect weights is the same as slot quotas**. Our aspects
are explicit: home, familiar, new-but-close (bridge), anything. Calibration needs a user mix `p` we do not have in
session 1. It becomes useful later, with `p` taken from the user's Loved and Eat this history over cuisine regions.
That is the "taste-led calibration" step, not part of the first batch.

### 4.2 Algorithm (one function; replaces steps 5–6 of `rankToday` only when `isFirstSession`)

```
portfolio(u, pool, seed):                        # pool = eligible, role-allowed, scored, no-repeat (steps 1–4 unchanged)
  B = band(u) ∩ pool                              # §1.2
  slots = config.firstBatchSlots                  # default [home, familiar, familiar, bridge, top, top]
  S = []
  for kind in slots:                              # fixed order; deterministic
    cand = { d ∈ (B if kind ≠ top else pool) : qualifies(kind, d), concept(d) ∉ S, challenge_ok(kind, d, S) }
    if kind == home:  use rankToday's existing home choice (AC-02-11), unchanged
    d* = argmax_{d ∈ cand}  score(d) − λ · max_{s ∈ S} sim(d, s) + ε · seeded_unit(seed, d)
    if d* is null: d* = argmax over pool of the same objective with kind = top    # every slot has a fallback
    S.append((d*, kind))
  assign S to Cook / Eat:  home keeps its segment; then the others in S order, alternating,
                           each to the segment where its segment score is higher if that segment still has room
  return S with slot_kind per pick
qualifies(familiar, d) = familiarity(u,d) ≥ 0.6
qualifies(bridge, d)   = d is the result of bridge(u) (§3)
sim(d, s) = 1 − dist(d, s)  plus 1 if same region          # MMR redundancy: avoids two near-identical picks
```

Properties to keep, each with a test:

1. **Safety first:** the portfolio sees only the pool after `eligible()`. It cannot add a dish. The synthetic-user
   suite (`safety/synthetic-users.test.ts`) must run unchanged over the new path.
2. **Taste of home unchanged:** the home slot uses the existing reservation code. AC-02-11 and AC-02-12 tests pass
   as they are. The coordinator's "1–2 home" becomes `firstBatchSlots` containing `home` once, plus `familiar`, which a
   home dish also qualifies for.
3. **Determinism:** same inputs and seed give the same six. Order of slots is fixed; ties use the existing
   `seededUnit`, then `dishId`. ε is the jitter (0.02), now only a tie-break inside the band.
4. **Graceful fallback:** if any slot type is empty (strict rules, a tiny home cuisine), it becomes `top`. The
   `complete` and `nEligible` semantics do not change.
5. **When it applies:** "first session" = no applied Swipe batch, no Eat this, no feedback (the same test as
   `isStillLearning`). After that, the plain ranking returns with the challenge penalty (§5) and, later, calibration.
6. **Config, not code:** slot list, λ, z, τ, μ and `isFirstSession` thresholds go into `engine_config` with a version
   bump. Today `TODAY_CONSTANTS` are in code; moving the new ones to config is part of this change.

**Effort:** M (engine function, config keys, about 15 unit tests, replay checks). No migration. No eligibility change.

## 5. Challenge-level integration

Round 1 recommends a place-free 0–3 challenge level with a penalty that fades with learned openness. The technical
shape:

```
openness(u) ~ Beta(a0 + accepts, b0 + rejects)        # a0, b0 in engine_config; cautious prior, e.g. mean 0.25
  accepts = Curious swipes + Want to try / Eat this on level ≥ 1 dishes          (undone rows excluded)
  rejects = Nope / Not for me on level ≥ 1 dishes
penalty(u, d) = w0 · (1 − E[openness]) · level(d) / 3   # 0 for the home slot
caps: first session → level ≤ 1 in every slot except home
      later        → ≤ 1 dish with level ≥ 2 per set, never slot 1; level 3 locked until unlock, then ≤ 1 per 3 local days
```

**State.** Nothing new is stored. Openness is a pure function over `swipe_actions` and `user_signals`, rebuilt like the
profile, so undo stays exact (AC-04-15). The 3-day level-3 cap reads `today_sessions.picks` for the last 3 local days,
which the no-repeat rule already loads for one day. `w0`, `a0`, `b0` and the caps live in `engine_config`. The catalog
needs one column, `dishes.challenge_level` (+ `_source`, `_version`), via dbt and a migration: a **live-database PR**
that the owner merges.

**Safety-core flag.** The challenge level must **not** go into `eligible()`. That function is the dietary safety core
with the 8,192-rule-set exhaustive test. Its contract is "dietary rules are never broken". The challenge level is a
ranking guardrail with an unlock. Put a shared helper `challengeAllowed(level, openness, context)` in
`engine/today/` and call it from `rankToday`, `swapOptions` ("Something new" must respect the lock) and `buildBatch`.
`buildBatch` already filters `isGated` outside `eligible()`, so the pattern exists. If anyone proposes to put it in
`eligibility.ts`, that is an own-PR eligibility-core change.

**Effort:** M (label run and spot check are the long part; engine term S).

## 6. Exploration later: what to log now so it can be evaluated

### 6.1 Why logging must come first

Off-policy evaluation needs the logging policy to give non-zero probability to anything the new policy could show:
"unbiased off-policy evaluation is impossible" otherwise
([Swaminathan et al. 2017, Assumption 2](https://arxiv.org/abs/1605.04812v3)). The replay method of
[Li et al. 2011](https://ar5iv.labs.arxiv.org/html/1003.5956) keeps a logged event only when the new policy would have
chosen the same arm. It assumes uniform random logging and notes that other randomised policies need rejection
sampling, at a cost in data. Standard bandit logs carry (context, action, cost, **probability**)
([Vowpal Wabbit logged CB example](https://www.github.com/VowpalWabbit/vowpal_wabbit/wiki/Logged-Contextual-Bandit-Example)).
The Open Bandit Dataset publishes "the true propensity scores" alongside the logs, and its pipeline implements replay,
IPW, self-normalised IPW and doubly robust estimators ([Open Bandit Pipeline docs](https://zr-obp.readthedocs.io/),
[Saito et al.](https://arxiv.org/abs/2008.07146v4)).

Our ranker is pure and the only randomness is the seed. The seed is drawn with `crypto.getRandomValues` in
`server/today/picks.ts` but **not logged**. If it were logged with the inputs, the probability that a dish lands in a
slot could be estimated afterwards by re-running `rankToday` over many seeds (Monte Carlo propensity). Without the
seed even that is lost.

### 6.2 Minimal schema (no new table needed at first)

Add to each element of `today_sessions.picks` and to the `picks_shown` props:

| Field | Type | Meaning |
|---|---|---|
| `slot_kind` | `home` / `familiar` / `bridge` / `top` / `stretch` | Which rule filled the slot |
| `band_size` | int | Candidates in the band when the slot was filled |
| `propensity` | float or null | Exact probability for a randomised slot (stretch); null for deterministic ones |
| `seed` (once per session) | uint32 | Lets an analyst recompute Monte Carlo propensities |
| `snapshot_id` (once per session) | uuid | The `taste_profile_snapshots` row used (AC-04-12 already freezes it) |

Store these in **`app_events`** too, not only `today_sessions`. `today_sessions` is deleted on Start over
(`reset=delete`), while `app_events` is kept (`reset=keep`). `picks` is jsonb with only an array-length check, so the
first step needs no migration. Outcomes are joined, not duplicated: Eat this (`meal_logs`), swaps, `card_signal`,
feedback. A dbt model `fct_pick_exposure` flattens events into one row per (session, slot) for analysis.

### 6.3 The stretch slot (stage 1, about 30 users)

[Chapelle and Li 2011](https://papers.nips.cc/paper/2011/hash/e53a0a2978c28872a4505bdb51db06dc-Abstract.html) found
Thompson sampling simple and competitive. Thompson sampling's propensity has no closed form, so for logging,
prefer a slot that draws **uniformly from the top M of the stretch candidates** (or ε-mixes Thompson with uniform).
Then `propensity = 1/M` exactly. Posterior state per user is the openness Beta (§5) plus per-level acceptance counts,
both derived from logs. **Effort:** M–L.

## 7. Offline evaluation

### 7.1 Synthetic replay (deterministic, runs in CI)

The 34 synthetic users (`safety/test-fixtures.ts`) are **rule personas**: 13 single rules, all 13, 11 typical pairs and
9 heat, numbing, skip and Not-for-me cases. Only 2 have a favourite. For first-batch checks, cross them with onboarding
draws from the exported catalog (`npm run test:catalog`): each persona × 36 home regions × 10 seeded favourite triples
(5 with 3 from home, 5 with 2 from home + 1 elsewhere) = 12,240 first batches. Write the criteria before running:

| # | Check | Pass only if |
|---|---|---|
| F1 | Dietary violations (existing oracle) | exactly 0 |
| F2 | Taste of home kept when an eligible home dish exists | 100 % |
| F3 | Level ≥ 2 outside the home slot in a first batch (once the level exists; until then `gated`) | exactly 0 |
| F4 | ≥ 2 of 6 picks with familiarity ≥ 0.6, among batches where ≥ 2 such eligible dishes exist | ≥ 99 % |
| F5 | Mean fit loss vs the plain top six | ≤ 0.02 (the jitter amplitude); the simulation predicts about 0.01 |
| F6 | Bridge facts re-checked by the oracle | 0 false facts; share of batches with a bridge reported |
| F7 | Culture coverage (round 1 E3) | no region below 0.5 × its eligible share where it was above under the plain ranker |
| F8 | Determinism | identical output for identical input and seed, 100 % |
| F9 | Stability (Jaccard after swapping one favourite) | reported only; expected to rise from 0.09 because slots anchor the list |

### 7.2 Human data: what about 20 raters can and cannot show

The rating study already records, per rater, about 30 dishes in three strata (home, widely known, random), each
answered Loved / Fine / Not for me / **Haven't had it**, with would-try for uneaten dishes (plan §3.1).

- **Familiarity validation (most useful).** "Haven't had it" is ground truth for exposure. Score each rated dish with
  `familiarity(u, d)` and compute the AUC for predicting *eaten*, with a user-level bootstrap CI. About 600 answers
  give a usable CI even with 20 raters. Pre-written rule: keep the familiar slots if the AUC 95 % CI lower bound is
  > 0.60. Add fame to familiarity only if AUC(home + favourite + fame) − AUC(home + favourite) has a CI lower bound > 0.
  Add the onboarding "tap what you've had" step only if the first fails.
- **Portfolio vs plain ranking.** Applied as a re-ranker to each rater's rated pool, compare NDCG@6 and would-try
  NDCG@6, paired by user, exploratory (plan §11), added before the freeze or reported as exploratory.
- **Power.** For a paired per-user difference with SD σ and n users, the minimum detectable difference at 80 % power
  and α = 0.05 is about `2.8 σ / √n`. With n = 20: σ = 0.10 → 0.063, σ = 0.15 → 0.094, σ = 0.20 → 0.125. The plan's
  own simulation (§6) gives the same picture: "inconclusive" is the likely verdict for an effect at the MUI. So the
  portfolio must be justified by F1–F8 (rules) and the familiarity AUC, with NDCG used only as a no-harm check:
  CI lower bound > −0.05, as in round 1 E4–E5.

## 8. Effort and build order

| # | Piece | Size | Touches | Depends on |
|---|---|---|---|---|
| 1 | Log `seed`, `snapshot_id`, `slot_kind` in `picks_shown` and `today_sessions.picks` | S | `server/today/picks.ts` | — |
| 2 | Familiarity: known regions (homes + favourites, custom via country) + within-region fame percentile column | S–M | engine helper; dbt mart + migration (live-DB PR) for the fame column | — |
| 3 | Portfolio re-ranker + `engine_config` keys + replay F1–F9 | M | `today/rank-today.ts`, `profile/config.ts`, safety fixtures | 1, 2 |
| 4 | Bridge selection + bridge reason facts + fact oracle | M | `today/`, `templates/why-this.ts` | 3 |
| 5 | Posterior SD and the uncertainty band | S (M if stored) | `profile/profile.ts`, snapshot | 3 |
| 6 | Challenge level column + label run + `challengeAllowed` + openness Beta | M | dbt, migration (live-DB PR), `today/`, `swipe/batch.ts`, `swaps.ts` | round 1 decision |
| 7 | `fct_pick_exposure` dbt model | S | `pipeline/dbt` | 1 |
| 8 | Stretch slot with exact propensity | M–L | `today/`, logging | 1, 6, about 30 users |
| 9 | Ordinal calibration of fit → P(not "Not for me") | M | `analysis/`, `engine_config` | rating study |
| 10 | Ingredient-based cuisine similarity mart | M | dbt | only if §7.2 says familiarity misses |

**Build 1 first:** logs cannot be backfilled, and every later piece is evaluated on them. Then 2 → 3 → 4, which
answer the owner's question. None of 1–5 touches `eligible()`. 2 and 6 need a migration, so each is a live-database
PR the owner merges.

## Implications for Flavor Hunter

Each recommendation names its test; criteria are fixed before any result.

1. **Log the seed, snapshot id and slot kind with every Today set now (S).** Evaluated by: a unit test that
   `picks_shown` carries them; a replay test that re-running `rankToday` with the logged inputs and seed reproduces
   the logged six in 100 % of cases.
2. **Make the first batch a portfolio (home, familiar ×2, bridge, top ×2) inside an uncertainty band, after
   `eligible()` and with fallbacks (M).** Evaluated by: replay F1–F8 all pass; F5 fit loss ≤ 0.02. Exploratory human
   check: NDCG@6 and would-try NDCG@6 CI lower bound > −0.05 vs the plain ranker.
3. **Define familiarity as home ∪ favourite cuisines ∪ top third by fame within the dish's own region. Fame is used
   nowhere else (S–M).** Evaluated by: AUC for "has eaten" in the rating study, CI lower bound > 0.60. Fame is kept
   only if it adds AUC with a CI lower bound > 0.
4. **Choose a bridge only when a verifiable shared fact exists, and let the reason state only that fact (M).**
   Evaluated by: the fact oracle finds 0 false facts over the replay. The share of first batches with a bridge is
   reported, and the bridge slot falls back to `top` otherwise.
5. **Keep the challenge level out of `eligible()`; one shared `challengeAllowed` helper serves Today, swaps and
   Swipe. First-session cap: level ≤ 1 outside the home slot (M).** Evaluated by: F3 = 0. A repo test asserts that
   `eligibility.ts` does not import or read the challenge field.
6. **Do not infer cuisine similarity from flavour centroids.** The 0.037-vs-0.107 numbers show centroids do not
   separate cuisines. Build ingredient-based similarity only if recommendation 3 fails its AUC bar.
7. **Treat the "tap the dishes you've had" step as a PRD change, default off.** Evaluated by: added only if
   recommendation 3's AUC lower bound is ≤ 0.60.
8. **Plan the stretch slot with exact propensities (uniform over the top M, or ε-mix), not plain Thompson sampling.**
   Evaluated later by replay/IPW against criteria written in its own plan.

## Appendix A: simulation method (scratch, not committed)

A throwaway Python script read `data/staging/catalog_dishes.csv` (1,680 mains, 36 regions), plus
`external_match_candidates.csv` and `wikidata_items.csv` for sitelinks. The fame percentile was computed within each
region; unmatched dishes counted as 0 sitelinks. The script mimics `buildProfile`'s sweet spot: region mean of mains
as the prior (weight 1), chili heat seeded at 0.45 (weight 2), each favourite weight 3. It mimics `tasteFit` on the 15
weighted dimensions, with hardness and elasticity binned at 0.35/0.65. It leaves out dietary rules, meal-role bonuses,
segments, the Taste of home reservation, jitter and the region → parent prior fallback. For each region, 40 seeded
draws (`numpy` seed 20261220) of 3 home favourites, or 2 home + 1 elsewhere, were made. "Top six" = the six best fits
with distinct concepts, excluding the favourites' concepts. Distances = 1 − fit between two dishes. Ingredient
sharing = an exact lower-cased string match on body or base ingredients with prominence ≥ 0.5. These are
properties of the catalog and the current formula, not of users; they say nothing about what people like.

## References

Code and docs in this repo: `apps/web/src/engine/today/rank-today.ts`, `profile/profile.ts`, `profile/fit.ts`,
`profile/config.ts`, `swipe/batch.ts`, `templates/why-this.ts`, `safety/test-fixtures.ts`, `eval/score.ts`,
`server/today/picks.ts`; `supabase/migrations/20261218140000_app_catalog_tables.sql`,
`20261218160000_user_activity_tables.sql`, `20261218103100_app_events.sql`; `analysis/model_eval/`;
`docs/research/model-evaluation-plan.md`; `docs/research/2026-12-20-recommendation-rules.md`.

External (opened 2026-12-20 unless noted):

- Abdollahpouri, H., Burke, R., Mobasher, B. (2019). Managing popularity bias in recommender systems with personalized re-ranking. FLAIRS. [ar5iv 1901.07555](https://ar5iv.labs.arxiv.org/html/1901.07555)
- Carbonell, J., Goldstein, J. (1998). The use of MMR, diversity-based reranking. SIGIR. [PDF](https://www.cs.cmu.edu/~jgc/publication/MMR_DiversityBased_Reranking_SIGIR_1998.pdf) (the server did not answer on 2026-12-20; the formula as summarised in round 1, not re-checked here)
- Chapelle, O., Li, L. (2011). An empirical evaluation of Thompson sampling. NIPS. [link](https://papers.nips.cc/paper/2011/hash/e53a0a2978c28872a4505bdb51db06dc-Abstract.html)
- Li, L., Chu, W., Langford, J., Wang, X. (2011). Unbiased offline evaluation of contextual-bandit-based news article recommendation algorithms. WSDM. [ar5iv 1003.5956](https://ar5iv.labs.arxiv.org/html/1003.5956)
- McInerney, J., et al. (2018). Explore, exploit, and explain: personalizing explainable recommendations with bandits. RecSys; conference slides. [PDF](https://static1.squarespace.com/static/5ae0d0b48ab7227d232c2bea/t/5ba85dac7817f764cdda68f4/1537760712983/bart_recsys.pdf)
- Murphy, K. P. (2007). Conjugate Bayesian analysis of the Gaussian distribution. Technical note. [PDF](https://cs.ubc.ca/~murphyk/Papers/bayesGauss.pdf)
- pgvector README. [GitHub](https://github.com/pgvector/pgvector)
- Saito, Y., et al. Open Bandit Dataset and Pipeline. [arXiv 2008.07146](https://arxiv.org/abs/2008.07146v4); [Open Bandit Pipeline docs](https://zr-obp.readthedocs.io/)
- Sajadmanesh, S., et al. (2017). Kissing cuisines: exploring worldwide culinary habits on the web. WWW Companion. [ar5iv 1610.08469](https://ar5iv.labs.arxiv.org/html/1610.08469)
- Santos, R. L. T., Macdonald, C., Ounis, I. (2010). Exploiting query reformulations for web search result diversification. WWW. [PDF](https://archives.iw3c2.org/www2010/proceedings/www/p881.pdf)
- Steck, H. (2018). Calibrated recommendations. RecSys. [PDF](https://salanghei.github.io/download/paper/CalibratedRecommendations.pdf)
- Swaminathan, A., et al. (2017). Off-policy evaluation for slate recommendation. NIPS. [arXiv 1605.04812](https://arxiv.org/abs/1605.04812v3)
- Vowpal Wabbit wiki: Logged contextual bandit example. [GitHub wiki](https://www.github.com/VowpalWabbit/vowpal_wabbit/wiki/Logged-Contextual-Bandit-Example)
