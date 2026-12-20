"""Single-rater annotation pilot: the owner's scores against the LLM 3-run mean (AC-11-21, pilot only).

Pre-registered in docs/research/2026-12-20-annotation-pilot.md (committed before any number existed):
- 16 dimensions on 0-10: Spearman rho owner vs LLM mean (95 % percentile bootstrap CI over dishes, 10,000 resamples,
  seed 20261220), interval Krippendorff alpha of the two as coders, mean signed difference owner - LLM, owner spread;
- serving temperature (5 categories): exact match, within-one rate, quadratic-weighted Cohen's kappa;
- flag: "LLM likely off" when the CI upper bound < 0.5, "agrees" when the CI lower bound >= 0.5, else unclear;
- the section 7b checks one rater allows: bitter dishes >= 5, and the merge-pair correlations owner vs LLM.

Scale mapping: LLM values are on 0-1 and are multiplied by 10; the LLM serving_temp (0-1, anchors at 0, 0.25, 0.5,
0.75, 1) becomes category round(4 x mean). The owner's `serving_temperature` key is renamed to `serving_temp`.

Inputs are passed as arguments; the owner export is study data and stays outside the repo. Outputs are aggregate
tables only (one row per dimension or pair), never a per-dish owner value.

Run from the repo root:
    uv run --project analysis python analysis/annotation_pilot/analyse.py --owner <owner_annotations.csv> \
        --llm-raw <data/llm_consistency/raw>
"""

from __future__ import annotations

import argparse
import json
import sys
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import rankdata

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE.parent / "dim_audit"))
sys.path.insert(0, str(HERE.parent / "llm_consistency"))
from krippendorff_alpha import alpha  # noqa: E402,F401  (alpha_rows is tested against it)
from prompt import DIMS  # noqa: E402

TEMP = "serving_temp"
OWNER_TEMP_KEY = "serving_temperature"
SCALE_DIMS = [d for d in DIMS if d != TEMP]
N_TEMP_CATEGORIES = 5
RUNS = ["run1", "run2", "run3"]
PAIRS = [
    ("umami", "funky_ferment"),
    ("umami", "salty"),
    ("funky_ferment", "salty"),
    ("chili_heat", "allium_pungent"),
]
N_BOOT, SEED = 10_000, 20261220
THRESHOLD = 0.5
BITTER_HIGH = 5.0
FLAG_OFF, FLAG_AGREES, FLAG_UNCLEAR = "LLM likely off", "agrees", "unclear, needs more raters"

RAW = REPO / "data" / "llm_consistency" / "raw"
SAMPLE = REPO / "analysis" / "dim_audit" / "outputs" / "planned_human_annotation_sample_40.csv"
OUT = HERE / "outputs"


# --- inputs ------------------------------------------------------------------------------


def load_owner(path: Path) -> pd.DataFrame:
    """Long export (dish_id, dimension, value, sure) -> wide frame, one row per dish, DIMS columns, nan = not judged."""
    df = pd.read_csv(path)
    df["dimension"] = df["dimension"].replace({OWNER_TEMP_KEY: TEMP})
    unknown = sorted(set(df["dimension"]) - set(DIMS))
    if unknown:
        raise ValueError(f"unknown dimension(s) in owner export: {unknown}")
    wide = df.pivot(index="dish_id", columns="dimension", values="value").astype(float)
    return wide.reindex(columns=DIMS)


