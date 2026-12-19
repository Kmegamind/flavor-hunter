# LLM self-consistency of the 17 flavour dimensions (study 7a)

Date: 2026-12-18 · Issue #21 · AC-11-20 · Pre-registration: [`2026-12-17-17-dim-audit.md`](2026-12-17-17-dim-audit.md) §7a · Code: `analysis/llm_consistency/` · Tables: `analysis/llm_consistency/outputs/` · Figure: `docs/research/figures/llm-self-consistency/`

## 1. Question and answer

**Question:** if the same model labels the same dish three times with the same prompt, does it give the same 17 numbers?

**Answer:** mostly yes. Under the pre-registered rule, **15 of 17 dimensions pass** and **2 are "coarse only": hardness and elasticity**. None fail. The paraphrased prompt lowers agreement clearly for hardness, bitter, allium and salty (CIs on the drop exclude 0) but never by more than 0.09 in α.

This is **consistency, not validity**. A model that is consistently wrong passes. Whether the numbers match what people taste is study 7b (human annotation, AC-11-21).

## 2. Method

Everything below was fixed in the audit doc (§7a) or committed in code before the first model call (commit `637dde1`, "add ... pre-registered analysis"). Nothing was changed after the results came in.

| Item | Value |
|---|---|
| Sample | `analysis/dim_audit/outputs/planned_llm_consistency_sample_100.csv`: 100 dishes, 70 mains + 30 other courses, 32 regions |
| Model | DeepSeek API, model id `deepseek-flash` (served by DeepSeek-V4.1-Flash-1214 per DeepSeek's docs on 2026-12-18); the API returned `deepseek-flash` and system fingerprint `73542ed2c8053d571c85d712aa4ac397` for all 405 calls |
| Mode and parameters | non-thinking (`thinking: {"type": "disabled"}`), `temperature` 1.0 (API default; DeepSeek's documented setting for data cleaning/analysis), `max_tokens` 800, `response_format: {"type": "json_object"}`, no streaming. `top_p` is fixed at 1.0 by DeepSeek in non-thinking mode; no `seed` parameter exists |
| Prompt | written for this study from the schema v2 dimension definitions, the Phase 3 annotation rubric (scale rules, anchors, boundary rules) and the 0.05 grid; see §6. Production prompt sha256 `c976954f…609b75`, paraphrase `bbb5bea7…007950` (full hashes in `outputs/run_summary.json` and on every raw record) |
| Input per dish | name, variant label, region, subregion, course. The catalog's current values are never shown |
| Runs | 3 independent production runs (`run1`–`run3`), 1 paraphrased-prompt run. One dish per request (fresh context: system prompt + one user message). Dish order shuffled per run (seeded) |
| Failures | 0 failed calls, 0 unparseable replies, 0 null values across 400 study calls |
| Analysis | per dimension, interval Krippendorff's α across the 3 production runs (`analysis/dim_audit/krippendorff_alpha.py`, tested against Krippendorff 2011). 95 % percentile bootstrap CI from 2,000 resamples of dishes, seed 20261218, the same resamples for every dimension |
| Verdict rule | **pass** α ≥ 0.80 and CI lower bound ≥ 0.667; **coarse only** α ≥ 0.667 otherwise (this includes α ≥ 0.80 with a lower bound < 0.667, which misses the pass rule; the case did not occur); **fail** α < 0.667 |
| Secondary | α after binning each value into 4 levels (0: < 0.025; low: < 0.35; mid: < 0.65; high: ≥ 0.65); mean absolute drift of the 3-run mean from the catalog value |
| Paraphrase (reported separately) | "within" = mean pairwise α among the 3 production runs; "cross" = mean α between the paraphrase run and each production run; CI on cross − within from the same 2,000 dish resamples |

Raw replies are in git-ignored `data/llm_consistency/raw/*.jsonl` (one line per call with model ids, fingerprint, prompt hash, parameters, token usage and the parsed values). They are regenerable with `run.py`, though not bit-for-bit (the model samples at temperature 1.0).

## 3. Cost

| | Calls | Input tokens (cache hit / miss) | Output tokens | Cost at peak rates (upper bound) |
|---|---:|---|---:|---:|
| Pilot (5 dishes, not analysed) | 5 | 7,255 (0 / 7,255) | 910 | US$0.0033 |
| run1 / run2 / run3 | 300 | 435,747 (384,000 / 51,747) | 53,709 | US$0.0823 |
| paraphrase | 100 | 153,449 (118,144 / 35,305) | 18,134 | US$0.0331 |
| **Total** | **405** | **596,451** | **72,753** | **US$0.119** |

Prices: deepseek-flash peak rates per 1M tokens, US$0.006 cache hit, US$0.30 cache miss, US$1.20 output. All calls ran between 05:30 and 05:32 UTC on a Friday, which is off-peak (peak is 01:00–04:00 and 06:00–10:00 UTC on weekdays). Off-peak is half price, so the expected bill is about **US$0.06**. The DeepSeek billing page has the exact figure. **Actual charge (DeepSeek billing page, checked by the owner on 2026-12-19): CNY 0.39, about US$0.054.** The pilot projected US$0.26 for the full run; prompt caching made it cheaper.

## 4. Results

![alpha by dimension](figures/llm-self-consistency/fig1_alpha_by_dimension.png)

n = 100 dishes for every row, 3 ratings per dish, no missing values. Sorted as in the schema.

| Dimension | α (95 % CI) | Verdict | α, 4 bins (95 % CI) | Within-dish SD | Mean abs drift from catalog (95 % CI) | Signed drift |
|---|---|---|---|---:|---|---:|
| sweet | 0.967 (0.943–0.978) | **pass** | 0.938 (0.874–0.979) | 0.025 | 0.052 (0.044–0.061) | +0.014 |
| salty | 0.945 (0.905–0.966) | **pass** | 0.770 (0.650–0.843) | 0.029 | 0.079 (0.066–0.094) | −0.009 |
| sour_citrus | 0.896 (0.840–0.932) | **pass** | 0.751 (0.639–0.828) | 0.043 | 0.097 (0.081–0.114) | +0.080 |
| sour_ferment | 0.836 (0.742–0.893) | **pass** | 0.589 (0.433–0.706) | 0.040 | 0.101 (0.082–0.121) | +0.083 |
| umami | 0.944 (0.909–0.962) | **pass** | 0.837 (0.760–0.889) | 0.031 | 0.061 (0.051–0.073) | +0.011 |
| richness | 0.924 (0.888–0.945) | **pass** | 0.872 (0.798–0.927) | 0.035 | 0.081 (0.070–0.094) | −0.042 |
| chili_heat | 0.928 (0.896–0.953) | **pass** | 0.824 (0.753–0.880) | 0.031 | 0.072 (0.059–0.086) | −0.015 |
| warm_earthy_spice | 0.916 (0.876–0.940) | **pass** | 0.802 (0.695–0.876) | 0.035 | 0.093 (0.077–0.110) | +0.061 |
| herbaceous_green | 0.894 (0.853–0.924) | **pass** | 0.744 (0.629–0.827) | 0.034 | 0.075 (0.062–0.088) | +0.039 |
| allium_pungent | 0.912 (0.870–0.939) | **pass** | 0.893 (0.824–0.940) | 0.035 | 0.077 (0.062–0.093) | +0.033 |
| hardness | 0.731 (0.621–0.807) | **coarse only** | 0.539 (0.413–0.652) | 0.041 | 0.096 (0.079–0.114) | −0.016 |
| elasticity | 0.735 (0.631–0.819) | **coarse only** | 0.491 (0.369–0.598) | 0.042 | 0.098 (0.083–0.114) | −0.070 |
| fracturability | 0.859 (0.752–0.908) | **pass** | 0.780 (0.614–0.867) | 0.037 | 0.157 (0.137–0.179) | −0.021 |
| adhesiveness_viscosity | 0.860 (0.803–0.897) | **pass** | 0.732 (0.627–0.819) | 0.039 | 0.088 (0.076–0.102) | +0.038 |
| serving_temp | 0.975 (0.962–0.983) | **pass** | 0.978 (0.948–0.995) | 0.023 | 0.059 (0.051–0.069) | −0.016 |
| funky_ferment | 0.899 (0.828–0.937) | **pass** | 0.774 (0.663–0.849) | 0.042 | 0.076 (0.063–0.089) | +0.040 |
| bitter | 0.826 (0.708–0.889) | **pass** | 0.509 (0.154–0.763) | 0.026 | 0.070 (0.058–0.084) | +0.042 |

Full table: `outputs/alpha_by_dimension.csv`.

### Paraphrased prompt (reported separately)

| Dimension | α within (prod runs) | α cross (paraphrase vs prod) | Cross − within (95 % CI) |
|---|---:|---:|---|
| sweet | 0.967 | 0.962 | −0.005 (−0.019 to 0.006) |
| salty | 0.945 | 0.913 | **−0.033 (−0.065 to −0.011)** |
| sour_citrus | 0.896 | 0.896 | +0.001 (−0.033 to 0.034) |
| sour_ferment | 0.837 | 0.870 | **+0.033 (0.004 to 0.063)** |
| umami | 0.944 | 0.940 | −0.003 (−0.019 to 0.012) |
| richness | 0.924 | 0.930 | +0.007 (−0.009 to 0.023) |
| chili_heat | 0.928 | 0.934 | +0.005 (−0.016 to 0.024) |
| warm_earthy_spice | 0.916 | 0.930 | +0.014 (−0.005 to 0.035) |
| herbaceous_green | 0.894 | 0.863 | −0.032 (−0.074 to 0.003) |
| allium_pungent | 0.913 | 0.867 | **−0.046 (−0.088 to −0.014)** |
| hardness | 0.732 | 0.640 | **−0.091 (−0.170 to −0.019)** |
| elasticity | 0.731 | 0.675 | −0.057 (−0.160 to 0.032) |
| fracturability | 0.858 | 0.854 | −0.005 (−0.033 to 0.029) |
| adhesiveness_viscosity | 0.860 | 0.866 | +0.007 (−0.030 to 0.039) |
| serving_temp | 0.976 | 0.963 | **−0.013 (−0.026 to −0.004)** |
| funky_ferment | 0.900 | 0.908 | +0.009 (−0.018 to 0.033) |
| bitter | 0.826 | 0.746 | **−0.080 (−0.189 to −0.022)** |

Full table (including α over all 4 runs and the mean paraphrase − production shift): `outputs/paraphrase_by_dimension.csv`.

## 5. Reading

- **Verdicts (pre-registered rule): 15 pass, 2 coarse only (hardness, elasticity), 0 fail.** Hardness and elasticity may be used only in 3–4 bins. Hardness was already flagged in the audit (§6: likely replace by the categorical texture class); this result supports that.
- **The two "coarse" dimensions are also the most prompt-sensitive.** Hardness drops to α 0.64 when the wording changes (below the 0.667 line), elasticity to 0.68.
- **bitter passes on the interval scale but is weak once binned** (4-bin α 0.51, CI 0.15–0.76). Most dishes sit at 0–0.1, and the interval α is carried by a few clearly bitter dishes. It also loses 0.08 under the paraphrase. That fits the audit's view that bitter works better as a binary "noticeably bitter" flag. Binned α is a secondary measure and does not change the verdict.
- **sour_ferment passes** (0.84, CI 0.74–0.89). Its 4-bin α is weaker (0.59), and it is the only dimension where the paraphrase *raised* agreement.
- **The new prompt does not reproduce the catalog.** The 3-run mean differs from the catalog value by 0.05–0.10 on average (0.16 for fracturability), with systematic shifts: sour_citrus +0.08, sour_ferment +0.08, warm spice +0.06, elasticity −0.07, richness −0.04. The catalog was labelled with a different, lost prompt, an unknown model, in regional batches, and then partly recalibrated by rule (salty, hardness, fracturability). So drift mixes all of these and says nothing about which values are right.
- **serving_temp is the most consistent dimension (0.975)** but the audit dropped it from the taste vector for other reasons (no region signal, duplicates meal role). Consistency does not change that.

## 6. Limitations

- **The study tests a new prompt, not the one that produced the catalog.** The original labelling script (`label_pipeline.py`) is listed as missing in the backup (`pkg/MISSING_FILES.md`), and no copy of its prompt exists. The prompt in `analysis/llm_consistency/prompt.py` was written from the schema v2 definitions, the rubric anchors and the boundary rules. The result therefore applies to the **next** labelling run if it uses this prompt, model and settings. It does not certify the existing catalog values.
- **Consistency is not validity.** See §1. Study 7b is still needed.
- **Settings matter.** The result holds for `deepseek-flash`, non-thinking, temperature 1.0. Lower temperature would raise α mechanically; thinking mode or another model would need a new run. `deepseek-flash` is an alias: DeepSeek may move it to a newer model. Every raw record stores the returned model id and system fingerprint, so a change can be detected.
- **Runs are not independent raters.** Three samples from one model share its biases; α measures sampling noise, not disagreement between different judges.
- **Dishes are not fully independent** (variants of one concept), so the CIs are slightly too narrow, as in the audit.
- **Range of the sample.** The sample was drawn to cover each dimension's range in the catalog, but salty, hardness and adhesiveness have few or no zeros, as noted in §7a of the audit.
- **4-bin edges** (0 / < 0.35 / < 0.65 / ≥ 0.65) are one fixed choice, set before the run. Other edges would give other binned α values.

## 7. Reproduce

```
uv run --project analysis pytest analysis/llm_consistency -q                      # tests (no network)
uv run --project analysis python analysis/llm_consistency/run.py --pilot 5        # 5-dish pilot (needs DEEPSEEK_API_KEY)
uv run --project analysis python analysis/llm_consistency/run.py                  # 3 runs + paraphrase, resumable
uv run --project analysis python analysis/llm_consistency/analyse.py              # tables, figure (about 45 s)
```

`run.py` reads `DEEPSEEK_API_KEY` from the environment or from the main checkout's git-ignored `.env` (`--env-file` to override) and never prints it. It skips dishes that already have a successful record, so a rerun after a crash does not re-bill finished calls.
