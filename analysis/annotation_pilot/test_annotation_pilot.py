"""Tests for the single-rater annotation pilot (AC-11-21, pilot only).

Plan: docs/research/2026-12-20-annotation-pilot.md (pre-registered). Synthetic data only; no study data here.
The module is loaded by path under its own name because analysis/llm_consistency/ also has an `analyse.py`.
Run: uv run --project analysis pytest analysis/annotation_pilot -q
"""

import csv
import importlib.util
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from scipy.stats import spearmanr
from sklearn.metrics import cohen_kappa_score

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "dim_audit"))
from krippendorff_alpha import alpha  # noqa: E402

_spec = importlib.util.spec_from_file_location("annotation_pilot_analyse", HERE / "analyse.py")
ap = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ap)

# --- scale mapping -----------------------------------------------------------------------


def test_llm_scale_multiplies_by_ten_and_maps_temperature_to_categories():
    means = pd.DataFrame(
        {"sweet": [0.35, 0.0, 1.0], "serving_temp": [0.75, 0.9, 0.625]},
        index=["A", "B", "C"],
    )
    out = ap.llm_on_owner_scale(means)
    assert out["sweet"].tolist() == pytest.approx([3.5, 0.0, 10.0])
    # 4 x 0.75 = 3 (warm); 4 x 0.9 = 3.6 -> 4 (hot); 4 x 0.625 = 2.5 -> 2 (halves to even)
    assert out["serving_temp"].tolist() == [3.0, 4.0, 2.0]


def test_temperature_anchors_map_to_the_five_categories():
    assert ap.temp_category(np.array([0.0, 0.25, 0.5, 0.75, 1.0])).tolist() == [0, 1, 2, 3, 4]


# --- loading and join --------------------------------------------------------------------


def _write_owner(path: Path, rows: list[tuple[str, str, int]]) -> None:
    with path.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["dish_id", "dimension", "value", "sure"])
        for d, dim, v in rows:
            w.writerow([d, dim, v, ""])


def test_load_owner_pivots_and_renames_serving_temperature(tmp_path):
    p = tmp_path / "owner.csv"
    _write_owner(p, [("A", "sweet", 3), ("A", "serving_temperature", 4), ("B", "sweet", 0)])
    owner = ap.load_owner(p)
    assert owner.loc["A", "sweet"] == 3
    assert owner.loc["A", "serving_temp"] == 4
    assert np.isnan(owner.loc["B", "serving_temp"])  # not judged stays missing
    assert "serving_temperature" not in owner.columns


def test_load_owner_rejects_unknown_dimension(tmp_path):
    p = tmp_path / "owner.csv"
    _write_owner(p, [("A", "spicy", 3)])
    with pytest.raises(ValueError, match="spicy"):
        ap.load_owner(p)


def _rec(run, dish, values, ok=True):
    return {"run": run, "dish_id": dish, "ok": ok, "values": values}


def test_llm_means_use_only_ok_production_runs():
    recs = [
        _rec("run1", "A", {"sweet": 0.1}),
        _rec("run2", "A", {"sweet": 0.2}),
        _rec("run3", "A", {"sweet": 0.3}),
        _rec("pilot", "A", {"sweet": 1.0}),
        _rec("paraphrase", "A", {"sweet": 1.0}),
        _rec("run3", "B", {"sweet": 0.9}, ok=False),
        _rec("run1", "B", {"sweet": 0.4}),
        _rec("run2", "B", {"sweet": None}),
    ]
    m = ap.llm_means(recs)
    assert m.loc["A", "sweet"] == pytest.approx(0.2)
    assert m.loc["B", "sweet"] == pytest.approx(0.4)


def test_join_keeps_only_dishes_in_both():
    owner = pd.DataFrame({"sweet": [1.0, 2.0]}, index=["A", "B"])
    llm = pd.DataFrame({"sweet": [3.0, 4.0]}, index=["B", "C"])
    o, l_ = ap.join(owner, llm)
    assert o.index.tolist() == ["B"] and l_.index.tolist() == ["B"]


# --- statistics --------------------------------------------------------------------------


