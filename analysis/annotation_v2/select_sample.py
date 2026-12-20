"""Pick the 20 dishes of annotation study v2 from the planned 40 (AC-11-21, AC-11-34).

The rule is pre-registered in docs/research/2026-12-20-annotation-v2-protocol.md section 2:
hard constraints in priority order (course mix, regions, range coverage, unfamiliar extremes),
then an exact integer program maximising capped coverage + region count with a seeded tie-break.
Only catalog facts and LLM draft values are used; no human rating is read.

Run: uv run --project analysis python analysis/annotation_v2/select_sample.py
"""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import Bounds, LinearConstraint, milp

HERE = Path(__file__).resolve().parent
POOL_CSV = HERE.parent / "dim_audit" / "outputs" / "planned_human_annotation_sample_40.csv"
OUT = HERE / "outputs"
SEED = 20261220

DIMS = [
    "sweet", "salty", "sour_citrus", "sour_ferment", "umami", "richness", "chili_heat",
    "warm_earthy_spice", "herbaceous_green", "allium_pungent", "hardness", "elasticity",
    "fracturability", "adhesiveness_viscosity", "serving_temp", "funky_ferment", "bitter",
]
# The pool has no LLM zeros for these, so no zeros are required (same exceptions as the 40).
NO_ZERO_DIMS = ("salty", "hardness", "adhesiveness_viscosity")
# Dishes the owner reported not having eaten (only the dish ids of the owner export were read).
EXCLUDED_IDS = ("ME-TR-056/ref", "ME-LEV-015/ref", "AF-SC-024/ref")

N_MAIN, N_OTHER = 14, 6
OTHER_RANGES = {"dessert": (2, 3), "side": (1, 2), "seasonal": (1, 2), "snack": (0, 1)}
MIN_REGIONS, MAX_PER_REGION = 14, 2
NEED = 2  # dishes at 0 and at >= 0.5 per dimension
HIGH = 0.5
EXTREME = 0.9
MIN_EXTREMES = 2
CAP = 3  # coverage counted up to the old 40-dish target in the objective

# Constraint levels, highest priority first; relaxed from the end if infeasible.
LEVELS = ["course", "regions", "coverage", "extremes"]


def load_pool(path: Path = POOL_CSV) -> pd.DataFrame:
    df = pd.read_csv(path)
    return df[~df.dish_id.isin(EXCLUDED_IDS)].reset_index(drop=True)


def extreme_set(df: pd.DataFrame) -> set[str]:
    dims = [d for d in DIMS if d != "serving_temp"]
    return set(df.loc[(df[dims] >= EXTREME).any(axis=1), "dish_id"])


def check_constraints(df: pd.DataFrame, levels: list[str] = LEVELS) -> list[str]:
    """Return a list of human-readable violations (empty when the sample meets the rule)."""
    out: list[str] = []
    if "course" in levels:
        n_main = int((df.meal_role == "main").sum())
        if n_main != N_MAIN or len(df) - n_main != N_OTHER:
            out.append(f"course mix: {n_main} mains + {len(df) - n_main} others, need {N_MAIN} + {N_OTHER}")
        for role, (lo, hi) in OTHER_RANGES.items():
            n = int((df.meal_role == role).sum())
            if not lo <= n <= hi:
                out.append(f"course mix: {n} {role} dishes, need {lo}-{hi}")
    if "regions" in levels:
        counts = df.region.value_counts()
        if len(counts) < MIN_REGIONS:
            out.append(f"regions: {len(counts)} distinct, need >= {MIN_REGIONS}")
        for region, n in counts[counts > MAX_PER_REGION].items():
            out.append(f"per region: {n} dishes from {region}, max {MAX_PER_REGION}")
    if "coverage" in levels:
        for d in DIMS:
            if d not in NO_ZERO_DIMS and (df[d] == 0).sum() < NEED:
                out.append(f"{d}: {(df[d] == 0).sum()} dishes at zero, need >= {NEED}")
            if (df[d] >= HIGH).sum() < NEED:
                out.append(f"{d}: {(df[d] >= HIGH).sum()} dishes at >= 0.5, need >= {NEED}")
    if "extremes" in levels:
        n = len(extreme_set(df))
        if n < MIN_EXTREMES:
            out.append(f"extremes: {n} dishes from the extreme set, need >= {MIN_EXTREMES}")
    return out


