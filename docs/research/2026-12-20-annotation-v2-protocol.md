# Human annotation study, version 2: band + order on 20 dishes (study 7b)

Date: 2026-12-20 · AC-11-21, AC-11-34 · Replaces the method and sample of
[`2026-12-17-17-dim-audit.md`](2026-12-17-17-dim-audit.md) §7b; the §7b decision rules stay, with the numbers
updated below · Code: `analysis/annotation_v2/` · Decision: `docs/decisions.md` (2026-12-20).

This document is a **pre-registration**. Sections 1–4 were committed before the selection script was run; the
selected dishes are added in section 5 afterwards.

## 1. What changes and why

- **Method.** Raters no longer type a 0–10 number per dish and dimension. They work **one dimension at a time**:
  1. **Band:** put each dish into one of 5 bands: *none* (0), *a little* (1–3), *clear* (4–6), *strong* (7–9),
     *extreme* (10). The dimension's two frozen rubric anchors are shown as band examples.
  2. **Order:** inside each band, put the dishes in order from least to most.
  3. **Derived score (fixed now):** a band with range [lo, hi] and k ordered dishes gives the dish at position
     i (0 = least) the score lo + (hi − lo) · i / (k − 1); a band with one dish gets the middle (lo + hi) / 2; the
     *none* band always scores 0 and the *extreme* band always 10 (flat, no order step). Scores are on 0–10 and
     are divided by 10 to compare with the catalog's 0–1 values.
  - serving_temp stays 5 categories, with no order step.
  - Why: per-rater scale use and drift are the main error source of rating scales; comparative judgements are more
    reliable. Band + order gives absolute scores directly (best–worst scaling gives only relative ones) and fits a
    phone screen.
- **Sample:** 20 dishes instead of 40, so that one session takes about 45–60 minutes.
- **Baseline:** the owner's earlier single-rater 0–10 scores (37 of the 40 dishes) are kept as a "score method"
  baseline for a method check (section 4). They are **not** used to choose dishes.

## 2. Selection rule (fixed before the selection was run)

**Pool:** the 40 dishes in `analysis/dim_audit/outputs/planned_human_annotation_sample_40.csv`, minus the 3 the
owner reported not having eaten (`ME-TR-056/ref`, `ME-LEV-015/ref`, `AF-SC-024/ref`; only the dish ids of the owner
export were read, never a rating). Pool = 37 dishes: 26 mains, 5 desserts, 3 sides, 2 seasonal, 1 snack, 25 regions.

**Inputs used:** catalog facts (course, region) and the LLM draft values in that file. Nothing else.

**Hard constraints, in priority order.** If the full set is infeasible, the lowest-priority constraint is relaxed
first, and the relaxation is reported in section 5.

1. **Course mix:** 14 mains + 6 others, in the course mix of the 40 (5 : 4 : 2 : 1 desserts : sides : seasonal :
   snack, scaled to 6): 2–3 desserts, 1–2 sides, 1–2 seasonal, 0–1 snack.
2. **Regions:** at least 14 distinct regions, at most 2 dishes per region.
3. **Range coverage:** for every dimension, at least 2 dishes with LLM value 0 and at least 2 with LLM value ≥ 0.5,
   so α and ρ are not computed on a range-restricted sample. Same catalog exceptions as the 40: no zeros are
   required for salty, hardness and adhesiveness_viscosity (the pool has none).
4. **Unfamiliar extremes:** at least 2 dishes from the *extreme set*: dishes with an LLM value ≥ 0.9 on any
   dimension other than serving_temp (in the pool: Rakfisk, Hákarl, Kimchi, Luosifen). The 40 included them on
   purpose so the top of the scale is used.