def test_spearman_rows_matches_scipy_with_ties_and_gives_nan_when_constant():
    rng = np.random.default_rng(1)
    x = rng.integers(0, 5, size=(4, 12)).astype(float)
    y = rng.integers(0, 5, size=(4, 12)).astype(float)
    got = ap.spearman_rows(x, y)
    for i in range(4):
        assert got[i] == pytest.approx(spearmanr(x[i], y[i]).statistic)
    assert np.isnan(ap.spearman_rows(np.ones((1, 5)), np.arange(5.0)[None, :])[0])


def test_alpha_rows_matches_krippendorff_module():
    rng = np.random.default_rng(2)
    x = rng.integers(0, 11, size=(3, 15)).astype(float)
    y = np.clip(x + rng.normal(0, 2, size=x.shape), 0, 10)
    got = ap.alpha_rows(x, y)
    for i in range(3):
        assert got[i] == pytest.approx(alpha(np.vstack([x[i], y[i]])))


def test_weighted_kappa_matches_sklearn_quadratic():
    a = np.array([4, 4, 3, 1, 0, 2, 4, 1])
    b = np.array([4, 3, 3, 1, 1, 2, 4, 2])
    expected = cohen_kappa_score(a, b, weights="quadratic", labels=list(range(5)))
    assert ap.weighted_kappa(a, b) == pytest.approx(expected)
    assert ap.weighted_kappa(a, a) == pytest.approx(1.0)


# --- flag rule (pre-registered) ----------------------------------------------------------


@pytest.mark.parametrize(
    ("lo", "hi", "expected"),
    [
        (0.1, 0.49, "LLM likely off"),
        (-0.3, 0.2, "LLM likely off"),
        (0.5, 0.9, "agrees"),
        (0.62, 0.95, "agrees"),
        (0.3, 0.7, "unclear, needs more raters"),
        (0.2, 0.5, "unclear, needs more raters"),  # upper bound exactly 0.5 is not < 0.5
        (0.49, 0.8, "unclear, needs more raters"),
        (float("nan"), float("nan"), "unclear, needs more raters"),
    ],
)
def test_flag_rule(lo, hi, expected):
    assert ap.flag(lo, hi) == expected


# --- tables ------------------------------------------------------------------------------


def _synthetic(n=30, seed=3):
    rng = np.random.default_rng(seed)
    ids = [f"D{i:02d}" for i in range(n)]
    llm = pd.DataFrame({d: rng.integers(0, 21, n) / 2 for d in ap.SCALE_DIMS}, index=ids)  # 0-10 in 0.5 steps
    llm["serving_temp"] = rng.integers(0, 5, n).astype(float)
    owner = llm.copy()
    return owner, llm


def test_identical_ratings_agree_everywhere():
    owner, llm = _synthetic()
    t = ap.dimension_table(owner, llm, n_boot=200, seed=7).set_index("dimension")
    scale = t.loc[ap.SCALE_DIMS]
    assert scale["rho"].tolist() == pytest.approx([1.0] * len(scale))
    assert scale["alpha"].tolist() == pytest.approx([1.0] * len(scale))
    assert scale["mean_diff"].tolist() == pytest.approx([0.0] * len(scale))
    assert (scale["flag"] == "agrees").all()
    temp = t.loc["serving_temp"]
    assert temp["exact_match"] == pytest.approx(1.0)
    assert temp["kappa_w"] == pytest.approx(1.0)
    assert temp["flag"] == "agrees"


def test_unrelated_ratings_are_flagged_and_offset_shows_in_mean_diff():
    owner, llm = _synthetic()
    rng = np.random.default_rng(11)
    owner = owner.apply(lambda c: pd.Series(rng.permutation(c.to_numpy()), index=c.index))
    owner["sweet"] = np.clip(llm["sweet"] + 2, None, 12)  # same order, shifted up by 2
    t = ap.dimension_table(owner, llm, n_boot=500, seed=7).set_index("dimension")
    assert t.loc["sweet", "rho"] == pytest.approx(1.0)
    assert t.loc["sweet", "mean_diff"] == pytest.approx(2.0)
    assert t.loc["sweet", "alpha"] < 1.0  # alpha penalises the offset, rho does not
    assert set(t.loc[ap.SCALE_DIMS, "flag"]) <= {"LLM likely off", "unclear, needs more raters", "agrees"}


