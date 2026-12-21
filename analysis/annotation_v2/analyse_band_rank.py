"""Band-and-rank annotation study v2, single rater: the owner's band-rank scores against the LLM and against the
owner's own earlier 0-10 scores (AC-11-21, AC-11-34).

Plan: docs/research/2026-12-21-annotation-band-rank-results.md sections 1-4, which apply the pre-registered
protocol docs/research/2026-12-20-annotation-v2-protocol.md section 4 to what one rater allows, and were committed
before this script was run on the study data:
- validity (protocol item 2): Spearman rho, owner band-rank score vs LLM 3-run mean, 95 % percentile bootstrap CI
  over dishes (10,000 resamples, seed 20261220), with the pilot's screening flag (CI upper < 0.5 "LLM likely off",
  CI lower >= 0.5 "agrees", else unclear);
- method check (protocol item 4): Spearman rho, band-rank score vs the owner's 0-10 score on the same dishes, CI;
- section 7b checks one rater allows: bitter dishes >= 5/10 (rule: >= 3 of 20), merge-pair rho (hint at >= 0.8);
- descriptive, no pass bar: band agreement (exact, within one band, quadratic-weighted kappa over the 5 bands)
  with the LLM and with the 0-10 scores, range use per dimension, how sure, and the change in rho vs the LLM between
  the two methods on the same dishes (paired bootstrap CI).
Serving temperature (5 categories) uses exact match, within one and weighted kappa instead of rho.

Inputs are passed as arguments: the owner exports are study data and stay outside the repo. Outputs are aggregate
tables only (one row per dimension or pair), never a per-dish owner value.

Run from the repo root:
    uv run --project analysis python analysis/annotation_v2/analyse_band_rank.py \
        --band-rank <owner_band_rank.csv> --v1 <owner_annotations.csv> --llm-raw <data/llm_consistency/raw>
"""

from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]

# The pilot's statistics are reused unchanged (same bootstrap, rho, alpha, kappa and flag code). Loaded by path
# because analysis/llm_consistency/ also has a module named analyse.
_spec = importlib.util.spec_from_file_location("annotation_pilot_analyse", HERE.parent / "annotation_pilot" / "analyse.py")
pilot = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pilot)

DIMS, TEMP, SCALE_DIMS = pilot.DIMS, pilot.TEMP, pilot.SCALE_DIMS
N_BOOT, SEED = pilot.N_BOOT, pilot.SEED
PAIRS = pilot.PAIRS
METHOD = "band-rank-v1"
BITTER_HIGH, BITTER_RULE = 5.0, 3  # protocol section 4: >= 3 of 20 dishes at >= 5/10
MERGE_SIGNAL = 0.8

RAW = REPO / "data" / "llm_consistency" / "raw"
SAMPLE = HERE / "outputs" / "annotation_sample_20.csv"
OUT = HERE / "outputs"

# Bands of the band-rank method (apps/web/src/features/study/annotation/band-rank.ts): key, lo, hi.
BANDS = [("none", 0, 0), ("little", 1, 3), ("clear", 4, 6), ("strong", 7, 9), ("extreme", 10, 10)]
BAND_KEYS = [b[0] for b in BANDS]
BAND_INDEX = {k: i for i, k in enumerate(BAND_KEYS)}


# --- the derived score and the band of a 0-10 value --------------------------------------


def derive_score(band: str, position: float | None, band_size: float | None) -> float:
    """Same rule as deriveScore in band-rank.ts: position 0 = most; hi - i (hi - lo) / (n - 1); n = 1 -> middle."""
    lo, hi = {k: (lo, hi) for k, lo, hi in BANDS}[band]
    if lo == hi:
        return float(lo)
    n, i = int(band_size), int(position)
    if not 0 <= i < n:
        raise ValueError(f"position {i} of {n}")
    return (lo + hi) / 2 if n == 1 else hi - i * (hi - lo) / (n - 1)


def band_of(score: np.ndarray) -> np.ndarray:
    """Band index 0-4 of a 0-10 value: < 0.5 none, < 3.5 a little, < 6.5 clear, < 9.5 strong, else extreme.
    Integers fall in the band that holds them; a continuous LLM mean goes to the band of its nearest integer."""
    s = np.asarray(score, dtype=float)
    return np.digitize(s, [0.5, 3.5, 6.5, 9.5])


# --- inputs ------------------------------------------------------------------------------