**Objective among the feasible subsets:** maximise
Σ over dimensions of min(#zeros, 3) + min(#≥ 0.5, 3) (coverage up to the old 40-dish target of 3)
+ the number of distinct regions. Ties are broken by a seeded random weight per dish (seed 20261220, weights below
1/40 each, so they can never outweigh one unit of the objective). The subset is found exactly with an integer
program (`scipy.optimize.milp`), so the result is deterministic and the best under this objective.

**Replacement rule (fixed now):** a chosen dish that fewer than 3 raters have eaten is replaced from the 17 pool dishes
not chosen, same course group first (main / other), same region if possible, and the constraint check is re-run
and reported.

## 3. Procedure

- "Haven't eaten" is chosen **once at the start**, for all 20 dishes; those dishes are left out of that rater's
  band and order steps.
- Per dimension: the definition, the two frozen anchors as band examples, then the band step, then the order step.
  Dish order in the band step is randomised per rater. LLM values are never shown. A "how sure" (1–3) and a note
  field are kept, once per dimension (they were once per dish in the 0–10 design).
- Raters work independently. Recruit 5 so that ≥ 3 remain per dish after "haven't eaten".
- **Rating rule for ambiguous dishes** (owner decision 2026-12-21, added after the owner's own session; it changes
  what raters are told, not the analysis or any decision rule): rate the version you would typically get, eaten the
  usual way. Accompaniments that come with the dish (e.g. a slaw or pickle served on the plate) count at their usual
  amount. Seasoning diners add at the table counts at a normal amount. If a dish has several common variants, rate
  the most common one. If unsure, mark low confidence (a lower "how sure", or "can't judge" for a dish the rater
  cannot place at all). The study screen shows this rule above every band step. The owner's session of 2026-12-20/21
  was answered before the rule existed; results:
  [`2026-12-21-annotation-band-rank-results.md`](2026-12-21-annotation-band-rank-results.md).

## 4. Analysis and decision rules (§7b rules kept; numbers updated for n = 20)

Per dimension, on the derived 0–10 scores:

1. human–human interval Krippendorff α with 95% CI (2,000 dish bootstrap resamples);
2. validity: Spearman ρ between the LLM 3-run mean and the human mean (bootstrap CI);
3. α with the LLM added as one more rater minus α of humans alone;
4. **method check (new):** for the owner only, Spearman ρ between the band + order scores and the owner's earlier
   0–10 scores on the same 20 dishes, per dimension with bootstrap CI. A low ρ says one of the two methods is
   unstable for that dimension; it is reported, not used as a gate.

The decision rules of §7b are unchanged: human α < 0.667 → drop or coarsen; human α ≥ 0.667 but ρ CI lower bound
< 0.5 → keep and relabel; human-mean ρ ≥ 0.8 within a pair → merge; hardness numeric only if α ≥ 0.8 and within-class
SD ≥ 0.1. bitter: restore only if human α ≥ 0.8 **and ≥ 3 of 20** dishes score ≥ 5/10 (was 5 of 40).

**Power trade-off, stated honestly.** Halving the dishes widens every CI by about √2:

| Spearman ρ (true ≈ point) | 95% CI at n = 40 | half-width | 95% CI at n = 20 | half-width |
|---|---|---|---|---|
| 0.6 | 0.33–0.78 | 0.22 | 0.17–0.84 | 0.33 |
| 0.7 | 0.47–0.84 | 0.19 | 0.32–0.88 | 0.28 |
| 0.8 | 0.62–0.90 | 0.14 | 0.50–0.93 | 0.21 |

(Fisher z with the Bonett–Wright variance (1 + ρ²/2)/(n − 3); the bootstrap CI will be similar.) Consequence for
the "relabel" rule: at n = 20 a ρ CI lower bound ≥ 0.5 needs a point ρ of about 0.80 (0.73 at n = 40), so more
dimensions may be flagged "relabel" for lack of precision rather than because the LLM is wrong; the report will say
which. For α, the 40-dish simulation gave a 95% range of 0.62–0.87 (umami-like, true α 0.80); with 20 dishes the
range is roughly 1.4 times as wide. The study can still separate "good" (≥ 0.8) from "poor" (< 0.5) for typical
dimensions, but not for sparse ones such as bitter and sour_ferment. We accept this to keep one session under an
hour; comparative judgements are expected to win back part of the lost precision through higher α.

## 5. Selected sample (added after the selection was run)

`uv run --project analysis python analysis/annotation_v2/select_sample.py` (tests:
`analysis/annotation_v2/test_select_sample.py`) writes `analysis/annotation_v2/outputs/annotation_sample_20.csv`
(dish ids, course, region, why chosen) and `annotation_sample_20_coverage.csv`. **No constraint had to be relaxed.**
Result: 14 mains + 3 desserts, 2 sides, 1 seasonal, 0 snacks; 17 regions (at most 2 each); 3 dishes from the extreme
set (Hákarl, Kimchi, Luosifen; Rakfisk was not chosen because one seasonal slot sufficed).

| Dimension | Dishes at 0 | Dishes ≥ 0.5 | Zeros required |
|---|---|---|---|
| sweet | 2 | 3 | yes |
| salty | 0 | 16 | no |
| sour_citrus | 8 | 3 | yes |
| sour_ferment | 16 | 2 | yes |
| umami | 3 | 14 | yes |
| richness | 2 | 9 | yes |
| chili_heat | 6 | 6 | yes |
| warm_earthy_spice | 9 | 3 | yes |
| herbaceous_green | 2 | 3 | yes |
| allium_pungent | 4 | 5 | yes |
| hardness | 0 | 4 | no |
| elasticity | 3 | 4 | yes |
| fracturability | 8 | 3 | yes |
| adhesiveness_viscosity | 0 | 4 | no |
| serving_temp | 2 | 14 | yes |
| funky_ferment | 4 | 5 | yes |
| bitter | 3 | 3 | yes |

Tightest cells (exactly 2): sweet, richness, herbaceous_green and serving_temp zeros; sour_ferment highs (the pool
has only 2). All 20 dishes are in the owner's earlier score set, so the method check in section 4 covers every dish.
