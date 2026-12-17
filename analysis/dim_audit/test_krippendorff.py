"""Checks the Krippendorff's alpha implementation against the textbook example.

Reference: Krippendorff (2011), "Computing Krippendorff's Alpha-Reliability", example C
(4 observers x 12 units, with missing values). Published values: nominal 0.743,
interval 0.849.

Run: uv run --project analysis pytest analysis/dim_audit -q
"""

import numpy as np
import pytest

from krippendorff_alpha import alpha, bootstrap_alpha

NA = np.nan
EXAMPLE = np.array(
    [
        [1, 2, 3, 3, 2, 1, 4, 1, 2, NA, NA, NA],
        [1, 2, 3, 3, 2, 2, 4, 1, 2, 5, NA, 3],
        [NA, 3, 3, 3, 2, 3, 4, 2, 2, 5, 1, NA],
        [1, 2, 3, 3, 2, 4, 4, 1, 2, 5, 1, NA],
    ]
)


def test_nominal_matches_published_value():
    assert alpha(EXAMPLE, metric="nominal") == pytest.approx(0.743, abs=0.001)


def test_interval_matches_published_value():
    assert alpha(EXAMPLE, metric="interval") == pytest.approx(0.849, abs=0.001)


def test_perfect_agreement_is_one():
    data = np.array([[0.1, 0.5, 0.9, 0.3], [0.1, 0.5, 0.9, 0.3], [0.1, 0.5, 0.9, 0.3]])
    assert alpha(data) == pytest.approx(1.0)


def test_bootstrap_interval_contains_point_estimate():
    rng = np.random.default_rng(0)
    truth = rng.uniform(0, 1, 100)
    data = np.vstack([truth + rng.normal(0, 0.1, 100) for _ in range(3)])
    point = alpha(data)
    lo, hi = bootstrap_alpha(data, n_boot=300, seed=1)
    assert lo < point < hi
    assert 0.6 < point < 0.95
