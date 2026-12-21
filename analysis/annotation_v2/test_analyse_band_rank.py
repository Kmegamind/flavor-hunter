"""Tests for the band-rank single-rater analysis (AC-11-21, AC-11-34). Synthetic data only; no study data here.

Run: uv run --project analysis pytest analysis/annotation_v2 -q
"""

import csv
import importlib.util
import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from scipy.stats import spearmanr

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("analyse_band_rank", HERE / "analyse_band_rank.py")
br = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(br)

# --- derived score and bands -------------------------------------------------------------


def test_derive_score_matches_the_app_rule():
    # position 0 = most: hi - i (hi - lo) / (n - 1); a lone dish gets the middle; None 0, Extreme 10
    assert br.derive_score("clear", 0, 6) == 6
    assert br.derive_score("clear", 2, 6) == pytest.approx(5.2)
    assert br.derive_score("clear", 5, 6) == 4
    assert br.derive_score("little", 0, 1) == 2
    assert br.derive_score("none", None, None) == 0
    assert br.derive_score("extreme", None, None) == 10
    with pytest.raises(ValueError):
        br.derive_score("strong", 3, 3)


def test_band_of_puts_integers_in_their_band_and_means_at_the_nearest_integer():
    assert br.band_of([0, 1, 3, 4, 6, 7, 9, 10]).tolist() == [0, 1, 1, 2, 2, 3, 3, 4]
    assert br.band_of([0.17, 0.5, 3.49, 3.5, 6.5, 9.5]).tolist() == [0, 1, 1, 2, 3, 4]


# --- synthetic study ---------------------------------------------------------------------

DISHES = [f"D-{i:02d}" for i in range(20)]


def _band_rank_rows(scores: dict[str, np.ndarray]) -> list[dict]:
    """Turn 0-10 integer-ish targets into band-rank answers with strict order inside each band."""
    rows = []
    for dim in br.DIMS:
        key = br.pilot.OWNER_TEMP_KEY if dim == br.TEMP else dim
        vals = scores[dim]
        if dim == br.TEMP:
            for d, v in zip(DISHES, vals):
                rows.append({"dish_id": d, "dimension": key, "band": "", "position": "", "band_size": "", "category": int(v),
                                 "score": "", "method": br.METHOD, "sure": 3, "eaten": True})
            continue
        bands = br.band_of(vals)
        for b_i, (b_key, lo, hi) in enumerate(br.BANDS):
            members = [j for j in range(len(DISHES)) if bands[j] == b_i]
            members.sort(key=lambda j: -vals[j])  # position 0 = most
            for pos, j in enumerate(members):
                ordered = lo != hi
                p, n = (pos, len(members)) if ordered else (None, None)
                rows.append({"dish_id": DISHES[j], "dimension": key, "band": b_key, "position": "" if p is None else p,
                                 "band_size": "" if n is None else n, "category": "", "score": br.derive_score(b_key, p, n),
                                 "method": br.METHOD, "sure": 2, "eaten": True})
    return rows


def _write(path: Path, rows: list[dict]) -> Path:
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    return path


@pytest.fixture
def study(tmp_path):
    rng = np.random.default_rng(1)
    truth = {d: rng.uniform(0, 10, len(DISHES)).round() for d in br.DIMS}
    truth[br.TEMP] = rng.integers(0, 5, len(DISHES)).astype(float)
    band_path = _write(tmp_path / "band.csv", _band_rank_rows(truth))
    v1_rows = [{"dish_id": d, "dimension": br.pilot.OWNER_TEMP_KEY if dim == br.TEMP else dim, "value": truth[dim][i], "sure": ""}
               for dim in br.DIMS for i, d in enumerate(DISHES)]
    v1_path = _write(tmp_path / "v1.csv", v1_rows)
    raw = tmp_path / "raw"
    raw.mkdir()
    with (raw / "run1.jsonl").open("w") as f:
        for run in br.pilot.RUNS:
            for i, d in enumerate(DISHES):
                values = {dim: float(truth[dim][i]) / 10 for dim in br.DIMS}
                values[br.TEMP] = float(truth[br.TEMP][i]) / 4
                f.write(json.dumps({"ok": True, "run": run, "dish_id": d, "values": values}) + "\n")
    sample = _write(tmp_path / "sample.csv", [{"dish_id": d} for d in DISHES])
    return {"band": band_path, "v1": v1_path, "raw": raw, "sample": sample, "truth": truth, "out": tmp_path / "out"}