def load_records(raw_dir: Path) -> list[dict]:
    recs = []
    for path in sorted(Path(raw_dir).glob("*.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                recs.append(json.loads(line))
    return recs


def llm_means(records: list[dict], runs: list[str] = RUNS) -> pd.DataFrame:
    """Mean over the production runs per dish and dimension, on the LLM's 0-1 scale. Failed calls and nulls skipped."""
    rows = []
    for r in records:
        if r.get("ok") and r.get("run") in runs:
            for dim in DIMS:
                v = r["values"].get(dim)
                if v is not None:
                    rows.append((r["dish_id"], dim, float(v)))
    df = pd.DataFrame(rows, columns=["dish_id", "dimension", "value"])
    return df.pivot_table(index="dish_id", columns="dimension", values="value", aggfunc="mean").reindex(columns=DIMS)


def temp_category(x: np.ndarray) -> np.ndarray:
    """LLM serving_temp on 0-1 -> category index 0-4 (frozen, chilled, room, warm, hot); halves round to even."""
    return np.rint(4 * np.asarray(x, dtype=float))


def llm_on_owner_scale(means: pd.DataFrame) -> pd.DataFrame:
    out = means.copy()
    for dim in out.columns:
        out[dim] = temp_category(out[dim]) if dim == TEMP else out[dim] * 10
    return out


def join(owner: pd.DataFrame, llm: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    ids = [d for d in owner.index if d in llm.index]
    return owner.loc[ids], llm.loc[ids]


# --- statistics (rows = bootstrap resamples, columns = dishes) ---------------------------


def spearman_rows(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Spearman rho per row (average ranks for ties); nan where either row is constant."""
    rx, ry = rankdata(x, axis=1), rankdata(y, axis=1)
    rx = rx - rx.mean(axis=1, keepdims=True)
    ry = ry - ry.mean(axis=1, keepdims=True)
    den = np.sqrt((rx**2).sum(axis=1) * (ry**2).sum(axis=1))
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(den > 0, (rx * ry).sum(axis=1) / np.where(den > 0, den, 1), np.nan)


def alpha_rows(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Interval Krippendorff alpha for two coders with no missing values, per row (same as krippendorff_alpha)."""
    n_units = x.shape[1]
    nv = 2 * n_units
    d_o = ((x - y) ** 2).sum(axis=1) / n_units
    allv = np.concatenate([x, y], axis=1)
    d_e = (2 * nv * (allv**2).sum(axis=1) - 2 * allv.sum(axis=1) ** 2) / (nv * (nv - 1))
    with np.errstate(invalid="ignore", divide="ignore"):
        out = 1.0 - d_o / d_e
    return np.where(d_e > 0, out, np.where(d_o == 0, 1.0, np.nan))


def weighted_kappa(a: np.ndarray, b: np.ndarray, k: int = N_TEMP_CATEGORIES) -> float:
    """Quadratic-weighted Cohen's kappa over categories 0..k-1."""
    a, b = np.asarray(a, dtype=int), np.asarray(b, dtype=int)
    obs = np.zeros((k, k))
    np.add.at(obs, (a, b), 1.0)
    obs /= obs.sum()
    exp = np.outer(obs.sum(axis=1), obs.sum(axis=0))
    i, j = np.indices((k, k))
    w = (i - j) ** 2 / (k - 1) ** 2
    num, den = (w * obs).sum(), (w * exp).sum()
    if den == 0:
        return 1.0 if num == 0 else float("nan")
    return float(1.0 - num / den)


def boot_indices(n: int, n_boot: int, seed: int) -> np.ndarray:
    return np.random.default_rng(seed).integers(0, n, size=(n_boot, n))


def ci(stats: np.ndarray) -> tuple[float, float]:
    stats = np.asarray(stats, dtype=float)
    if not np.isfinite(stats).any():
        return float("nan"), float("nan")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        lo, hi = np.nanpercentile(stats, [2.5, 97.5])
    return float(lo), float(hi)


def flag(lo: float, hi: float) -> str:
    """Pre-registered screening flag from a 95 % CI (rho, or weighted kappa for serving temperature)."""
    if np.isfinite(hi) and hi < THRESHOLD:
        return FLAG_OFF
    if np.isfinite(lo) and lo >= THRESHOLD:
        return FLAG_AGREES
    return FLAG_UNCLEAR


# --- tables ------------------------------------------------------------------------------


def _pairs(owner: pd.DataFrame, llm: pd.DataFrame, dim: str) -> tuple[np.ndarray, np.ndarray]:
    mask = owner[dim].notna() & llm[dim].notna()
    return owner.loc[mask, dim].to_numpy(float), llm.loc[mask, dim].to_numpy(float)


def _scale_row(x: np.ndarray, y: np.ndarray, idx: np.ndarray) -> dict:
    xb, yb = x[idx], y[idx]
    rho = float(spearman_rows(x[None], y[None])[0])
    rho_lo, rho_hi = ci(spearman_rows(xb, yb))
    a = float(alpha_rows(x[None], y[None])[0])
    a_lo, a_hi = ci(alpha_rows(xb, yb))
    d_lo, d_hi = ci((xb - yb).mean(axis=1))
    return {
        "rho": rho,
        "rho_ci_low": rho_lo,
        "rho_ci_high": rho_hi,
        "flag": flag(rho_lo, rho_hi),
        "alpha": a,
        "alpha_ci_low": a_lo,
        "alpha_ci_high": a_hi,
        "mean_diff": float((x - y).mean()),
        "mean_diff_ci_low": d_lo,
        "mean_diff_ci_high": d_hi,
        "owner_mean": float(x.mean()),
        "llm_mean": float(y.mean()),
        "owner_sd": float(x.std(ddof=1)),
        "llm_sd": float(y.std(ddof=1)),
        "owner_distinct": int(np.unique(x).size),
        "owner_zero_share": float((x == 0).mean()),
        "llm_below_half_share": float((y < 0.5).mean()),
    }


def _temp_row(x: np.ndarray, y: np.ndarray, idx: np.ndarray) -> dict:
    kappa = weighted_kappa(x, y)
    k_lo, k_hi = ci(np.array([weighted_kappa(x[i], y[i]) for i in idx]))
    return {
        "exact_match": float((x == y).mean()),
        "within_one": float((np.abs(x - y) <= 1).mean()),
        "kappa_w": kappa,
        "kappa_w_ci_low": k_lo,
        "kappa_w_ci_high": k_hi,
        "flag": flag(k_lo, k_hi),
        "mean_diff": float((x - y).mean()),
        "owner_mean": float(x.mean()),
        "llm_mean": float(y.mean()),
        "owner_distinct": int(np.unique(x).size),
        "owner_zero_share": float((x == 0).mean()),
    }


def dimension_table(owner: pd.DataFrame, llm: pd.DataFrame, n_boot: int = N_BOOT, seed: int = SEED) -> pd.DataFrame:
    """One row per dimension. Each dimension draws its resamples over its own dishes with the same seed, so
    dimensions with the same dishes share the same resample indices."""
    rows = []
    for dim in DIMS:
        x, y = _pairs(owner, llm, dim)
        idx = boot_indices(len(x), n_boot, seed)
        stats = _temp_row(x, y, idx) if dim == TEMP else _scale_row(x, y, idx)
        rows.append({"dimension": dim, "scale": "category 0-4" if dim == TEMP else "0-10", "n_dishes": len(x), **stats})
    cols = ["dimension", "scale", "n_dishes", "rho", "rho_ci_low", "rho_ci_high", "flag"]
    df = pd.DataFrame(rows)
    return df[cols + [c for c in df.columns if c not in cols]]


def pair_table(owner: pd.DataFrame, llm: pd.DataFrame, n_boot: int = N_BOOT, seed: int = SEED) -> pd.DataFrame:
    """Section 7b merge pairs: rho between two dimensions over the owner's scores and over the LLM means."""
    rows = []
    for a, b in PAIRS:
        mask = owner[a].notna() & owner[b].notna() & llm[a].notna() & llm[b].notna()
        oa, ob = owner.loc[mask, a].to_numpy(float), owner.loc[mask, b].to_numpy(float)
        la, lb = llm.loc[mask, a].to_numpy(float), llm.loc[mask, b].to_numpy(float)
        idx = boot_indices(len(oa), n_boot, seed)
        o_boot, l_boot = spearman_rows(oa[idx], ob[idx]), spearman_rows(la[idx], lb[idx])
        o_rho = float(spearman_rows(oa[None], ob[None])[0])
        l_rho = float(spearman_rows(la[None], lb[None])[0])
        o_lo, o_hi = ci(o_boot)
        l_lo, l_hi = ci(l_boot)
        d_lo, d_hi = ci(o_boot - l_boot)
        rows.append(
            {
                "dim_a": a,
                "dim_b": b,
                "n_dishes": int(mask.sum()),
                "owner_rho": o_rho,
                "owner_rho_ci_low": o_lo,
                "owner_rho_ci_high": o_hi,
                "llm_rho": l_rho,
                "llm_rho_ci_low": l_lo,
                "llm_rho_ci_high": l_hi,
                "owner_minus_llm": o_rho - l_rho,
                "owner_minus_llm_ci_low": d_lo,
                "owner_minus_llm_ci_high": d_hi,
            }
        )
    return pd.DataFrame(rows)


def summary(owner: pd.DataFrame, llm: pd.DataFrame, n_boot: int, seed: int) -> dict:
    ob, lb = _pairs(owner, llm, "bitter")
    return {
        "n_dishes": len(owner),
        "n_owner_values": int(owner.notna().sum().sum()),
        "llm_runs": RUNS,
        "llm_scale": "0-1 multiplied by 10; serving_temp mapped to round(4 x mean)",
        "n_boot": n_boot,
        "seed": seed,
        "bitter_n_dishes": len(ob),
        "bitter_owner_ge_5": int((ob >= BITTER_HIGH).sum()),
        "bitter_llm_mean_ge_5": int((lb >= BITTER_HIGH).sum()),
    }


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--owner", type=Path, required=True, help="owner export CSV (study data, outside the repo)")
    ap.add_argument("--llm-raw", type=Path, default=RAW, help="directory of the self-consistency raw *.jsonl")
    ap.add_argument("--sample", type=Path, default=SAMPLE, help="the 40-dish annotation sample CSV")
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--n-boot", type=int, default=N_BOOT)
    args = ap.parse_args(argv)

    owner = load_owner(args.owner)
    sample_ids = set(pd.read_csv(args.sample)["dish_id"])
    outside = sorted(set(owner.index) - sample_ids)
    if outside:
        raise ValueError(f"{len(outside)} owner dish(es) not in the sample")
    llm = llm_on_owner_scale(llm_means(load_records(args.llm_raw)))
    owner, llm = join(owner, llm)

    args.out.mkdir(parents=True, exist_ok=True)
    table = dimension_table(owner, llm, n_boot=args.n_boot)
    table.round(4).to_csv(args.out / "owner_vs_llm_by_dimension.csv", index=False)
    pairs = pair_table(owner, llm, n_boot=args.n_boot)
    pairs.round(4).to_csv(args.out / "pair_checks.csv", index=False)
    (args.out / "summary.json").write_text(json.dumps(summary(owner, llm, args.n_boot, SEED), indent=2) + "\n")

    with pd.option_context("display.width", 200, "display.max_columns", 30):
        print(
            table[["dimension", "n_dishes", "rho", "rho_ci_low", "rho_ci_high", "flag", "alpha", "mean_diff"]].round(3)
        )
        print(pairs.round(3))


if __name__ == "__main__":
    main()
