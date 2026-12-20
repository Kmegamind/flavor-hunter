"""Tests for the 20-dish selection of annotation study v2 (AC-11-21, AC-11-34).

The rule is pre-registered in docs/research/2026-12-20-annotation-v2-protocol.md section 2.
Run: uv run --project analysis pytest analysis/annotation_v2 -q
"""

import pandas as pd
import pytest
from select_sample import (
    DIMS,
    EXCLUDED_IDS,
    NO_ZERO_DIMS,
    POOL_CSV,
    check_constraints,
    coverage_table,
    extreme_set,
    load_pool,
    rho_ci_half_width,
    select,
)


def _dish(i, role="main", region=None, **values):
    row = {"dish_id": f"T-{i:03d}", "canonical_name": f"Dish {i}", "meal_role": role,
           "region": region or f"Region {i}"}
    row.update({d: 0.3 for d in DIMS})
    row.update(values)
    return row


def _valid_sample() -> pd.DataFrame:
    """20 synthetic dishes that meet every pre-registered constraint."""
    roles = ["main"] * 14 + ["dessert", "dessert", "side", "side", "seasonal", "snack"]
    rows = []
    for i, role in enumerate(roles):
        # pairs share a region for the first 12 dishes -> 6 + 8 = 14 regions
        region = f"Region {i // 2}" if i < 12 else f"Region {i}"
        rows.append(_dish(i, role, region))
    df = pd.DataFrame(rows)
    for d in DIMS:
        df.loc[[0, 1], d] = 0.0 if d not in NO_ZERO_DIMS else 0.3
        df.loc[[2, 3], d] = 0.6
    df.loc[[4, 5], "funky_ferment"] = 0.95  # two members of the extreme set
    return df


# --- constraints checker ----------------------------------------------------------------


def test_valid_sample_has_no_violations():
    assert check_constraints(_valid_sample()) == []


def test_wrong_course_mix_is_reported():
    df = _valid_sample()
    df.loc[19, "meal_role"] = "main"  # 15 mains, 5 others
    assert any("course" in v for v in check_constraints(df))


def test_too_few_desserts_is_reported():
    df = _valid_sample()
    df.loc[14, "meal_role"] = "side"  # 1 dessert, 3 sides
    assert any("dessert" in v for v in check_constraints(df))


def test_three_dishes_from_one_region_is_reported():
    df = _valid_sample()
    df.loc[2, "region"] = "Region 0"
    assert any("per region" in v for v in check_constraints(df))


def test_too_few_regions_is_reported():
    df = _valid_sample()
    for i in range(12, 20):
        df.loc[i, "region"] = f"Region {(i - 12) // 2 + 6}"  # 6 + 4 = 10 regions
    assert any("regions" in v for v in check_constraints(df))


def test_missing_zero_coverage_is_reported():
    df = _valid_sample()
    df.loc[1, "bitter"] = 0.2  # only one bitter zero left
    assert any("bitter" in v and "zero" in v for v in check_constraints(df))


def test_missing_high_coverage_is_reported():
    df = _valid_sample()
    df.loc[3, "sour_ferment"] = 0.4
    assert any("sour_ferment" in v and ">= 0.5" in v for v in check_constraints(df))


def test_no_zero_dims_need_no_zeros():
    df = _valid_sample()
    for d in NO_ZERO_DIMS:
        assert (df[d] == 0).sum() == 0
    assert check_constraints(df) == []


def test_too_few_extremes_is_reported():
    df = _valid_sample()
    df.loc[5, "funky_ferment"] = 0.3
    assert any("extreme" in v for v in check_constraints(df))


def test_extreme_set_ignores_serving_temp():
    df = pd.DataFrame([_dish(1, serving_temp=0.95), _dish(2, bitter=0.9)])
    assert extreme_set(df) == {"T-002"}


# --- selection on the real pool ----------------------------------------------------------


@pytest.fixture(scope="module")
def pool():
    return load_pool(POOL_CSV)


def test_pool_excludes_the_three_uneaten_dishes(pool):
    assert len(pool) == 37
    assert not set(EXCLUDED_IDS) & set(pool.dish_id)


def test_selection_meets_every_constraint(pool):
    sample, relaxed = select(pool)
    assert relaxed == []
    assert len(sample) == 20
    assert set(sample.dish_id) <= set(pool.dish_id)
    assert check_constraints(sample) == []


def test_selection_is_deterministic(pool):
    a, _ = select(pool)
    b, _ = select(pool.sample(frac=1, random_state=7))  # input order must not matter
    assert list(a.dish_id) == list(b.dish_id)


def test_a_different_seed_still_meets_constraints(pool):
    sample, _ = select(pool, seed=1)
    assert check_constraints(sample) == []


def test_coverage_table_counts(pool):
    sample, _ = select(pool)
    cov = coverage_table(sample).set_index("dimension")
    assert list(cov.index) == DIMS
    assert cov.loc["bitter", "n_zero"] == (sample.bitter == 0).sum()
    assert cov.loc["bitter", "n_high"] == (sample.bitter >= 0.5).sum()


# --- power statement ----------------------------------------------------------------------


def test_rho_ci_half_width_matches_protocol_table():
    assert rho_ci_half_width(0.6, 20) == pytest.approx(0.33, abs=0.01)
    assert rho_ci_half_width(0.6, 40) == pytest.approx(0.22, abs=0.01)
