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

## 5. Results

Run on 2026-12-21: 1 rater, 20 dishes, 340 answers, every stored score equal to the re-derived one, LLM runs
`run1`–`run3`, 10,000 resamples, seed 20261220. The owner gave "how sure" = 2 ("Fairly sure") on all 17
dimensions, so it cannot separate confident from unsure answers. Tables in `analysis/annotation_v2/outputs/`:
`band_rank_vs_llm_by_dimension.csv`, `band_rank_vs_v1_by_dimension.csv`, `method_change_vs_llm.csv`,
`range_use_by_dimension.csv`, `band_rank_pair_checks.csv`, `band_rank_summary.json`; figure `band_rank_rho.png`.

![Spearman rho per dimension with 95 % CIs: 0-10 vs LLM, band-rank vs LLM, band-rank vs 0-10](../../analysis/annotation_v2/outputs/band_rank_rho.png)

### 5.1 Band-rank against the LLM (protocol item 2) and against the owner's 0–10 scores (item 4)

ρ with 95 % CI; "Δ vs 0–10" is band-rank ρ minus 0–10 ρ, both against the LLM on the same 20 dishes (paired CI).
Band κ: quadratic-weighted κ over the 5 bands (descriptive). n = 20 except the method check for chili_heat (18) and
warm_earthy_spice (19), where the 0–10 pilot has gaps.

| Dimension | ρ band-rank vs LLM | Flag | Δ vs 0–10 (CI) | Band κ vs LLM | Method check ρ (band-rank vs 0–10) | Band κ vs 0–10 |
|---|---|---|---|---:|---|---:|
| sweet | 0.63 (0.19–0.87) | unclear | −0.00 (−0.17 to 0.17) | 0.83 | 0.89 (0.71–0.97) | 0.73 |
| salty | 0.85 (0.59–0.95) | **agrees** | +0.00 (−0.19 to 0.22) | 0.87 | 0.87 (0.58–0.98) | 0.87 |
| sour_citrus | 0.83 (0.53–0.97) | **agrees** | +0.01 (−0.21 to 0.21) | 0.75 | 0.91 (0.71–0.98) | 0.90 |
| sour_ferment | 0.51 (0.07–0.81) | unclear | +0.04 (−0.11 to 0.20) | 0.52 | 0.84 (0.51–1.00) | 0.83 |
| umami | 0.80 (0.49–0.94) | unclear | −0.06 (−0.25 to 0.06) | 0.87 | 0.92 (0.78–0.98) | 0.82 |
| richness | 0.78 (0.44–0.93) | unclear | −0.08 (−0.32 to 0.10) | 0.60 | 0.87 (0.68–0.95) | 0.94 |
| chili_heat | 0.86 (0.68–0.94) | **agrees** | −0.01 (−0.11 to 0.08) | 0.76 | 0.95 (0.85–0.98) | 0.85 |
| warm_earthy_spice | 0.96 (0.86–0.99) | **agrees** | +0.20 (−0.01 to 0.57) | 0.84 | 0.86 (0.56–0.99) | 0.90 |
| herbaceous_green | 0.84 (0.58–0.96) | **agrees** | +0.00 (−0.11 to 0.12) | 0.65 | 0.92 (0.75–0.99) | 0.86 |
| allium_pungent | 0.79 (0.45–0.95) | unclear | +0.05 (−0.22 to 0.38) | 0.83 | 0.79 (0.40–0.97) | 0.85 |
| hardness | 0.55 (0.03–0.86) | unclear | −0.26 (−0.74 to 0.08) | 0.20 | 0.55 (0.07–0.87) | 0.80 |
| elasticity | 0.61 (0.15–0.87) | unclear | +0.06 (−0.35 to 0.51) | 0.52 | 0.61 (0.12–0.91) | 0.83 |
| fracturability | 0.45 (0.02–0.76) | unclear | +0.01 (−0.26 to 0.24) | 0.31 | 0.89 (0.69–0.98) | 0.96 |
| adhesiveness_viscosity | 0.64 (0.27–0.85) | unclear | −0.04 (−0.31 to 0.21) | 0.58 | 0.84 (0.54–0.96) | 0.90 |
| funky_ferment | 0.91 (0.75–0.97) | **agrees** | +0.03 (−0.09 to 0.19) | 0.85 | 0.86 (0.58–0.98) | 0.91 |
| bitter | 0.60 (0.17–0.87) | unclear | −0.00 (−0.44 to 0.43) | 0.33 | 0.71 (0.32–0.92) | 0.71 |

