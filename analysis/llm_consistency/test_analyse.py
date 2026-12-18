"""Tests for the self-consistency analysis (issue #21, AC-11-20).

The verdict rule and the 4-level bins are fixed here before any model output exists
(audit doc section 7a). Run: uv run --project analysis pytest analysis/llm_consistency -q
"""

import json

import numpy as np
import pytest
from analyse import (
    DIMS,
    bin4,
    dimension_table,
    paraphrase_table,
    rating_matrix,
    verdict,
)

# --- verdict: pre-registered thresholds --------------------------------------------------


@pytest.mark.parametrize(
    ("point", "lo", "expected"),
    [
        (0.90, 0.85, "pass"),
        (0.80, 0.667, "pass"),  # both bounds inclusive
        (0.85, 0.60, "coarse"),  # point passes but CI lower bound is too low: not a pass
        (0.79, 0.70, "coarse"),
        (0.667, 0.50, "coarse"),  # lower edge of coarse is inclusive
        (0.6669, 0.50, "fail"),
        (0.20, -0.10, "fail"),
    ],
)
def test_verdict_applies_preregistered_rule(point, lo, expected):
    assert verdict(point, lo) == expected


def test_verdict_of_undefined_alpha_is_fail():
    assert verdict(float("nan"), float("nan")) == "fail"


# --- 4-level bins: 0 / low / mid / high ----------------------------------------------------


def test_bin4_edges():
    values = np.array([0.0, 0.02, 0.05, 0.30, 0.35, 0.60, 0.65, 1.0, np.nan])
    got = bin4(values)
    assert got[:-1].tolist() == [0, 0, 1, 1, 2, 2, 3, 3]
    assert np.isnan(got[-1])


# --- rating matrix from raw JSONL records -------------------------------------------------


def _record(run, dish, values, ok=True):
    return {"run": run, "dish_id": dish, "ok": ok, "values": values if ok else None}


def test_rating_matrix_rows_are_runs_columns_are_dishes():
    recs = [
        _record("r1", "a", {"sweet": 0.1}),
        _record("r2", "a", {"sweet": 0.2}),
        _record("r1", "b", {"sweet": 0.5}),
        _record("r2", "b", {"sweet": None}),  # model left it NULL: missing, not 0
        _record("r2", "c", None, ok=False),  # failed call: missing
    ]
    m = rating_matrix(recs, "sweet", runs=["r1", "r2"], dish_ids=["a", "b", "c"])
    assert m.shape == (2, 3)
    assert m[0].tolist()[:2] == [0.1, 0.5]
    assert m[1, 0] == 0.2
    assert np.isnan(m[1, 1]) and np.isnan(m[0, 2]) and np.isnan(m[1, 2])


# --- per-dimension table -------------------------------------------------------------------


def _synthetic_records(noise_by_dim, n=60, runs=("run1", "run2", "run3"), seed=3):
    rng = np.random.default_rng(seed)
    truth = {d: rng.uniform(0, 1, n) for d in DIMS}
    recs = []
    for r in runs:
        for i in range(n):
            vals = {
                d: float(np.clip(truth[d][i] + rng.normal(0, noise_by_dim.get(d, 0.0)), 0, 1)) for d in DIMS
            }
            recs.append(_record(r, f"d{i}", vals))
    return recs, [f"d{i}" for i in range(n)], truth


def test_dimension_table_gives_alpha_ci_and_verdict_for_all_17_dims():
    recs, ids, truth = _synthetic_records({"bitter": 0.4})
    catalog = {d: dict(zip(ids, truth[d], strict=True)) for d in DIMS}
    table = dimension_table(recs, ids, runs=["run1", "run2", "run3"], catalog=catalog, n_boot=200, seed=0)
    assert list(table["dimension"]) == DIMS
    row = table.set_index("dimension")
    assert row.loc["sweet", "alpha"] == pytest.approx(1.0)
    assert row.loc["sweet", "verdict"] == "pass"
    assert row.loc["bitter", "alpha"] < 0.667
    assert row.loc["bitter", "verdict"] == "fail"
    for col in ["ci_low", "ci_high", "alpha_bin4", "drift_mean_abs", "n_dishes"]:
        assert col in table.columns
    assert row.loc["sweet", "drift_mean_abs"] == pytest.approx(0.0, abs=1e-9)


def test_seeded_bootstrap_is_reproducible():
    recs, ids, _ = _synthetic_records({d: 0.15 for d in DIMS})
    a = dimension_table(recs, ids, runs=["run1", "run2", "run3"], n_boot=200, seed=7)
    b = dimension_table(recs, ids, runs=["run1", "run2", "run3"], n_boot=200, seed=7)
    c = dimension_table(recs, ids, runs=["run1", "run2", "run3"], n_boot=200, seed=8)
    assert a[["ci_low", "ci_high"]].equals(b[["ci_low", "ci_high"]])
    assert not a[["ci_low", "ci_high"]].equals(c[["ci_low", "ci_high"]])


# --- paraphrase run, reported separately ---------------------------------------------------


def test_paraphrase_table_compares_cross_prompt_with_within_prompt_agreement():
    recs, ids, truth = _synthetic_records({}, runs=("run1", "run2", "run3"))
    rng = np.random.default_rng(11)
    for i, dish in enumerate(ids):
        vals = {d: float(truth[d][i]) for d in DIMS}
        vals["umami"] = float(rng.uniform(0, 1))  # paraphrase changes umami completely
        recs.append(_record("paraphrase", dish, vals))
    table = paraphrase_table(recs, ids, runs=["run1", "run2", "run3"], para_run="paraphrase", n_boot=200, seed=0)
    row = table.set_index("dimension")
    assert row.loc["sweet", "alpha_within"] == pytest.approx(1.0)
    assert row.loc["sweet", "alpha_cross"] == pytest.approx(1.0)
    assert row.loc["umami", "alpha_cross"] < 0.3
    assert row.loc["umami", "delta_ci_high"] < 0  # cross-prompt agreement clearly lower
    json.dumps(table.to_dict(orient="records"))  # serialisable for the write-up
