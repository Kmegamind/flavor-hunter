"""Analysis of the LLM self-consistency study (issue #21, AC-11-20).

Reads the raw JSONL written by run.py (data/llm_consistency/raw/, git-ignored) and writes
analysis/llm_consistency/outputs/{alpha_by_dimension.csv, paraphrase_by_dimension.csv, run_summary.json}
plus a figure in docs/research/figures/llm-self-consistency/.

Pre-registered (audit doc section 7a, fixed before any output existed):
- interval Krippendorff's alpha per dimension across the 3 production runs, 95 % percentile bootstrap CI
  from 2,000 resamples of dishes (seeded; the same resample indices for every dimension);
- verdict: pass = alpha >= 0.80 and CI lower bound >= 0.667; coarse = alpha >= 0.667 otherwise
  (this includes alpha >= 0.80 with a lower bound < 0.667: it misses the pass rule); fail = alpha < 0.667;
- secondary: alpha after binning to 4 levels (0: < 0.025; low: < 0.35; mid: < 0.65; high: >= 0.65),
  and the mean absolute drift of the 3-run mean from the catalog value (bootstrap CI);
- paraphrase run reported separately: mean 2-coder alpha between the paraphrase run and each production run
  ("cross") vs the mean pairwise alpha among production runs ("within"), with a CI on the difference.

Run from the repo root:
    uv run --project analysis python analysis/llm_consistency/analyse.py
"""

from __future__ import annotations

import argparse
import itertools
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "dim_audit"))
from krippendorff_alpha import alpha  # noqa: E402
from prompt import DIMS  # noqa: E402

REPO = HERE.parents[1]
RAW = REPO / "data" / "llm_consistency" / "raw"
OUT = HERE / "outputs"
FIG = REPO / "docs" / "research" / "figures" / "llm-self-consistency"
SAMPLE = REPO / "analysis" / "dim_audit" / "outputs" / "planned_llm_consistency_sample_100.csv"

PASS_ALPHA, PASS_LOW, COARSE_ALPHA = 0.80, 0.667, 0.667
N_BOOT, SEED = 2000, 20261218
RUNS = ["run1", "run2", "run3"]
PARA = "paraphrase"


def verdict(point: float, lo: float) -> str:
    if not np.isfinite(point):
        return "fail"
    if point >= PASS_ALPHA and lo >= PASS_LOW:
        return "pass"
    if point >= COARSE_ALPHA:
        return "coarse"
    return "fail"


def bin4(values: np.ndarray) -> np.ndarray:
    v = np.asarray(values, dtype=float)
    out = np.select([v < 0.025, v < 0.35, v < 0.65], [0.0, 1.0, 2.0], default=3.0)
    return np.where(np.isnan(v), np.nan, out)


def rating_matrix(records: list[dict], dim: str, runs: list[str], dish_ids: list[str]) -> np.ndarray:
    """rows = runs, columns = dishes; failed calls and nulls are missing (nan). Last ok record wins."""
    col = {d: j for j, d in enumerate(dish_ids)}
    row = {r: i for i, r in enumerate(runs)}
    m = np.full((len(runs), len(dish_ids)), np.nan)
    for rec in records:
        if rec.get("ok") and rec["run"] in row and rec["dish_id"] in col:
            v = rec["values"].get(dim)
            m[row[rec["run"]], col[rec["dish_id"]]] = np.nan if v is None else float(v)
    return m


def _boot_indices(n: int, n_boot: int, seed: int) -> np.ndarray:
    return np.random.default_rng(seed).integers(0, n, size=(n_boot, n))


def _ci(stats: np.ndarray) -> tuple[float, float]:
    lo, hi = np.nanpercentile(stats, [2.5, 97.5])
    return float(lo), float(hi)


def dimension_table(
    records: list[dict],
    dish_ids: list[str],
    runs: list[str] = RUNS,
    catalog: dict | None = None,
    n_boot: int = N_BOOT,
    seed: int = SEED,
) -> pd.DataFrame:
    idx = _boot_indices(len(dish_ids), n_boot, seed)
    rows = []
    for dim in DIMS:
        m = rating_matrix(records, dim, runs, dish_ids)
        point = alpha(m)
        boot = np.array([alpha(m[:, i]) for i in idx])
        lo, hi = _ci(boot)
        mb = bin4(m)
        a_bin = alpha(mb)
        bin_lo, bin_hi = _ci(np.array([alpha(mb[:, i]) for i in idx]))
        row = {
            "dimension": dim,
            "alpha": point,
            "ci_low": lo,
            "ci_high": hi,
            "verdict": verdict(point, lo),
            "alpha_bin4": a_bin,
            "bin4_ci_low": bin_lo,
            "bin4_ci_high": bin_hi,
            "n_dishes": int((np.sum(~np.isnan(m), axis=0) >= 2).sum()),
            "n_missing_values": int(np.isnan(m).sum()),
            "run_mean_sd": float(np.nanstd(np.nanmean(m, axis=0))),
            "within_dish_sd": float(np.nanmean(np.nanstd(m, axis=0))),
            "drift_mean_abs": np.nan,
            "drift_ci_low": np.nan,
            "drift_ci_high": np.nan,
            "drift_mean_signed": np.nan,
        }
        if catalog is not None:
            cat = np.array([float(catalog[dim][d]) for d in dish_ids])
            with np.errstate(all="ignore"):
                diff = np.nanmean(m, axis=0) - cat
            ad = np.abs(diff)
            row["drift_mean_abs"] = float(np.nanmean(ad))
            row["drift_mean_signed"] = float(np.nanmean(diff))
            row["drift_ci_low"], row["drift_ci_high"] = _ci(np.array([np.nanmean(ad[i]) for i in idx]))
        rows.append(row)
    return pd.DataFrame(rows)