**Serving temperature** (categories): against the LLM exact match 35 %, within one 100 %, weighted κ 0.85
(0.67–0.91) → **agrees**; against the owner's 0–10-session categories exact match 90 %, κ 0.95 (0.81–1.00).

No dimension is flagged "LLM likely off". 6 of 16 scaled dimensions (plus serving temperature) "agree"; the other
10 are "unclear". On the same 20 dishes the 0–10 scores had 8 "agree" (salty, sour_citrus, umami, richness,
chili_heat, herbaceous_green, hardness, funky_ferment): umami, richness and hardness dropped below the line, and
warm_earthy_spice rose above it. **None of these moves is distinguishable from noise:** every paired Δ CI includes 0.

### 5.2 Range use (descriptive)

Dishes per band out of 20 (none / a little / clear / strong / extreme):

| Dimension | Band-rank | 0–10, same dishes | Distinct scores: band-rank / 0–10 |
|---|---|---|---|
| sweet | 6 / 11 / 0 / 3 / 0 | 2 / 14 / 2 / 2 / 0 | 15 / 8 |
| salty | 3 / 1 / 12 / 4 / 0 | 3 / 1 / 14 / 2 / 0 | 18 / 6 |
| sour_citrus | 6 / 9 / 1 / 4 / 0 | 6 / 7 / 5 / 2 / 0 | 15 / 8 |
| sour_ferment | 11 / 7 / 1 / 1 / 0 | 10 / 6 / 3 / 1 / 0 | 10 / 6 |
| umami | 3 / 1 / 9 / 7 / 0 | 3 / 1 / 15 / 1 / 0 | 18 / 6 |
| richness | 1 / 10 / 8 / 1 / 0 | 1 / 10 / 9 / 0 / 0 | 20 / 7 |
| chili_heat | 7 / 6 / 4 / 3 / 0 | 4 / 8 / 6 / 0 / 0 (18 scored) | 14 / 7 |
| warm_earthy_spice | 4 / 10 / 3 / 3 / 0 | 5 / 9 / 4 / 1 / 0 (19 scored) | 17 / 8 |
| herbaceous_green | 7 / 9 / 1 / 3 / 0 | 7 / 7 / 3 / 3 / 0 | 14 / 6 |
| allium_pungent | 4 / 5 / 9 / 2 / 0 | 4 / 4 / 10 / 2 / 0 | 17 / 7 |
| hardness | 1 / **18** / 1 / 0 / 0 | 1 / 17 / 2 / 0 / 0 | 20 / 6 |
| elasticity | 4 / **14** / 2 / 0 / 0 | 4 / 14 / 2 / 0 / 0 | 17 / 5 |
| fracturability | 8 / 10 / 1 / 1 / 0 | 7 / 11 / 1 / 1 / 0 | 13 / 6 |
| adhesiveness_viscosity | 1 / 13 / 6 / 0 / 0 | 0 / 14 / 6 / 0 / 0 | 20 / 5 |
| funky_ferment | 4 / 11 / 0 / 4 / 1 | 3 / 12 / 3 / 1 / 1 | 17 / 7 |
| bitter | 6 / 10 / 4 / 0 / 0 | 3 / 13 / 4 / 0 / 0 | 15 / 6 |

Serving temperature: 3 frozen, 3 chilled, 14 hot (no room or warm).

- **The bands themselves were stable.** Band agreement between the two sessions was 75–95 % exact for 14 of 16
  dimensions (sweet 60 %, umami 70 %) and 95–100 % within one band. Most of what changed is the order inside a band.
- **The order step adds resolution, not range.** Band-rank gives 10–20 distinct scores per dimension against 5–8
  for typed numbers, but the SD is about the same (1.0–3.3 against 1.1–2.9). The extra resolution comes from the
  forced order, which is only as good as the rater's ability to rank dishes inside a crowded band.
- **"Extreme" was used once** (funky_ferment) and "Strong" never for hardness, elasticity, adhesiveness or bitter.
  For hardness 18 of 20 dishes sit in "A little", so its ranking is almost entirely the order of 18 dishes inside one
  band.
