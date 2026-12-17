# analysis

Statistics scripts and notebooks. Write-ups go to `docs/research/`.

- `worldcuisines_overlap/`: overlap check between our catalog and WorldCuisines `food-kb`
  (report: `docs/research/2026-12-17-worldcuisines-overlap.md`). Large regenerable outputs are git-ignored;
  the hand-checked `precision_sample.csv`, `precision_summary.csv` and `stats.json` are kept.
  Known issue: `match.py` still reads inputs from the backup folder outside the repo (see `docs/known-issues.md`).