def _pair_alpha(m: np.ndarray, pairs: list[tuple[int, int]]) -> float:
    return float(np.mean([alpha(m[[a, b]]) for a, b in pairs]))


def paraphrase_table(
    records: list[dict],
    dish_ids: list[str],
    runs: list[str] = RUNS,
    para_run: str = PARA,
    n_boot: int = N_BOOT,
    seed: int = SEED,
) -> pd.DataFrame:
    idx = _boot_indices(len(dish_ids), n_boot, seed)
    k = len(runs)
    within = list(itertools.combinations(range(k), 2))
    cross = [(i, k) for i in range(k)]
    rows = []
    for dim in DIMS:
        m = rating_matrix(records, dim, [*runs, para_run], dish_ids)
        a_w, a_c = _pair_alpha(m, within), _pair_alpha(m, cross)
        deltas = np.array([_pair_alpha(m[:, i], cross) - _pair_alpha(m[:, i], within) for i in idx])
        lo, hi = _ci(deltas)
        para, prod_mean = m[k], np.nanmean(m[:k], axis=0)
        rows.append(
            {
                "dimension": dim,
                "alpha_within": a_w,
                "alpha_cross": a_c,
                "delta": a_c - a_w,
                "delta_ci_low": lo,
                "delta_ci_high": hi,
                "alpha_all4": alpha(m),
                "para_minus_prod_mean": float(np.nanmean(para - prod_mean)),
            }
        )
    return pd.DataFrame(rows)


def load_records(raw_dir: Path) -> list[dict]:
    recs = []
    for path in sorted(Path(raw_dir).glob("*.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                recs.append(json.loads(line))
    return recs


def run_summary(records: list[dict]) -> dict:
    from run import cost_usd

    out = {}
    for run in sorted({r["run"] for r in records}):
        rs = [r for r in records if r["run"] == run]
        usage: dict = {}
        for r in rs:
            for k, v in (r.get("usage") or {}).items():
                usage[k] = usage.get(k, 0) + v
        out[run] = {
            "records": len(rs),
            "ok_dishes": len({r["dish_id"] for r in rs if r["ok"]}),
            "failed_records": sum(not r["ok"] for r in rs),
            "parse_retries": sum(r.get("attempts", 1) - 1 for r in rs),
            "null_values": sum(v is None for r in rs if r["ok"] for v in r["values"].values()),
            "models_returned": sorted({str(r.get("model_returned")) for r in rs}),
            "system_fingerprints": sorted({str(r.get("system_fingerprint")) for r in rs}),
            "prompt_hashes": sorted({r["prompt_hash"] for r in rs}),
            "params": rs[0]["params"] if rs else None,
            "usage": usage,
            "cost_usd_peak_upper_bound": round(cost_usd(usage), 4),
            "first_timestamp": min(r["timestamp"] for r in rs),
            "last_timestamp": max(r["timestamp"] for r in rs),
        }
    return out


def _figure(table: pd.DataFrame, path: Path) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    t = table.sort_values("alpha")
    color = {"pass": "#257de0", "coarse": "#f47230", "fail": "#c42e2f"}
    fig, ax = plt.subplots(figsize=(7.5, 6))
    y = np.arange(len(t))
    for yi, (_, r) in zip(y, t.iterrows(), strict=True):
        ax.plot([r.ci_low, r.ci_high], [yi, yi], color="#999999", lw=2)
        ax.plot(r.alpha, yi, "o", color=color[r.verdict], ms=7, label=r.verdict)
    ax.axvline(PASS_ALPHA, color="#666666", ls="--", lw=1)
    ax.axvline(COARSE_ALPHA, color="#666666", ls=":", lw=1)
    ax.set_yticks(y, t.dimension)
    ax.set_xlabel("Interval Krippendorff's alpha across 3 runs (95% bootstrap CI)")
    ax.set_xlim(min(0.0, float(t.ci_low.min()) - 0.05), 1.0)
    handles, labels = ax.get_legend_handles_labels()
    uniq = dict(zip(labels, handles, strict=True))
    ax.legend(uniq.values(), uniq.keys(), loc="lower right", frameon=False)
    ax.set_title("LLM self-consistency per dimension (n = 100 dishes)")
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    fig.tight_layout()
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=150)
    plt.close(fig)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", type=Path, default=RAW)
    ap.add_argument("--n-boot", type=int, default=N_BOOT)
    args = ap.parse_args()

    sample = pd.read_csv(SAMPLE)
    ids = sample["dish_id"].tolist()
    catalog = {d: dict(zip(ids, sample[d], strict=True)) for d in DIMS}
    records = [r for r in load_records(args.raw) if r["run"] != "pilot"]

    OUT.mkdir(parents=True, exist_ok=True)
    table = dimension_table(records, ids, RUNS, catalog, n_boot=args.n_boot)
    table.round(4).to_csv(OUT / "alpha_by_dimension.csv", index=False)
    para = paraphrase_table(records, ids, RUNS, PARA, n_boot=args.n_boot)
    para.round(4).to_csv(OUT / "paraphrase_by_dimension.csv", index=False)
    summary = {"runs": run_summary(records), "n_boot": args.n_boot, "seed": SEED}
    (OUT / "run_summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    _figure(table, FIG / "fig1_alpha_by_dimension.png")
    print(table[["dimension", "alpha", "ci_low", "ci_high", "verdict", "alpha_bin4", "drift_mean_abs"]].round(3))
    print(para[["dimension", "alpha_within", "alpha_cross", "delta", "delta_ci_low", "delta_ci_high"]].round(3))


if __name__ == "__main__":
    main()