def _solve(pool: pd.DataFrame, levels: list[str], seed: int) -> pd.DataFrame | None:
    n = len(pool)
    regions = sorted(pool.region.unique())
    n_r = len(regions)
    # variables: x (dishes) | y (region used) | z (capped coverage, 2 per dimension)
    nv = n + n_r + 2 * len(DIMS)
    rows, lo, hi = [], [], []

    def add(coef: np.ndarray, lb: float, ub: float) -> None:
        rows.append(coef)
        lo.append(lb)
        hi.append(ub)

    def xrow(mask) -> np.ndarray:
        r = np.zeros(nv)
        r[:n] = np.asarray(mask, dtype=float)
        return r

    is_main = (pool.meal_role == "main").to_numpy()
    add(xrow(np.ones(n)), N_MAIN + N_OTHER, N_MAIN + N_OTHER)
    if "course" in levels:
        add(xrow(is_main), N_MAIN, N_MAIN)
        for role, (a, b) in OTHER_RANGES.items():
            add(xrow(pool.meal_role == role), a, b)
    for j, reg in enumerate(regions):
        in_r = (pool.region == reg).to_numpy()
        r = xrow(in_r)
        r[n + j] = -1.0
        add(r, 0, np.inf)  # y_r <= sum x in region
        if "regions" in levels:
            add(xrow(in_r), 0, MAX_PER_REGION)
    if "regions" in levels:
        r = np.zeros(nv)
        r[n:n + n_r] = 1.0
        add(r, MIN_REGIONS, np.inf)
    for k, d in enumerate(DIMS):
        for t, mask in enumerate(((pool[d] == 0).to_numpy(), (pool[d] >= HIGH).to_numpy())):
            r = xrow(mask)
            r[n + n_r + 2 * k + t] = -1.0
            add(r, 0, np.inf)  # z <= count
            need_zero = t == 0 and d not in NO_ZERO_DIMS
            if "coverage" in levels and (need_zero or t == 1):
                add(xrow(mask), NEED, np.inf)
    if "extremes" in levels:
        add(xrow(pool.dish_id.isin(extreme_set(pool))), MIN_EXTREMES, np.inf)

    # Seeded tie-break: one weight per dish id (independent of row order), total < 1.
    rng = np.random.default_rng(seed)
    ids = sorted(pool.dish_id)
    w = dict(zip(ids, rng.uniform(0, 1 / 40, len(ids)), strict=True))
    c = np.zeros(nv)
    c[:n] = [w[i] for i in pool.dish_id]
    c[n:] = 1.0
    ub = np.ones(nv)
    ub[n + n_r:] = CAP
    integrality = np.zeros(nv)
    integrality[:n + n_r] = 1
    res = milp(-c, constraints=LinearConstraint(np.array(rows), lo, hi),
               integrality=integrality, bounds=Bounds(np.zeros(nv), ub))
    if res.status != 0:
        return None
    return pool[res.x[:n] > 0.5]


def select(pool: pd.DataFrame, seed: int = SEED) -> tuple[pd.DataFrame, list[str]]:
    """Return (sample of 20 sorted by dish_id, list of relaxed constraint levels)."""
    pool = pool.sort_values("dish_id").reset_index(drop=True)
    for k in range(len(LEVELS), -1, -1):
        sample = _solve(pool, LEVELS[:k], seed)
        if sample is not None:
            return sample.reset_index(drop=True), LEVELS[k:]
    raise RuntimeError("no 20-dish subset exists even with every constraint relaxed")


def coverage_table(sample: pd.DataFrame) -> pd.DataFrame:
    return pd.DataFrame([{
        "dimension": d,
        "n_zero": int((sample[d] == 0).sum()),
        "n_high": int((sample[d] >= HIGH).sum()),
        "zero_required": d not in NO_ZERO_DIMS,
        "min": float(sample[d].min()),
        "max": float(sample[d].max()),
    } for d in DIMS])


def why_chosen(sample: pd.DataFrame) -> list[str]:
    """Name the scarce coverage cells (count <= CAP) and extreme values each dish supplies."""
    cov = coverage_table(sample).set_index("dimension")
    ext = extreme_set(sample)
    out = []
    for _, r in sample.iterrows():
        zero = [d for d in DIMS if r[d] == 0 and d not in NO_ZERO_DIMS and cov.loc[d, "n_zero"] <= CAP]
        high = [d for d in DIMS if r[d] >= HIGH and cov.loc[d, "n_high"] <= CAP]
        parts = []
        if r.dish_id in ext:
            top = [f"{d} {r[d]:g}" for d in DIMS if d != "serving_temp" and r[d] >= EXTREME]
            parts.append("unfamiliar extreme (" + ", ".join(top) + ")")
        if zero:
            parts.append("zero for " + ", ".join(zero))
        if high:
            parts.append("high for " + ", ".join(high))
        out.append("; ".join(parts) if parts else f"{r.meal_role} from {r.region}: course and region spread")
    return out


def rho_ci_half_width(rho: float, n: int, z: float = 1.96) -> float:
    """Approximate 95% CI half-width of Spearman rho (Fisher z, Bonett-Wright variance)."""
    se = math.sqrt((1 + rho * rho / 2) / (n - 3))
    f = math.atanh(rho)
    return (math.tanh(f + z * se) - math.tanh(f - z * se)) / 2


def main() -> None:
    pool = load_pool()
    sample, relaxed = select(pool)
    problems = check_constraints(sample, [lv for lv in LEVELS if lv not in relaxed])
    assert not problems, problems
    OUT.mkdir(exist_ok=True)
    out = sample[["dish_id", "canonical_name", "variant_label", "meal_role", "region", "subregion"]].rename(
        columns={"meal_role": "course"})
    out["why_chosen"] = why_chosen(sample)
    out.to_csv(OUT / "annotation_sample_20.csv", index=False)
    cov = coverage_table(sample)
    cov.to_csv(OUT / "annotation_sample_20_coverage.csv", index=False)
    print(f"pool {len(pool)} -> sample {len(sample)}; relaxed: {relaxed or 'none'}")
    print(f"courses: {sample.meal_role.value_counts().to_dict()}; regions: {sample.region.nunique()}")
    print(out.to_string(index=False))
    print(cov.to_string(index=False))
    for n in (20, 40):
        print(f"rho 0.6, n={n}: 95% CI half-width ~{rho_ci_half_width(0.6, n):.2f}")


if __name__ == "__main__":
    main()