- **Offsets from the LLM:** the LLM scores higher on hardness (−1.16 owner − LLM, CI −1.56 to −0.73), richness
  (−0.89), elasticity (−0.84), adhesiveness (−0.79) and sour_ferment (−0.78), all CIs excluding 0; the owner scores
  warm_earthy_spice higher (+0.92, 0.52 to 1.36). The pilot's salty and umami offsets are not seen here (−0.39 and
  −0.02, CIs include 0); the pilot's sweet offset (+0.69) is +0.36 here (CI includes 0).

### 5.3 §7b counts

- **bitter:** 2 of 20 dishes at ≥ 5/10 (the restore rule needs ≥ 3 of 20 and human α ≥ 0.8); LLM mean: 0 of 20.
- **Merge pairs** (band-rank ρ between the two dimensions; LLM ρ for comparison): umami–salty **0.81** (0.50–0.95;
  LLM 0.77), umami–funky_ferment 0.66 (0.21–0.93; LLM 0.58), funky_ferment–salty 0.54 (0.04–0.86; LLM 0.66),
  chili_heat–allium_pungent 0.32 (−0.20 to 0.75; LLM 0.52). umami–salty reaches the 0.8 hint on one rater (it was
  0.74 in the pilot on 37 dishes); the §7b merge rule needs the human mean.

## 6. Plain reading

- **Reliable-looking for this rater (both against the LLM and across the two methods):** salty, sour_citrus,
  chili_heat, warm_earthy_spice, herbaceous_green, funky_ferment and serving temperature. Umami, richness and
  allium_pungent are close (point ρ 0.78–0.80) but their CIs reach below 0.5 at n = 20.
- **The owner is consistent, the LLM differs:** fracturability (method check 0.89, vs LLM 0.45), sour_ferment (0.84
  vs 0.51), sweet (0.89 vs 0.63) and adhesiveness (0.84 vs 0.64). The same person put the dishes in nearly the same
  order twice, with two different methods, so the gap to the LLM is not one-off rater noise. It is either a different
  reading of the concept (for fracturability the owner puts 8 of 20 dishes in "none", the LLM mean none of them) or
  the LLM being off; more raters decide which.
- **The owner is not consistent:** hardness (method check 0.55, 0.07–0.87) and elasticity (0.61, 0.12–0.91), with
  bitter (0.71) and allium_pungent (0.79) in between. For hardness and elasticity almost every dish is "a little",
  and the order inside that crowded band did not repeat. These are the two textures the LLM's own consistency study
  also called "coarse only"; a person and a model both struggle to rank them finely.
- **Band + order did not change agreement with the LLM** on any dimension in a way the data can show (all paired
  CIs include 0). It did reduce the pilot's salty and umami offsets, and it spreads scores more finely; whether it
  raises human–human α, the reason it was chosen, needs more raters.
- **What changed for the dimensions the pilot flagged:** of the pilot's 8 "unclear" dimensions, warm_earthy_spice
  now agrees (0.96, 0.86–0.99); sweet, sour_ferment, hardness, elasticity, fracturability, adhesiveness and bitter
  stay unclear, and the method check splits them into "owner stable" (fracturability, sour_ferment, sweet,
  adhesiveness) and "owner unstable" (hardness, elasticity; bitter borderline).

## 7. What cannot be concluded

- Nothing here is a keep, drop, coarsen, relabel or merge decision: §7b needs human–human α from 3–5 raters.
- The method check compares two sessions a day apart by the same person, so a high ρ may partly be memory of the
  first session, and a low ρ mixes method and rater instability.
- 20 dishes chosen to cover each dimension's range: CIs are wide (a ρ of 0.8 has a lower bound near 0.5), and ρ on
  a random set of dishes would be lower. No correction for 16 comparisons.
- "How sure" was the same on every dimension, so low-confidence answers cannot be set aside.
- The rater is the product owner, who has seen the catalog's LLM values during development.
- The rating rule for ambiguous dishes (protocol §3, added 2026-12-21) was decided after this session; the owner's
  answers here were given without it.

## 8. Reproduce

```
uv run --project analysis pytest analysis/annotation_v2 -q             # tests, synthetic data only
uv run --project analysis python analysis/annotation_v2/analyse_band_rank.py \
    --band-rank <owner_band_rank.csv> --v1 <owner_annotations.csv> --llm-raw <data/llm_consistency/raw>
```

The two owner exports are study data and are never committed; the LLM raw replies are git-ignored.