def load_band_rank(path: Path) -> tuple[pd.DataFrame, pd.DataFrame, pd.Series]:
    """Export (dish_id, dimension, band, position, band_size, category, score, method, sure, eaten) ->
    (wide score frame, wide band-index frame, how sure per dimension). Serving temperature holds the category.
    Every stored score is checked against derive_score."""
    df = pd.read_csv(path)
    df["dimension"] = df["dimension"].replace({pilot.OWNER_TEMP_KEY: TEMP})
    unknown = sorted(set(df["dimension"]) - set(DIMS))
    if unknown:
        raise ValueError(f"unknown dimension(s): {unknown}")
    methods = set(df["method"])
    if methods != {METHOD}:
        raise ValueError(f"expected only {METHOD}, got {sorted(methods)}")
    if "eaten" in df and (~df["eaten"].astype(str).str.lower().eq("true")).any():
        raise ValueError("answers for a dish marked not eaten")
    scale = df[df["dimension"] != TEMP].copy()
    derived = [derive_score(b, p, n) for b, p, n in zip(scale["band"], scale["position"], scale["band_size"])]
    bad = ~np.isclose(scale["score"].to_numpy(float), derived)
    if bad.any():
        raise ValueError(f"{int(bad.sum())} stored score(s) differ from the derived score")
    df["value"] = np.where(df["dimension"] == TEMP, df["category"], df["score"]).astype(float)
    df["band_index"] = df["band"].map(BAND_INDEX)
    wide = df.pivot(index="dish_id", columns="dimension", values="value").reindex(columns=DIMS)
    bands = df[df["dimension"] != TEMP].pivot(index="dish_id", columns="dimension", values="band_index")
    sure = df.groupby("dimension")["sure"].first().reindex(DIMS)
    return wide, bands.reindex(columns=SCALE_DIMS), sure


# --- statistics --------------------------------------------------------------------------


def _paired(a: pd.DataFrame, b: pd.DataFrame, dim: str) -> tuple[np.ndarray, np.ndarray]:
    ids = [d for d in a.index if d in b.index]
    a, b = a.loc[ids, dim], b.loc[ids, dim]
    mask = a.notna() & b.notna()
    return a[mask].to_numpy(float), b[mask].to_numpy(float)


def band_agreement(x_band: np.ndarray, y_band: np.ndarray, idx: np.ndarray) -> dict:
    """Exact and within-one band agreement, and quadratic-weighted kappa over the 5 bands with a bootstrap CI."""
    k = pilot.weighted_kappa(x_band, y_band, k=len(BANDS))
    lo, hi = pilot.ci(np.array([pilot.weighted_kappa(x_band[i], y_band[i], k=len(BANDS)) for i in idx]))
    return {
        "band_exact": float((x_band == y_band).mean()),
        "band_within_one": float((np.abs(x_band - y_band) <= 1).mean()),
        "band_kappa_w": k,
        "band_kappa_w_ci_low": lo,
        "band_kappa_w_ci_high": hi,
    }


def compare(x: np.ndarray, y: np.ndarray, idx: np.ndarray, temp: bool) -> dict:
    """One method or source against another on the same dishes: the pilot's rows plus band agreement."""
    if temp:
        return pilot._temp_row(x, y, idx)
    row = pilot._scale_row(x, y, idx)
    row.pop("llm_below_half_share")
    return {**row, **band_agreement(band_of(x), band_of(y), idx)}


def _rename(row: dict, other: str) -> dict:
    return {k.replace("owner", "band_rank").replace("llm", other): v for k, v in row.items()}


def versus_table(a: pd.DataFrame, b: pd.DataFrame, other: str, n_boot: int = N_BOOT, seed: int = SEED) -> pd.DataFrame:
    """One row per dimension: a (band-rank scores) against b (LLM mean or the 0-10 scores). Each dimension resamples
    its own dishes with the same seed, as in the pilot."""
    rows = []
    for dim in DIMS:
        x, y = _paired(a, b, dim)
        idx = pilot.boot_indices(len(x), n_boot, seed)
        stats = compare(x, y, idx, dim == TEMP)
        rows.append({"dimension": dim, "scale": "category 0-4" if dim == TEMP else "0-10", "n_dishes": len(x),
                     **_rename(stats, other)})
    df = pd.DataFrame(rows)
    first = ["dimension", "scale", "n_dishes", "rho", "rho_ci_low", "rho_ci_high", "flag"]
    return df[[c for c in first if c in df] + [c for c in df.columns if c not in first]]