def test_missing_owner_values_are_dropped_per_dimension():
    owner, llm = _synthetic()
    owner.iloc[:4, owner.columns.get_loc("chili_heat")] = np.nan
    t = ap.dimension_table(owner, llm, n_boot=100, seed=7).set_index("dimension")
    assert t.loc["chili_heat", "n_dishes"] == 26
    assert t.loc["sweet", "n_dishes"] == 30


def test_bootstrap_is_deterministic_for_a_seed():
    owner, llm = _synthetic()
    owner = owner + np.random.default_rng(5).normal(0, 2, owner.shape)
    owner["serving_temp"] = llm["serving_temp"]
    a = ap.dimension_table(owner, llm, n_boot=300, seed=7)
    b = ap.dimension_table(owner, llm, n_boot=300, seed=7)
    c = ap.dimension_table(owner, llm, n_boot=300, seed=8)
    pd.testing.assert_frame_equal(a, b)
    assert not np.allclose(a["rho_ci_low"].dropna(), c["rho_ci_low"].dropna())


def test_owner_spread_columns():
    owner, llm = _synthetic(n=10)
    owner["bitter"] = [0, 0, 0, 0, 0, 1, 1, 2, 2, 5]
    t = ap.dimension_table(owner, llm, n_boot=50, seed=7).set_index("dimension")
    assert t.loc["bitter", "owner_distinct"] == 4
    assert t.loc["bitter", "owner_zero_share"] == pytest.approx(0.5)


def test_pair_table_reports_owner_and_llm_rho():
    owner, llm = _synthetic()
    t = ap.pair_table(owner, llm, n_boot=200, seed=7)
    assert [tuple(p) for p in t[["dim_a", "dim_b"]].to_numpy()] == ap.PAIRS
    row = t.iloc[0]
    expected = spearmanr(owner[row.dim_a], owner[row.dim_b]).statistic
    assert row.owner_rho == pytest.approx(expected)
    assert row.llm_rho == pytest.approx(expected)  # identical synthetic ratings


# --- end to end: outputs hold aggregates only --------------------------------------------


def test_main_writes_aggregate_outputs_without_dish_ids(tmp_path):
    owner, llm = _synthetic(n=12)
    rows = []
    for d in owner.index:
        for dim in ap.DIMS:
            key = "serving_temperature" if dim == "serving_temp" else dim
            rows.append((d, key, round(float(owner.loc[d, dim]))))
    _write_owner(tmp_path / "owner.csv", rows)
    raw = tmp_path / "raw"
    raw.mkdir()
    with (raw / "run1.jsonl").open("w") as f:
        for run in ap.RUNS:
            for d in llm.index:
                vals = {dim: float(llm.loc[d, dim]) / 10 for dim in ap.SCALE_DIMS}
                vals["serving_temp"] = float(llm.loc[d, "serving_temp"]) / 4
                f.write(json.dumps(_rec(run, d, vals)) + "\n")
    pd.DataFrame({"dish_id": owner.index}).to_csv(tmp_path / "sample.csv", index=False)
    out = tmp_path / "out"
    args = ["--owner", str(tmp_path / "owner.csv"), "--llm-raw", str(raw), "--sample", str(tmp_path / "sample.csv")]
    ap.main([*args, "--out", str(out), "--n-boot", "50"])
    files = sorted(p.name for p in out.iterdir())
    assert files == ["owner_vs_llm_by_dimension.csv", "pair_checks.csv", "summary.json"]
    for p in out.iterdir():
        text = p.read_text()
        assert not any(d in text for d in owner.index), p.name
    summary = json.loads((out / "summary.json").read_text())
    assert summary["n_dishes"] == 12


def test_main_rejects_owner_dishes_outside_the_sample(tmp_path):
    _write_owner(tmp_path / "owner.csv", [("ZZ", "sweet", 3)])
    pd.DataFrame({"dish_id": ["A"]}).to_csv(tmp_path / "sample.csv", index=False)
    (tmp_path / "raw").mkdir()
    args = ["--owner", str(tmp_path / "owner.csv"), "--llm-raw", str(tmp_path / "raw")]
    with pytest.raises(ValueError, match="not in the sample"):
        ap.main([*args, "--sample", str(tmp_path / "sample.csv"), "--out", str(tmp_path / "out")])
