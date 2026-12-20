# Annotation pilot: one human rater against the LLM labels

Date: 2026-12-20 · AC-11-21 (pilot only) · Design: [`2026-12-17-17-dim-audit.md`](2026-12-17-17-dim-audit.md) §7b · LLM side: [`2026-12-18-llm-self-consistency.md`](2026-12-18-llm-self-consistency.md) · Code: `analysis/annotation_pilot/` · Tables: `analysis/annotation_pilot/outputs/`

Status: **results in §8.** Sections 1–7 are the plan, committed on its own (commit `d1d1f0d`) before any
owner-versus-LLM number was computed, and not changed afterwards. Before writing the plan, only the structure of the
owner's export was inspected (column names, number of dishes and values per dimension, and the overall count of each
value) in order to fix the scale mapping.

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

## 8. Results

Run on 2026-12-20: 37 dishes, 626 owner values, LLM runs `run1`–`run3`, 10,000 resamples, seed 20261220. All
0–10 dimensions have 37 dishes except chili_heat (35) and warm_earthy_spice (36). Tables:
`analysis/annotation_pilot/outputs/owner_vs_llm_by_dimension.csv`, `pair_checks.csv`, `summary.json`.

### 8.1 Per dimension

Difference = owner − LLM on 0–10 (positive: the owner scores higher). "Zeros" = share of dishes the owner scored 0,
next to the share where the LLM mean is below 0.5.

| Dimension | n | ρ (95 % CI) | Flag | α owner–LLM (95 % CI) | Difference (95 % CI) | Distinct values | Zeros: owner / LLM |
|---|---:|---|---|---|---|---:|---|
| sweet | 37 | 0.68 (0.41–0.85) | unclear | 0.85 (0.58–0.94) | +0.69 (+0.38 to +1.01) | 10 | 5 % / 8 % |
| salty | 37 | 0.85 (0.69–0.93) | **agrees** | 0.86 (0.66–0.93) | −0.86 (−1.06 to −0.64) | 6 | 14 % / 11 % |
| sour_citrus | 37 | 0.82 (0.64–0.93) | **agrees** | 0.87 (0.71–0.95) | −0.35 (−0.71 to −0.01) | 8 | 30 % / 8 % |
| sour_ferment | 37 | 0.53 (0.23–0.75) | unclear | 0.56 (0.11–0.80) | −0.55 (−1.08 to 0.00) | 7 | 54 % / 19 % |
| umami | 37 | 0.84 (0.66–0.94) | **agrees** | 0.92 (0.83–0.96) | −0.62 (−0.82 to −0.41) | 8 | 14 % / 14 % |
| richness | 37 | 0.86 (0.72–0.93) | **agrees** | 0.87 (0.76–0.93) | −0.41 (−0.71 to −0.12) | 8 | 5 % / 3 % |
| chili_heat | 35 | 0.92 (0.82–0.96) | **agrees** | 0.90 (0.83–0.95) | +0.06 (−0.23 to +0.34) | 7 | 29 % / 34 % |
| warm_earthy_spice | 36 | 0.75 (0.49–0.92) | unclear | 0.85 (0.61–0.94) | +0.30 (−0.02 to +0.60) | 8 | 19 % / 14 % |
| herbaceous_green | 37 | 0.86 (0.75–0.92) | **agrees** | 0.79 (0.65–0.89) | +0.23 (−0.18 to +0.67) | 8 | 35 % / 16 % |
| allium_pungent | 37 | 0.76 (0.55–0.88) | **agrees** | 0.82 (0.66–0.92) | −0.04 (−0.41 to +0.33) | 8 | 22 % / 19 % |
| hardness | 37 | 0.65 (0.39–0.83) | unclear | 0.44 (0.08–0.68) | −0.79 (−1.05 to −0.54) | 6 | 3 % / 0 % |
| elasticity | 37 | 0.59 (0.27–0.80) | unclear | 0.43 (0.05–0.68) | −0.91 (−1.23 to −0.60) | 5 | 14 % / 5 % |
| fracturability | 37 | 0.50 (0.22–0.70) | unclear | 0.48 (0.14–0.71) | +0.09 (−0.50 to +0.72) | 8 | 27 % / 0 % |
| adhesiveness_viscosity | 37 | 0.70 (0.48–0.85) | unclear | 0.59 (0.28–0.79) | −0.82 (−1.18 to −0.50) | 6 | 0 % / 0 % |
| funky_ferment | 37 | 0.87 (0.72–0.95) | **agrees** | 0.95 (0.85–0.98) | +0.01 (−0.27 to +0.27) | 9 | 14 % / 14 % |
| bitter | 37 | 0.66 (0.32–0.88) | unclear | 0.64 (0.27–0.86) | +0.09 (−0.19 to +0.37) | 6 | 11 % / 3 % |

"unclear" is short for "unclear, needs more raters". No dimension is flagged "LLM likely off".

**Serving temperature** (categories 0–4, n = 37): exact match 30 %, within one category 100 %, quadratic-weighted
κ 0.81 (95 % CI 0.65–0.87) → **agrees**. The owner's category is on average 0.49 higher than the LLM's (owner mean
3.00, LLM 2.51): the owner mostly picked "Hot" where the LLM's mean (around 0.8 on its scale) maps to "Warm".