def method_change_table(v2: pd.DataFrame, v1: pd.DataFrame, llm: pd.DataFrame, n_boot: int = N_BOOT,
                        seed: int = SEED) -> pd.DataFrame:
    """Per 0-10 dimension, on the dishes both methods scored: rho vs the LLM for the 0-10 method and for band-rank,
    and the difference band-rank - 0-10 with a paired bootstrap CI (same resamples for both)."""
    rows = []
    for dim in SCALE_DIMS:
        ids = [d for d in v2.index if d in v1.index and d in llm.index]
        frame = pd.DataFrame({"v2": v2.loc[ids, dim], "v1": v1.loc[ids, dim], "llm": llm.loc[ids, dim]}).dropna()
        x2, x1, y = (frame[c].to_numpy(float) for c in ("v2", "v1", "llm"))
        idx = pilot.boot_indices(len(y), n_boot, seed)
        r2, r1 = pilot.spearman_rows(x2[idx], y[idx]), pilot.spearman_rows(x1[idx], y[idx])
        p2 = float(pilot.spearman_rows(x2[None], y[None])[0])
        p1 = float(pilot.spearman_rows(x1[None], y[None])[0])
        rows.append({
            "dimension": dim,
            "n_dishes": len(y),
            "rho_v1_vs_llm": p1, "rho_v1_ci_low": pilot.ci(r1)[0], "rho_v1_ci_high": pilot.ci(r1)[1],
            "rho_v2_vs_llm": p2, "rho_v2_ci_low": pilot.ci(r2)[0], "rho_v2_ci_high": pilot.ci(r2)[1],
            "change": p2 - p1, "change_ci_low": pilot.ci(r2 - r1)[0], "change_ci_high": pilot.ci(r2 - r1)[1],
        })
    return pd.DataFrame(rows)


def range_table(v2: pd.DataFrame, v2_bands: pd.DataFrame, v1: pd.DataFrame, sure: pd.Series) -> pd.DataFrame:
    """Per dimension: dishes in each band, distinct scores and SD for band-rank, the same for the 0-10 method on
    the same dishes, and how sure. Counts only, never a per-dish value."""
    rows = []
    ids = [d for d in v2.index if d in v1.index]
    for dim in DIMS:
        x = v2[dim].dropna().to_numpy(float)
        y = v1.loc[ids, dim].dropna().to_numpy(float)
        row = {"dimension": dim, "n_dishes": len(x), "sure": sure.get(dim)}
        if dim == TEMP:
            for c in range(pilot.N_TEMP_CATEGORIES):
                row[f"category_{c}"] = int((x == c).sum())
        else:
            b = v2_bands[dim].dropna().to_numpy(int)
            for i, key in enumerate(BAND_KEYS):
                row[f"band_{key}"] = int((b == i).sum())
            row["bands_used"] = int(np.unique(b).size)
            y_b = band_of(y)
            for i, key in enumerate(BAND_KEYS):
                row[f"v1_band_{key}"] = int((y_b == i).sum())
            row["v1_bands_used"] = int(np.unique(y_b).size)
        row.update({
            "distinct_scores": int(np.unique(x).size),
            "sd": float(x.std(ddof=1)),
            "v1_distinct_scores": int(np.unique(y).size),
            "v1_sd": float(y.std(ddof=1)),
        })
        rows.append(row)
    return pd.DataFrame(rows)


def pair_table(v2: pd.DataFrame, llm: pd.DataFrame, n_boot: int = N_BOOT, seed: int = SEED) -> pd.DataFrame:
    out = pilot.pair_table(v2, llm, n_boot=n_boot, seed=seed)
    out.columns = [c.replace("owner", "band_rank") for c in out.columns]
    out["merge_signal"] = out["band_rank_rho"] >= MERGE_SIGNAL
    return out


def summary(v2: pd.DataFrame, v1: pd.DataFrame, llm: pd.DataFrame, n_boot: int, seed: int) -> dict:
    b = v2["bitter"].dropna()
    return {
        "method": METHOD,
        "n_raters": 1,
        "n_dishes": len(v2),
        "n_answers": int(v2.notna().sum().sum()),
        "n_dishes_with_v1_scores": int(sum(d in v1.index for d in v2.index)),
        "n_dishes_with_llm": int(sum(d in llm.index for d in v2.index)),
        "llm_runs": pilot.RUNS,
        "n_boot": n_boot,
        "seed": seed,
        "bitter_ge_5": int((b >= BITTER_HIGH).sum()),
        "bitter_rule_needs": BITTER_RULE,
        "bitter_llm_mean_ge_5": int((llm.loc[[d for d in b.index if d in llm.index], "bitter"] >= BITTER_HIGH).sum()),
    }


