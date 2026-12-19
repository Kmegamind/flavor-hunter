# Model evaluation plan (pre-registration)

Date: 2026-12-18 · Issue #41 · Serves AC-11-24 to AC-11-28 (`docs/features/11-data-model.md`) · Decision Q23
(`docs/features/README.md`, accepted in `docs/decisions.md` on 2026-12-17) · Implemented by #99 (rankers),
#94 (harness), #79 (recruitment), #109 (the run and the write-up)

**Status: approved by the owner on 2026-12-18 (owner decisions at the end). No evaluation data exists yet.** No
rating has been collected, no ranker has scored a rated dish, and no LLM call was made for this plan. From the merge
of this file on, it is frozen: the merge commit is cited in the final write-up (#109), and any later change follows §11.

**The app's launch is not gated on this evaluation.** The app launches with the engine as configured at launch. This
evaluation is a post-launch decision about whether to change `engine_config` (for example `favouriteWeight` = 0),
made through a follow-up PR (§8.2).

## 0. In plain words

We want to know whether the taste engine picks dishes people like better than two simpler ways of picking. About
20 to 30 friends will open a rating page, answer the same onboarding questions as the app (home, 3 favourites, rules,
heat), then say for about 30 dishes whether they loved them, found them fine, or did not like them. Each ranker then
puts each person's rated dishes in order, without seeing the answers, and we check how many loved dishes land near the
top. One third of the people are used to tune the engine; the other two thirds are scored exactly once, at the end.
The rule for what we do with each possible outcome is written below, before any of it is known.

| Choice | What we fixed | Main alternatives rejected, and why |
|---|---|---|
| Baselines | **region-only** (home region + heat) and **popular** (how often other raters loved the dish) | Random order (too easy to beat, proves little); "most famous dish" by Wikidata alone (kept only as a tie-break) |
| Main metric | **NDCG@6** over the dishes a person has eaten and rated (Loved 2, Fine 1, Not for me 0) | Accuracy of a predicted rating (the product shows an order, not a number); AUC (ignores position at the top) |
| Data | The rating study only; onboarding answers in, all ratings held out | In-app feedback as the main set (too little of it, and the full model chose those dishes, which biases the test toward it) |
| Split | People, not dishes: ⅓ development (may tune), ⅔ evaluation (scored once), by seeded blocks of 3 in sign-up order | Random dish split within a person (lets tuning see every person); a coin flip per person (group sizes could drift far from ⅓ with 30 people) |
| Sample size | At most 30 raters (about 20 evaluation users); a fixed 4-week window, then one analysis, no peeking, no extension; fewer than 8 analysable evaluation users = descriptive pilot only, no verdict | Collecting "until significant" (inflates false positives); sizing for 80 % power (needs up to about 40 evaluation users even for a +0.10 effect, out of reach for v1) |
| Confidence intervals | Paired per-user differences, 95 % percentile bootstrap over users, 10,000 resamples, seed 41002; Holm across the 2 comparisons; Wilcoxon as a cross-check | t-interval alone (NDCG differences are bounded and lumpy); BCa (no better at this size, harder to explain) |
| Success threshold | Minimum useful improvement (MUI) **0.05 NDCG@6** (Q23): about one loved dish moved from 4th to 2nd place in a 10-dish list | 0.02 (too small to notice in the app); 0.10 (would rarely be met even if the engine helps) |
| Launch | The app launches with the engine as configured; the evaluation only decides, after launch, whether `engine_config` changes (follow-up PR) | Holding the launch until the study ends (a small friend study should not block the product) |
| If the engine does not win | Switch to the simpler ranker (region-only: `favouriteWeight` = 0, in-app learning stays on) and report the verdict in words ("inconclusive", never "no effect") | Collect more data until it wins; quietly change the metric |

**Honest expectation (§6):** with about 20 evaluation users the most likely verdict is **inconclusive** unless the
engine is clearly better (about +0.10 NDCG@6). v1 is a pilot; the plan is built so that a pilot result is still
reported correctly.

## 1. Question and estimands

Primary question: on dishes real people have eaten, does the full taste engine order them better than (A) the same
engine without favourites, and (B) a popularity ranking?

- **Comparison A (full − region-only).** On the primary set users give only onboarding answers (no in-app signals
  exist yet), so A measures **what the three onboarding favourites add** on top of home region and heat. It does not
  test learning from in-app signals; only the secondary temporal set (§3.3) touches that, descriptively.
- **Comparison B (full − popular).** Whether the personalised engine beats "what other people loved". This is the
  Q23 test: the model must beat the popular baseline by at least the MUI.

Estimand for each: the mean over evaluation users of the per-user difference in NDCG@6, where each user's NDCG@6 is
computed over their own eaten-and-rated dishes.

## 2. Rankers (AC-11-24)

All three rank the **same fixed list per user**: that user's eaten-and-rated dishes. Every dish on it already passed
the user's dietary rules in the rating tool (AC-11-31), so eligibility is identical by construction; the harness
still re-applies the shared eligibility function (07) and stops if any rated dish fails it.

| Ranker | Input | Score per dish |
|---|---|---|
| **full** | home region(s), heat, 3 favourites, in-app signals (none on the primary set) | the per-dish taste score that `rankToday` (#44) uses to order candidates, from the profile built by `buildProfile()` (`apps/web/src/engine/profile/`) |
| **region-only** | home region(s), heat | the same score function and constants, with favourites and signals removed |
| **popular** | other raters' ratings only | leave-one-user-out smoothed Loved share (below) |

- **Slot rules are not applied.** The 3 + 3 cook/eat-out split, the Taste of home guarantee, hunger bias and
  no-repeat rules decide which slots get filled, not how much a person will like a dish; they would apply equally to
  every ranker and are left out.
- **Weighted dimensions.** Full and region-only use the `engine_config` frozen in §10, including its weighted
  dimension list (AC-11-23). Only dimensions with a recorded pass or coarse result may be on it. **Precondition:** if
  the list is empty at freeze time (for example because the human study, AC-11-21/22, is not finished), the two
  engine rankers cannot separate dishes by flavour and the evaluation is **postponed, not run**.
- **Popular score.** For user *u* and dish *d*, using only raters other than *u* who ate *d*:
  `score = (loved + m · p) / (eaten + m)`, where `p` is the share of Loved among all eaten-and-rated answers by raters
  other than *u*, and `m = 3` pseudo-ratings. Development users may choose `m` from {1, 3, 10} (§4), so the baseline
  gets the same tuning chance as the engine. Dev and evaluation raters both feed the popularity counts; only *u*'s own
  answers are excluded.
- **Ties.** Popular breaks ties by Wikidata language-edition count, higher first (AC-11-24). Any tie left, in any
  ranker, is scored with **tie-aware NDCG** (McSherry and Najork, 2008): the expected NDCG over all orders of the tied
  dishes. This needs no random seed and never favours one ranker through an arbitrary tie-break.

## 3. Data

### 3.1 Primary set: the rating study (AC-11-25, AC-11-29 to AC-11-33)

- Source: `study_participants` and `study_ratings`, exported with random study ids only. No names, emails or
  interview material enter the analysis or git.
- Per rater: onboarding answers (input), then about 30 dishes (10 home region, 10 widely known, 10 random), all
  eligible under the rater's rules, never their favourites, shuffled with a recorded seed.
- Target: for dishes marked eaten, the rating. Gains: **Loved 2, Fine 1, Not for me 0** (a ranking convention, not a
  rating scale). "Haven't had it" dishes are not in the primary list.
- **Analysable user:** at least 6 eaten-and-rated dishes (AC-11-26). A user whose rated dishes are all "Not for me"
  has no ideal ordering (NDCG undefined) and is excluded; the count is reported. A user whose dishes all share one
  non-zero gain stays in (every ranker scores 1.0, difference 0).
- **Exclusions, and only these:** withdrawn raters (all rows deleted, AC-11-33); sessions marked as tests before
  freeze; users below the 6-dish line. Counts for each are reported. No exclusion based on speed, answer patterns
  or results.

### 3.2 Development / evaluation split (AC-11-28)

- Unit: the rater. Assignment at consent, in **blocks of 3 in consent order**: within each block, one rater is
  development and two are evaluation, the position chosen by a seeded permutation (`split_seed = 41001`, numpy
  `default_rng`). With 30 raters this gives exactly 10 and 20. A withdrawn rater's slot is not refilled.
- **Development users** may be inspected freely: any tuning of profile constants, the popular `m`, the heuristic vs
  Bayesian choice (open decision 2), and debugging happen on them only.
- **Evaluation users** are scored once (§10). Before that, only counts are looked at (raters started, completed,
  dishes rated, the 6-dish line; #79's progress query). No per-user metric, no ranker output, no rating distribution.

### 3.3 Secondary temporal set (AC-11-25)

Reported only if **at least 15 app users have at least 5 post-meal feedback answers after the cut-off**. Cut-off =
the freeze date (§10). Input: onboarding plus signals before the cut-off; target: Loved / Fine / Not for me feedback
after it, same gains; NDCG@6 over those dishes, users with ≥ 5 of them (NDCG@6 over 5 dishes is still defined).
Descriptive only, no verdict: the full engine picked these dishes in the first place, which biases the set toward it.

## 4. What development users may change

Allowed, on development users only, all before freeze: the values in `ProfileConstants`
(`apps/web/src/engine/profile/config.ts`), the popular `m` from {1, 3, 10}, the heuristic vs Bayesian ordinal model.
Not allowed: the metric, gains, cut-off k, list of rankers, eligibility, exclusions, statistics, MUI or decision rule.

Heuristic vs Bayesian: the heuristic is the default. Because about 10 development users cannot pass the decision rule
on their own, the Bayesian model replaces it only if, on development users, its mean NDCG@6 is at least the MUI
higher **and** the owner agrees; otherwise the heuristic is frozen. Either way only one "full" model reaches the
evaluation set, so there is no extra comparison to correct for.

## 5. Metrics (AC-11-26)

**Primary: NDCG@6** per user. With gains *g* on the ranked list, DCG@6 = Σ over positions *i* = 1..6 of
(2^*g* − 1) / log2(*i* + 1); NDCG@6 = DCG@6 / ideal DCG@6, with the ideal from the same user's dishes sorted by gain.
k = 6 because Today shows 6 picks (3 cook + 3 eat out).

What 0.05 looks like (illustration with a made-up 10-dish list, gains 2, 1, 1, 2, 0, 1, 0, 2, 0, 1 in ranker order):
NDCG@6 = 0.764. Moving the Loved dish from 4th to 2nd gives 0.817 (+0.053). Swapping that dish with the "Not for
me" dish in 5th gives 0.746 (−0.018). A random order of the same list averages 0.568 (SD 0.168 across orders).

**Secondary (reported, no decision weight, no multiplicity correction, labelled exploratory):**

1. **Hit rate@3**: 1 if at least one Loved dish is in the top 3 (tie-aware: the probability under random tie order).
2. **Would-try NDCG@6**: for uneaten dishes, gains Yes 2 / Maybe 1 / No 0, users with ≥ 6 answered uneaten dishes.
   Interest, never counted as dislike.
3. Per-stratum NDCG@6 (home / widely known / random dishes), descriptive.
4. Raw per-ranker NDCG@6 means with 95 % CIs, so readers see levels, not only differences.

## 6. Sample size and what it can show

**Stage 1, owner pilot (owner decision 2026-12-19, §11).** The owner rates first, alone, through the same rating
tool and the same session (onboarding answers, about 30 dishes). With one rater this is the "fewer than 8 analysable
evaluation users" case below: descriptive numbers only, no CI, no verdict, and nothing in the ranking changes. The
pilot rater is not part of any later evaluation set. Stage 2, inviting 20-30 raters as described below, happens only
if the owner decides to after the pilot; the 4-week window starts on the day the first invited rater gets the link.

- **Planned maximum: 30 raters** (AC-11-28), about 10 development and 20 evaluation. Target: at least 15 evaluation
  users over the 6-dish line (#79); a recruitment target, not a condition for scoring.
- **Collection window:** 4 weeks from the day the rating tool goes live, stopping early when 30 raters have
  completed their session. There is **no extension**: at the end of the window recruitment closes and the evaluation
  set is scored once, whatever the count. The stopping rule uses dates and counts only.
- **Fewer than 8 analysable evaluation users:** no CI is computed and **there is no verdict**. Nothing in the ranking
  changes: the configuration the app launched with stays, and the write-up reports descriptive numbers only (per
  ranker means and per-user differences), labelled a pilot. With 8 or more, the decision rule (§8) applies as written.
- **Why there is no interim look.** AC-11-28 says an inconclusive result leads to collecting "up to the planned
  maximum". Looking at results, then collecting more, then looking again raises the false-positive rate. So we always
  collect to the maximum (or the end of the 4-week window) **before** the single look. An inconclusive verdict at that look
  is final for v1.
- **Planning simulation (not results).** Per-user differences drawn from Normal(δ, σ), 500 simulated studies per
  cell, percentile bootstrap with 2,000 resamples, numpy seed 1. σ is unknown; a random order of a 10-dish list has
  an NDCG@6 SD of about 0.17, so σ between 0.10 and 0.20 is plausible. Share of simulated studies reaching each
  verdict, using the 95 % CI:

  | Evaluation users | σ | True δ = 0 | True δ = 0.05 (= MUI) | True δ = 0.10 |
  |---:|---:|---|---|---|
  | 15 | 0.10 | useful 2 %, equivalent 15 %, inconclusive 78 % | useful 47 % | useful 96 % |
  | 15 | 0.15 | useful 4 %, inconclusive 92 % | useful 27 % | useful 73 % |
  | 15 | 0.20 | useful 4 %, inconclusive 92 % | useful 20 % | useful 54 % |
  | 20 | 0.10 | useful 1 %, equivalent 31 %, inconclusive 65 % | useful 47 % | useful 99 % |
  | 20 | 0.15 | useful 4 %, inconclusive 93 % | useful 33 % | useful 86 % |
  | 20 | 0.20 | useful 4 %, inconclusive 92 % | useful 21 % | useful 69 % |

  With Holm's stricter 97.5 % level the "useful" shares drop by a few points (for example 20 users, σ 0.15,
  δ 0.10: 80 %). Reading: with 20 evaluation users the half-width of the 95 % CI is about ±0.04 to ±0.09.
  **An engine that is better by exactly the MUI is usually called inconclusive; one better by 0.10 is usually
  detected; "equivalent" is reachable only if users vary little (σ ≈ 0.10).** Because "useful" also needs the point
  estimate itself to reach the MUI, an engine that is better by exactly the MUI is called useful at most about half
  the time at **any** sample size. For an engine better by 0.10, about 80 % detection under Holm needs roughly 10
  (σ 0.10), 20 (σ 0.15) or 40 (σ 0.20) evaluation users (normal approximation, n ≈ (3.08 σ / 0.10)²). So 20
  evaluation users are enough only if users vary moderately; v1 is reported as a pilot (feature 11 open question 4).
- **Small-sample bias of the bootstrap.** At δ = 0 the simulation calls about 4 % of studies "useful" where the
  nominal one-sided rate is 2.5 %: the percentile bootstrap is slightly too narrow at n ≈ 15 to 20. The harness (#94)
  repeats this null simulation at the realised n and the write-up reports the actual false-"useful" rate next to the
  verdict.

## 7. Statistics (AC-11-27)

For each comparison c ∈ {A: full − region-only, B: full − popular} and each analysable evaluation user *u*:
D_c(u) = NDCG@6_full(u) − NDCG@6_other(u).

1. **Point estimate:** mean of D_c over users.
2. **95 % CI:** percentile bootstrap over users, **10,000 resamples**, `bootstrap_seed = 41002`
   (numpy `default_rng`), the **same resampled user sets for A and B**.
3. **Bootstrap p-value** (two-sided): 2 × min(share of resampled means ≤ 0, share ≥ 0), capped at 1.
4. **Holm across A and B:** order the two p-values; the smaller is compared with 0.025, and only if it is below, the
   larger with 0.05. Equivalently, Holm-adjusted p: p(1)' = 2 p(1), p(2)' = max(p(1)', p(2)). Reported alongside: the
   97.5 % CI (Bonferroni level) for both comparisons.
5. **Wilcoxon signed-rank** (secondary check): `scipy.stats.wilcoxon`, two-sided, `zero_method="pratt"` (users with a
   zero difference stay in the ranking), `method="auto"`, Holm-adjusted the same way. It is reported; if it disagrees
   with the bootstrap verdict the disagreement is stated, and the bootstrap governs.
6. Secondary metrics (§5) get unadjusted 95 % percentile CIs with the same seed, labelled exploratory.

Tools: numpy and scipy, already in `analysis/` (no new dependency).

## 8. Decision rule (AC-11-28, Q23)

### 8.1 Verdict per comparison

Evaluated in this order; the first that holds is the verdict.

| Verdict | Condition |
|---|---|
| **useful** | Holm-adjusted p < 0.05 with a positive mean **and** point estimate ≥ MUI (0.05) |
| **harm** | Holm-adjusted p < 0.05 with a negative mean (the full ranker is worse) |
| **equivalent** | the 97.5 % CI lies entirely inside (−0.05, +0.05) |
| **inconclusive** | anything else, including "better than 0 but by less than the MUI" with a CI reaching above 0.05 |

"CI lower bound > 0" in AC-11-28 is read as "Holm-adjusted p < 0.05 with a positive mean", which is the same thing
for a single comparison and keeps the family-wise error at 5 % across two. Equivalence uses the 97.5 % CI for both
comparisons (stricter than 95 %, so that "equivalent" is not claimed twice at a 5 % level each).

A case not covered above: significant and positive but the point estimate below the MUI. It is **inconclusive** if
the CI reaches above 0.05, and **equivalent** if the 97.5 % CI also lies below 0.05.

### 8.2 What changes in `engine_config` after the evaluation

The app has already launched with the engine as configured at launch; the launch never waits for this study. The
outcome below decides, after launch, whether `engine_config` changes, through a follow-up PR after the owner signs
off (#109). Only full and region-only can rank the whole catalog. The popular ranker exists only for dishes the
raters ate (a few hundred of 2,237), so it is a benchmark, not a candidate to ship.

| Analysable evaluation users | A (vs region-only) | B (vs popular) | Engine after the evaluation | What we may say |
|---|---|---|---|---|
| ≥ 8 | useful | useful | **full** (no change if the app launched with full) | "Favourites improve the picks, and the engine beats a popularity ranking by at least 0.05 NDCG@6" (with CIs) |
| ≥ 8 | useful | not useful | **region-only** (Q23 as recorded; owner decision 1) | "Favourites help, but the engine was not shown to beat popularity" |
| ≥ 8 | equivalent, harm or inconclusive | any | **region-only** | the verdicts in words; "inconclusive", never "no effect" |
| < 8 | no verdict | no verdict | **no change**: the launch configuration stays | descriptive numbers only, labelled a pilot (§6) |

- **Region-only** means `favouriteWeight` = 0 in `engine_config`; in-app learning stays on, because the primary set
  does not measure it (owner decision 2).
- **Harm on B** (popularity clearly better than the engine): the full engine is rejected; region-only is used, and a
  follow-up issue proposes a popularity term, designed and evaluated on new data, never on this evaluation set.
- **Inconclusive with 8 or more users**: region-only is used on cost grounds and the write-up says "inconclusive
  with n = … evaluation users"; the result is labelled a pilot (PRD §10 risk).
- The verdict for each comparison is reported even when it does not change the configuration.

## 9. Sensitivity analyses (reported, never change the verdict)

1. Excluding users whose rated dishes all share one gain (their difference is 0 by construction).
2. Excluding rated dishes from the same concept group as one of the user's favourites (variants and the
   `int_near_duplicates` pairs), in case a near-copy of a favourite makes the full ranker's task too easy.
3. Popular with `m` = 1 and `m` = 10 alongside the chosen value.
4. Each comparison with the development users added back in (labelled: tuned on part of these users).

## 10. Freeze and scoring procedure

1. This plan is approved by the owner and merged; its commit hash is the **plan hash**.
2. Development work (§4) ends. A **freeze record** is added to §12 in its own PR, before any evaluation user is
   scored: plan hash; engine commit hash; `engine_config` version and the sha256 of its JSON; weighted dimensions;
   tuned constants; popular `m`; Bayesian or heuristic; the sha256 of the sorted list of evaluation study ids (the ids
   themselves stay out of git); the sha256 of the data export; the date (also the temporal cut-off, §3.3).
3. Recruitment closes (§6). The ranker script (#99) and the harness (#94) score the evaluation users **once**,
   writing a git-ignored output stamped with the freeze record's hashes. A second run is allowed only to fix a
   crash or a bug that does not depend on results; the reason and both outputs are kept and reported.
4. The write-up (#109) reports every number in §5 to §9, cites the plan hash and the freeze record, and lists any
   deviation from this plan with its reason.

## 11. Changes to this plan

Before the freeze record exists, changes need the owner's approval in a PR and an entry below (date, change, why).
After it exists, nothing in §2 to §8 changes. Any analysis not in this plan is labelled exploratory in the write-up.

| Date | Change | Why |
|---|---|---|
| 2026-12-19 | Stage 1 is an owner pilot: the owner rates alone first, results are descriptive only (no CI, no verdict, ranking unchanged); recruiting 20-30 raters (stage 2) is optional and decided after the pilot; the 4-week window starts with the first invited rater; the pilot rater is excluded from any later evaluation set. | The owner wants to try the tool before asking friends. No evaluation result exists yet, so this is a change before the freeze, not after seeing data. |

## 12. Freeze record

Not yet filled. Added in a separate PR before any evaluation user is scored (§10).

## 13. Limitations known in advance

- **Small pilot.** About 20 evaluation users; the CI will be wide and the likely verdict is inconclusive (§6).
- **Re-ranking, not retrieval.** Each ranker orders about 6 to 20 dishes the user already ate, chosen by the rating
  tool; this is not the same as choosing 6 dishes from the whole catalog.
- **Friends, not the public.** Raters are friends and willing interviewees of the owner (feature 11 open question 7),
  so their tastes and home regions are not representative.
- **"Eaten" is self-reported** and memory of a dish can be vague.
- **Dishes are not independent.** The same dish appears for several raters and popularity is computed from the same
  raters, so the user-level bootstrap is slightly optimistic.
- **Labels are LLM drafts.** Full and region-only depend on flavour values that are consistent (#21) but whose match
  with human taste is only checked by the human study (AC-11-21).
- **Onboarding only on the primary set.** The value of learning from in-app feedback is not tested by the primary
  comparison (§1).

## Owner decisions (decided 2026-12-18)

1. **A useful, B not useful.** Decided as recorded under Q23: region-only is used even though favourites helped,
   and the write-up says the engine was not shown to beat popularity.
2. **Region-only in the product** means `favouriteWeight` = 0 with in-app learning kept on. Decided: yes.
3. **Collection window and launch.** Changed by the owner: the window is 4 weeks with no extension; then
   recruitment closes and the evaluation set is scored once, whatever the count. The app's launch is not gated on
   this evaluation; it launches with the engine as configured at launch, and the evaluation only decides a later
   `engine_config` change through a follow-up PR. Fewer than 8 analysable evaluation users means no CI, no verdict
   and no ranking change (descriptive pilot only); with 8 or more, inconclusive leads to region-only.
4. **The plan as a whole** is approved.