### 8.2 §7b checks

- **bitter:** 1 of 37 dishes rated ≥ 5 by the owner (LLM mean: 0 of 37). The §7b rule for restoring bitter needs
  ≥ 5 of 40 with the human mean; one rater is far from that.
- **Merge pairs** (Spearman ρ between the two dimensions, 95 % CI):

| Pair | n | Owner ρ | LLM ρ | Owner − LLM |
|---|---:|---|---|---|
| umami – funky_ferment | 37 | 0.63 (0.33–0.85) | 0.63 (0.35–0.83) | +0.00 (−0.17 to +0.19) |
| umami – salty | 37 | 0.74 (0.52–0.90) | 0.72 (0.47–0.88) | +0.03 (−0.18 to +0.24) |
| funky_ferment – salty | 37 | 0.61 (0.28–0.85) | 0.70 (0.42–0.88) | −0.09 (−0.26 to +0.05) |
| chili_heat – allium_pungent | 35 | 0.58 (0.24–0.83) | 0.66 (0.35–0.87) | −0.08 (−0.36 to +0.19) |

  No pair reaches the 0.8 merge signal, and the owner does not separate any pair clearly more than the LLM does
  (every CI on the difference includes 0).

### 8.3 Plain reading

- **Taste and aroma mostly line up; texture does not.** For 8 of the 16 scaled dimensions (salty, sour_citrus, umami,
  richness, chili_heat, herbaceous_green, allium_pungent, funky_ferment) the owner orders the dishes much as the LLM
  does, with the whole ρ CI above 0.5. The four textures are the weakest group: ρ 0.50–0.70 and owner–LLM α only
  0.43–0.59. Hardness and elasticity were also the two "coarse only" dimensions in the LLM's own consistency study,
  so they look weak from both sides.
- **Nothing is clearly wrong.** No dimension has its whole ρ CI below 0.5. With 35–37 dishes the CIs are wide
  (typically ±0.2), so 8 dimensions stay "unclear"; that is what one rater can tell us, not a verdict.
- **The LLM scores several dimensions higher than the owner**, by about 0.6–0.9 points on 0–10: salty, umami,
  hardness, elasticity and adhesiveness, and by about 0.4 on richness and sour_citrus (all these CIs exclude 0).
  The owner scores sweet higher (+0.7). Offsets like these
  do not change the ranking but would matter if values were compared across raters or sources.
- **The LLM rarely says "none".** The owner used 0 much more often than the LLM mean falls below 0.5 for sour_ferment
  (54 % vs 19 %), herbaceous_green (35 % vs 16 %), sour_citrus (30 % vs 8 %) and fracturability (27 % vs 0 %). The
  LLM tends to give a small non-zero value where a person says "not at all".
- **The owner used the scale coarsely.** 5–10 distinct values per dimension, and only 5–6 for hardness, elasticity,
  adhesiveness and bitter. That is normal for one person but caps ρ.
- **Serving temperature** agrees in order (κ 0.81) but rarely in the exact category, because "Hot" (owner) and the
  LLM's warm-to-steaming middle map to neighbouring categories. The audit already took serving temperature off the
  taste vector; this does not change that.
- **None of this is a keep/drop/merge decision.** It is one person against one model.

### 8.4 What the next raters should tell us

- **Human–human α per dimension**, first of all for the four textures, sour_ferment and bitter. If people disagree
  with each other on texture as much as the owner disagrees with the LLM, the problem is the concept or the form,
  not the LLM (§7b: drop or coarsen).
- **Whether the "unclear" dimensions move.** The human mean of 3–5 raters is less noisy than one person, so the ρ
  for sweet, warm_earthy_spice and adhesiveness may clear 0.5; sour_ferment, fracturability and elasticity (lowest
  CI bounds, 0.22–0.27) are the ones most at risk of the "relabel" outcome.
- **Whether other people also use 0 more than the LLM.** If they do, the labelling prompt should allow and encourage
  0 for "not present".
- **Whether the LLM's upward offsets on salty, umami and the textures hold** across raters, or reflect this rater's
  own taste.
- **bitter:** whether anyone else rates ≥ 5 dishes of 40 as clearly bitter. If one rater found only one, restoring
  bitter to the vector looks unlikely.
- **The "how sure are you" field** was left empty here; with it, ratings of unfamiliar dishes can be checked
  separately.

### 8.5 Limitations

- One rater, who is also the product owner (§2).
- 37 dishes, and the sample was drawn to cover each dimension's range, so ρ here is higher than it would be on a
  random set of dishes with a narrower range.
- No correction for 17 comparisons. Dishes are not fully independent (variants of one concept), so CIs are slightly
  too narrow, as in the earlier studies.
- The LLM side is the new prompt of the self-consistency study, not the prompt that produced the live catalog values.
- Bootstrap CIs with 35–37 dishes and many tied integer scores are approximate.

## 9. Reproduce

```
uv run --project analysis pytest analysis/annotation_pilot -q        # tests, synthetic data only
uv run --project analysis python analysis/annotation_pilot/analyse.py \
    --owner <owner_annotations.csv> --llm-raw <data/llm_consistency/raw>   # about 1 s
```

The owner export is study data and is never committed. The LLM raw replies are git-ignored (see the
self-consistency report for how to regenerate them).
