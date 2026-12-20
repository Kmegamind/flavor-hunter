# Annotation pilot: one human rater against the LLM labels

Date: 2026-12-20 · AC-11-21 (pilot only) · Design: [`2026-12-17-17-dim-audit.md`](2026-12-17-17-dim-audit.md) §7b · LLM side: [`2026-12-18-llm-self-consistency.md`](2026-12-18-llm-self-consistency.md) · Code: `analysis/annotation_pilot/` · Tables: `analysis/annotation_pilot/outputs/`

Status: **plan, pre-registered.** This section was committed on its own before any owner-versus-LLM number was
computed. Before writing it, only the structure of the owner's export was inspected (column names, number of dishes
and values per dimension, and the overall count of each value) in order to fix the scale mapping below.

## 1. Why a single-rater pilot

The human annotation study (§7b of the audit) needs 3–5 raters per dish. So far one rater has scored: the product
owner, 37 of the 40 sample dishes, through the in-app study flow (rubric `annotation-rubric-v1`). That is 626 values:
16 dimensions on the 0–10 scale plus serving temperature as one of 5 categories. Two dimensions have gaps where the
owner could not judge a dish (chili_heat 35 dishes, warm_earthy_spice 36). The "how sure are you" field is empty for
every dish.

One rater is not enough for the study, but it is enough to check the pipeline end to end and to get a first,
clearly labelled look at where the LLM and a person disagree. This document fixes what will be computed and how it
will be read before any number exists.

## 2. What this pilot can and cannot show

**Can show:**
- Whether one person's ranking of the dishes on each dimension roughly follows the LLM's ranking (ρ), and whether the
  two sit on the same part of the scale (mean signed difference).
- Dimensions where the LLM and this rater clearly diverge, as candidates to watch when more raters arrive.
- Whether this rater used the scale (spread, share of zeros), which says something about the form.
- The analysis code, ready to run again once more raters exist.

**Cannot show:**
- **No human–human α.** With one rater there is no human agreement, so the first and most important §7b rule
  ("human α < 0.667 → drop or coarsen") cannot be applied.
- **No keep, drop, relabel or merge decision.** Every consequence in §7b / AC-11-22 depends on human α or on the mean
  of several raters. One person's taste is not "the human view". The §7b gate still needs 3–5 raters per dish; nothing
  here changes the engine's dimension list (AC-11-23).
- **No "LLM added as a rater" α change** (§7b analysis item 3): it needs a human-only α to compare against.
- The rater is the product owner, who has worked with the catalog and its LLM-drafted values during development.
  The owner did not see the LLM values in the rating form, but independence from them cannot be guaranteed.

## 3. Data and scale mapping

| Item | Value |
|---|---|
| Owner ratings | export of the study tables, outside the repo (study data, never committed); columns `dish_id, dimension, value, sure` |
| LLM ratings | raw replies of the 3 production runs (`run1`–`run3`) of the self-consistency study, git-ignored `data/llm_consistency/raw/`. The pilot and paraphrase runs are not used |
| Dishes | the owner's 37 of the 40 in `planned_human_annotation_sample_40.csv`; all 40 are in the LLM-100 sample. Joined on `dish_id` |
| LLM value per dish | mean of the 3 runs (missing values ignored) |
| Dimension names | identical except serving temperature: owner `serving_temperature`, LLM `serving_temp` |
| Scale, 0–10 dimensions | LLM values are on 0–1 (0.05 grid); **multiplied by 10** to match the owner's 0–10 integers |
| Scale, serving temperature | owner: category index 0–4 (Frozen, Chilled, Room temperature, Warm, Hot). LLM: 0–1 linear scale whose anchors are frozen 0.00, fridge 0.25, room 0.50, warm 0.75, steaming 1.00. The LLM 3-run mean is mapped to a category by **round(4 × mean)** (halves round to even, as numpy does), so the five anchors map to indices 0–4 |
| Missing | each dimension uses the dishes where the owner gave a value (pairwise complete) |

## 4. Metrics (per dimension)

For the 16 dimensions on 0–10:

- **(a) Spearman ρ** between the owner's score and the LLM 3-run mean, with a 95 % percentile bootstrap CI over
  dishes: 10,000 resamples, seed 20261220, the same resample indices for every dimension (within the dishes that
  dimension has). A resample where either side is constant gives no ρ and is ignored.
- **(b) Interval Krippendorff's α** between the owner and the LLM mean as two coders, on 0–10, using
  `analysis/dim_audit/krippendorff_alpha.py`, with a CI from the same resamples. Unlike ρ, α is also lowered by a
  constant offset or a different spread, so it asks "same numbers?" rather than "same order?".
- **(c) Mean signed difference, owner − LLM**, on 0–10, with a CI from the same resamples. Positive means the owner
  scores higher.
- **(d) Owner-side spread:** the number of distinct values used and the share of zeros. Shown next to the LLM mean's
  share of values below 0.5 (that is, below 0.05 on the LLM's scale) for context.

For serving temperature (categorical): **exact-match rate**, **within-one-category rate**, and **quadratic-weighted
Cohen's κ** between the owner's category and the LLM category, with a CI from the same resamples. Spearman ρ is not
used for it.

## 5. Flags (fixed now)

Per 0–10 dimension, from the ρ CI:

- **"LLM likely off"**: the ρ CI upper bound < 0.5.
- **"agrees"**: the ρ CI lower bound ≥ 0.5.
- otherwise **"unclear, needs more raters"** (also when ρ cannot be computed).

Serving temperature uses the same thresholds on the weighted κ CI.

The 0.5 line is the same one §7b uses for "relabel" (ρ CI lower bound < 0.5). Here it is a screening flag for one
rater, not a decision. No correction for 17 comparisons is made; with 35–37 dishes the CIs will be wide, and
"unclear" is the expected outcome for many dimensions.

## 6. §7b checks that one rater can already compute

These are reported, not applied:

- **bitter:** how many of the owner's dishes are rated ≥ 5 (the §7b rule needs ≥ 5 of 40 together with human α ≥ 0.8;
  α cannot be computed yet). The LLM-mean count of dishes ≥ 5 is shown next to it.
- **Merge pairs:** Spearman ρ, with the same bootstrap CI, for umami–funky_ferment, umami–salty,
  funky_ferment–salty and chili_heat–allium_pungent, once over the owner's scores and once over the LLM means.
  Owner ρ ≥ 0.8 is the §7b merge signal (it needs the human mean, so here it is a hint only). If the owner's ρ is
  clearly lower than the LLM's (the owner separates the pair more), that matches the §7b pattern "the LLM conflates
  the pair: fix the prompt".
- **hardness within-class SD** is not computed: the rule class it refers to is not part of either input.

## 7. Output rule

`analysis/annotation_pilot/analyse.py` takes the owner CSV and the LLM raw directory as arguments and writes only
aggregate tables (one row per dimension or per pair) to `analysis/annotation_pilot/outputs/`. No per-dish owner value
is written to the repo.
