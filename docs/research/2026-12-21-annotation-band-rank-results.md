# Annotation study v2 (band + order): first results, one rater

Date: 2026-12-21 · AC-11-21, AC-11-34 · Protocol (pre-registered):
[`2026-12-20-annotation-v2-protocol.md`](2026-12-20-annotation-v2-protocol.md) · Earlier 0–10 pilot:
[`2026-12-20-annotation-pilot.md`](2026-12-20-annotation-pilot.md) · Code: `analysis/annotation_v2/analyse_band_rank.py` ·
Tables: `analysis/annotation_v2/outputs/`

Status: sections 1–4 are the analysis plan. They were committed on their own, with the code and its tests, before the
script was run on the study data, and are not changed afterwards. Before writing them only the structure of the
export was inspected (column names, 340 rows, 1 rater, 0 dishes marked "not eaten", 17 finished dimensions) and,
while checking the file format, its first four rows (four values of one dimension). Results follow in section 5.

## 1. What this is

The product owner completed the band-and-rank study (`band-rank-v1`, rubric `annotation-rubric-v1`) on the 20 dishes
of the v2 sample: every dish eaten, 17 dimensions, 340 answers (16 dimensions as band + order, giving a derived 0–10
score; serving temperature as one of 5 categories), one "how sure" (1–3) per dimension. The owner also scored all 20
dishes in the earlier 0–10 pilot (37 dishes, 2026-12-20), so both methods exist for the same person and dishes.

## 2. What one rater can and cannot show

**Cannot:** the protocol's §4 items 1 and 3 (human–human Krippendorff α, and α with the LLM added) need two or more
raters, so **no §7b decision rule can be applied**: no keep, drop, coarsen, relabel or merge. One person's taste is not
"the human view", and the rater is the product owner, who has worked with the catalog values. The two sessions were a
day apart, so the method check mixes method effects with memory of the first session.

**Can:** item 2 (validity ρ against the LLM, here with the owner in place of the human mean), item 4 (the method
check, which the protocol defines for the owner alone), the §7b counts one rater allows, and descriptive views of how
the scale was used.

## 3. Data and scale mapping

| Item | Value |
|---|---|
| Band-rank answers | read-only export of `study_band_rank_answers` joined to the per-dimension "how sure"; no study id, no note; kept outside the repo |
| Earlier 0–10 scores | the pilot export (same rater), restricted to the 20 dishes |
| LLM | mean of production runs `run1`–`run3` of the self-consistency study (git-ignored raw replies), on 0–1, × 10; serving temperature → category round(4 × mean), as in the pilot |
| Derived score | as stored; the script re-derives every score from band, position and band size (protocol §1 rule; position 0 = most, as stored) and stops if one differs |
| Band of a 0–10 value | < 0.5 none, < 3.5 a little, < 6.5 clear, < 9.5 strong, else extreme (integers fall in their own band; an LLM mean goes to the band of its nearest integer) |

## 4. Metrics and how they are read (fixed before the run)

Bootstrap: 95 % percentile CI over dishes, 10,000 resamples, seed 20261220 (the pilot's code, reused unchanged).

**Pre-registered (protocol §4, as far as one rater allows):**
1. **Validity:** Spearman ρ, band-rank score vs LLM mean, per 0–10 dimension, with CI. Screening flag as in the
   pilot: CI upper < 0.5 "LLM likely off", CI lower ≥ 0.5 "agrees", else "unclear". This is the §7b relabel line
   (CI lower bound < 0.5) used as a flag only, because the α precondition cannot be checked. Serving temperature:
   quadratic-weighted κ with the same thresholds.
2. **Method check:** Spearman ρ, band-rank vs the owner's 0–10 score on the same dishes, per dimension, with CI.
   Reported, not a gate (protocol §4 item 4).
3. **§7b counts:** bitter dishes at ≥ 5/10 (the restore rule needs ≥ 3 of 20 with human α ≥ 0.8); merge-pair ρ
   on the band-rank scores (owner ρ ≥ 0.8 is a hint only).

**Descriptive, requested after the protocol, no pass bar:** band agreement (exact, within one band,
quadratic-weighted κ over the 5 bands) with the LLM and with the 0–10 scores; range use (dishes per band, distinct
scores, SD) for both methods; "how sure" per dimension; and, for the dimensions the pilot flagged, the change in ρ vs
the LLM between the two methods on the same 20 dishes (paired bootstrap CI on the difference). These describe; they
do not change any flag. No correction for 17 comparisons; at n = 20 a ρ CI lower bound ≥ 0.5 needs a point ρ of
about 0.80 (protocol §4), so "unclear" is the expected result for many dimensions.