# --- figure ------------------------------------------------------------------------------


def plot_rho(change: pd.DataFrame, method: pd.DataFrame, path: Path) -> None:
    """Per dimension: rho vs the LLM for both methods (same dishes), and rho between the two methods, with CIs."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    dims = change["dimension"].tolist()
    y = np.arange(len(dims))
    m = method.set_index("dimension").loc[dims]
    series = [
        ("0-10 vs LLM", change["rho_v1_vs_llm"], change["rho_v1_ci_low"], change["rho_v1_ci_high"], -0.25, "#8E8E93"),
        ("band-rank vs LLM", change["rho_v2_vs_llm"], change["rho_v2_ci_low"], change["rho_v2_ci_high"], 0.0, "#0A84FF"),
        ("band-rank vs 0-10 (same rater)", m["rho"], m["rho_ci_low"], m["rho_ci_high"], 0.25, "#FF9F0A"),
    ]
    fig, ax = plt.subplots(figsize=(7, 7))
    for label, pt, lo, hi, dy, colour in series:
        pt, lo, hi = (np.asarray(v, dtype=float) for v in (pt, lo, hi))
        ax.errorbar(pt, y + dy, xerr=[pt - lo, hi - pt], fmt="o", ms=4, capsize=2, color=colour, label=label)
    ax.axvline(0.5, color="#C7C7CC", ls="--", lw=1)
    ax.set_yticks(y, dims)
    ax.invert_yaxis()
    ax.set_xlim(-0.5, 1.0)
    ax.set_xlabel("Spearman rho (95 % bootstrap CI), one rater, 20 dishes")
    ax.legend(loc="lower left", fontsize=8, frameon=False)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--band-rank", type=Path, required=True, help="owner band-rank export (outside the repo)")
    ap.add_argument("--v1", type=Path, required=True, help="owner 0-10 export of the pilot (outside the repo)")
    ap.add_argument("--llm-raw", type=Path, default=RAW, help="directory of the self-consistency raw *.jsonl")
    ap.add_argument("--sample", type=Path, default=SAMPLE, help="the 20-dish v2 sample CSV")
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--n-boot", type=int, default=N_BOOT)
    args = ap.parse_args(argv)

    v2, v2_bands, sure = load_band_rank(args.band_rank)
    sample_ids = set(pd.read_csv(args.sample)["dish_id"])
    outside = sorted(set(v2.index) - sample_ids)
    if outside:
        raise ValueError(f"{len(outside)} band-rank dish(es) not in the 20-dish sample")
    v1 = pilot.load_owner(args.v1)
    llm = pilot.llm_on_owner_scale(pilot.llm_means(pilot.load_records(args.llm_raw)))

    args.out.mkdir(parents=True, exist_ok=True)
    vs_llm = versus_table(v2, llm, "llm", n_boot=args.n_boot)
    vs_v1 = versus_table(v2, v1, "v1", n_boot=args.n_boot).drop(columns=["flag"])
    change = method_change_table(v2, v1, llm, n_boot=args.n_boot)
    ranges = range_table(v2, v2_bands, v1, sure)
    pairs = pair_table(v2, llm, n_boot=args.n_boot)
    vs_llm.round(4).to_csv(args.out / "band_rank_vs_llm_by_dimension.csv", index=False)
    vs_v1.round(4).to_csv(args.out / "band_rank_vs_v1_by_dimension.csv", index=False)
    change.round(4).to_csv(args.out / "method_change_vs_llm.csv", index=False)
    ranges.round(4).to_csv(args.out / "range_use_by_dimension.csv", index=False)
    pairs.round(4).to_csv(args.out / "band_rank_pair_checks.csv", index=False)
    (args.out / "band_rank_summary.json").write_text(json.dumps(summary(v2, v1, llm, args.n_boot, SEED), indent=2) + "\n")
    plot_rho(change, vs_v1, args.out / "band_rank_rho.png")

    with pd.option_context("display.width", 220, "display.max_columns", 40):
        print(vs_llm[["dimension", "n_dishes", "rho", "rho_ci_low", "rho_ci_high", "flag", "band_exact"]].round(2)
              if "band_exact" in vs_llm else vs_llm)
        print(vs_v1[["dimension", "n_dishes", "rho", "rho_ci_low", "rho_ci_high", "band_exact"]].round(2))
        print(change.round(2))
        print(ranges.round(2))
        print(pairs.round(2))


if __name__ == "__main__":
    main()