def test_load_band_rank_checks_scores_and_reads_how_sure(study):
    wide, bands, sure = br.load_band_rank(study["band"])
    assert wide.shape == (20, 17)
    assert sure["sweet"] == 2 and sure[br.TEMP] == 3
    assert bands.notna().all().all()


def test_load_band_rank_rejects_a_score_that_does_not_follow_the_rule(study, tmp_path):
    df = pd.read_csv(study["band"])
    row = df.index[(df["dimension"] == "sweet") & (df["band"] == "clear")][0]
    df.loc[row, "score"] = df.loc[row, "score"] + 0.3
    df.to_csv(tmp_path / "bad.csv", index=False)
    with pytest.raises(ValueError, match="differ"):
        br.load_band_rank(tmp_path / "bad.csv")


def test_load_band_rank_rejects_another_method(study, tmp_path):
    df = pd.read_csv(study["band"])
    df.loc[0, "method"] = "band-rank-v2"
    df.to_csv(tmp_path / "bad.csv", index=False)
    with pytest.raises(ValueError, match="band-rank-v1"):
        br.load_band_rank(tmp_path / "bad.csv")


def test_versus_table_rho_matches_scipy_and_band_agreement_is_perfect_for_identical_bands(study):
    wide, _, _ = br.load_band_rank(study["band"])
    v1 = br.pilot.load_owner(study["v1"])
    t = br.versus_table(wide, v1, "v1", n_boot=200).set_index("dimension")
    for dim in ["sweet", "hardness"]:
        x, y = wide[dim].to_numpy(float), v1.loc[wide.index, dim].to_numpy(float)
        assert t.loc[dim, "rho"] == pytest.approx(spearmanr(x, y).statistic)
        assert t.loc[dim, "band_exact"] == 1.0
        assert t.loc[dim, "band_kappa_w"] == pytest.approx(1.0)
    assert t.loc[br.TEMP, "exact_match"] == 1.0


def test_method_change_is_zero_when_both_methods_give_the_same_order(study):
    wide, _, _ = br.load_band_rank(study["band"])
    llm = wide.copy()
    t = br.method_change_table(wide, wide, llm, n_boot=200)
    assert (t["change"].abs() < 1e-12).all()
    assert (t["change_ci_low"].abs() < 1e-12).all()


def test_main_writes_aggregates_only(study):
    br.main(["--band-rank", str(study["band"]), "--v1", str(study["v1"]), "--llm-raw", str(study["raw"]),
             "--sample", str(study["sample"]), "--out", str(study["out"]), "--n-boot", "200"])
    files = sorted(p.name for p in study["out"].iterdir())
    assert files == sorted([
        "band_rank_vs_llm_by_dimension.csv", "band_rank_vs_v1_by_dimension.csv", "method_change_vs_llm.csv",
        "range_use_by_dimension.csv", "band_rank_pair_checks.csv", "band_rank_summary.json", "band_rank_rho.png",
    ])
    for name in files:
        if name.endswith(".csv"):
            text = (study["out"] / name).read_text()
            assert "D-0" not in text  # no dish id, so no per-dish value
    ranges = pd.read_csv(study["out"] / "range_use_by_dimension.csv").set_index("dimension")
    band_cols = [f"band_{k}" for k in br.BAND_KEYS]
    assert (ranges.loc[br.SCALE_DIMS, band_cols].sum(axis=1) == 20).all()
    summary = json.loads((study["out"] / "band_rank_summary.json").read_text())
    assert summary["n_answers"] == 340
    assert summary["bitter_ge_5"] == int((study["truth"]["bitter"] >= 5).sum())


def test_main_refuses_dishes_outside_the_sample(study, tmp_path):
    _write(tmp_path / "small.csv", [{"dish_id": d} for d in DISHES[:5]])
    with pytest.raises(ValueError, match="not in the 20-dish sample"):
        br.main(["--band-rank", str(study["band"]), "--v1", str(study["v1"]), "--llm-raw", str(study["raw"]),
                 "--sample", str(tmp_path / "small.csv"), "--out", str(study["out"]), "--n-boot", "50"])
