# analysis

Statistics scripts and notebooks. Write-ups go to `docs/research/`.

- `worldcuisines_overlap/`: overlap check between our catalog and WorldCuisines `food-kb`
  (report: `docs/research/2026-12-17-worldcuisines-overlap.md`). Large regenerable outputs are git-ignored;
  the hand-checked `precision_sample.csv`, `precision_summary.csv` and `stats.json` are kept.
  `match.py` reads the catalog from `data/seed/catalog/`; only `near_duplicates_v2.csv` still comes from the
  backup folder outside the repo (see `docs/known-issues.md`).
- `llm_consistency/`: LLM self-consistency study of the 17 dimensions (issue #21; report:
  `docs/research/2026-12-18-llm-self-consistency.md`). `run.py` calls the DeepSeek API (resumable; raw replies go to
  git-ignored `data/llm_consistency/`), `analyse.py` writes the tables in `outputs/`.
- `annotation_pilot/`: single-rater pilot of the human annotation study, the owner's scores against the LLM 3-run
  mean (report: `docs/research/2026-12-20-annotation-pilot.md`). Inputs are passed as arguments (the owner export is
  study data and stays outside the repo); `outputs/` holds per-dimension aggregates only.
- `annotation_v2/`: picks the 20 dishes of the human annotation study v2 from the planned 40 (pre-registered rule
  in `docs/research/2026-12-20-annotation-v2-protocol.md`); `select_sample.py` writes the sample and its coverage
  table to `outputs/`. `analyse_band_rank.py` compares one rater's band-rank scores with the LLM and with their
  earlier 0–10 scores (report: `docs/research/2026-12-21-annotation-band-rank-results.md`); inputs are passed as
  arguments, `outputs/` holds per-dimension aggregates only.
