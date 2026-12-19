"""Tests for the model evaluation harness (issue #94, AC-11-25 to AC-11-27).

Every rule tested here is fixed in docs/research/model-evaluation-plan.md (frozen pre-registration).
Run: uv run --project analysis pytest analysis/model_eval -q
"""

import math

import numpy as np
import pytest
from evaluate import evaluate, generate_synthetic, render_markdown
from metrics import (
    GAINS,
    MIN_EVAL_USERS_FOR_VERDICT,
    holm,
    ndcg_at_k,
    paired_bootstrap,
    split_users,
    temporal_set_qualifies,
    tie_aware_hit_rate,
    verdict,
    wilcoxon_p,
)

# --- NDCG@6: hand-computed cases (plan section 5) -----------------------------------------


def _scores_for_order(n):
    """Scores that put the dishes in the given list order (first = highest)."""
    return list(range(n, 0, -1))


def test_gains_are_the_ranking_convention():
    assert GAINS == {"loved": 2, "fine": 1, "not_for_me": 0}


def test_ndcg_two_dishes_by_hand():
    # order: Not for me, Loved. DCG = 0 + 3/log2(3); ideal = 3/log2(2) = 3.
    got = ndcg_at_k([2, 1], [0, 2], k=6)
    assert got == pytest.approx(1 / math.log2(3))


def test_ndcg_perfect_order_is_one():
    assert ndcg_at_k([3, 2, 1], [2, 1, 0], k=6) == pytest.approx(1.0)


def test_ndcg_plan_illustration():
    # Plan section 5: gains 2,1,1,2,0,1,0,2,0,1 in ranker order -> 0.764.
    gains = [2, 1, 1, 2, 0, 1, 0, 2, 0, 1]
    assert ndcg_at_k(_scores_for_order(10), gains, k=6) == pytest.approx(
        0.764, abs=5e-4
    )
    # Moving the Loved dish from 4th to 2nd -> 0.817.
    moved = [2, 2, 1, 1, 0, 1, 0, 2, 0, 1]
    assert ndcg_at_k(_scores_for_order(10), moved, k=6) == pytest.approx(
        0.817, abs=5e-4
    )


def test_ndcg_only_top_k_counts():
    # A Loved dish in 7th place adds nothing at k = 6.
    gains = [0, 0, 0, 0, 0, 0, 2]
    assert ndcg_at_k(_scores_for_order(7), gains, k=6) == pytest.approx(0.0)


def test_ndcg_undefined_when_no_positive_gain():
    assert ndcg_at_k([3, 2, 1], [0, 0, 0], k=6) is None


def test_tie_aware_ndcg_is_expected_value_over_random_orders():
    # Plan section 5: a random order of the illustration list averages 0.568.
    gains = [2, 1, 1, 2, 0, 1, 0, 2, 0, 1]
    assert ndcg_at_k([0.0] * 10, gains, k=6) == pytest.approx(0.568, abs=5e-4)


def test_tie_aware_ndcg_matches_brute_force_on_a_partial_tie():
    import itertools

    scores = [5, 3, 3, 3, 1]
    gains = [1, 2, 0, 1, 2]
    # brute force: average over every order of the three tied dishes (positions 2-4)
    tied = [1, 2, 3]
    values = []
    for perm in itertools.permutations(tied):
        order = [0, *perm, 4]
        values.append(ndcg_at_k(_scores_for_order(5), [gains[i] for i in order], k=3))
    assert ndcg_at_k(scores, gains, k=3) == pytest.approx(np.mean(values))


def test_ndcg_does_not_depend_on_input_order():
    scores = [0.9, 0.1, 0.5, 0.5]
    gains = [1, 2, 0, 2]
    a = ndcg_at_k(scores, gains, k=6)
    b = ndcg_at_k(scores[::-1], gains[::-1], k=6)
    assert a == pytest.approx(b)


# --- hit rate@3 ------------------------------------------------------------------------------


def test_hit_rate_simple():
    assert tie_aware_hit_rate([3, 2, 1, 0], [0, 0, 2, 1], k=3) == 1.0
    assert tie_aware_hit_rate([3, 2, 1, 0], [1, 0, 0, 2], k=3) == 0.0


def test_hit_rate_tie_straddling_the_cut():
    # Top 2 have no Loved; 3 dishes tie for the last slot, 1 of them Loved -> P = 1/3.
    got = tie_aware_hit_rate([9, 8, 1, 1, 1], [1, 0, 2, 0, 0], k=3)
    assert got == pytest.approx(1 / 3)


# --- split: blocks of 3, seeded (plan section 3.2) ---------------------------------------------


def test_split_thirty_raters_gives_ten_and_twenty():
    ids = [f"s{i:02d}" for i in range(30)]
    split = split_users(ids)
    assert sum(1 for v in split.values() if v == "dev") == 10
    assert sum(1 for v in split.values() if v == "eval") == 20
    for b in range(10):
        block = ids[3 * b : 3 * b + 3]
        assert [split[i] for i in block].count("dev") == 1


def test_split_is_reproducible_and_seeded():
    ids = [f"s{i:02d}" for i in range(30)]
    assert split_users(ids) == split_users(ids)
    assert split_users(ids, seed=41001) == split_users(ids)
    assert split_users(ids, seed=7) != split_users(ids)


def test_split_partial_last_block_keeps_order_rule():
    split = split_users(["a", "b", "c", "d"])
    assert set(split) == {"a", "b", "c", "d"}
    assert [split[i] for i in ["a", "b", "c"]].count("dev") == 1


# --- statistics (plan section 7) -------------------------------------------------------------


def test_bootstrap_is_reproducible_with_seed():
    rng = np.random.default_rng(0)
    a = rng.normal(0.05, 0.1, 20)
    b = rng.normal(0.0, 0.1, 20)
    r1 = paired_bootstrap({"A": a, "B": b}, n_resamples=10_000, seed=41002)
    r2 = paired_bootstrap({"A": a, "B": b}, n_resamples=10_000, seed=41002)
    assert r1 == r2
    r3 = paired_bootstrap({"A": a, "B": b}, n_resamples=10_000, seed=1)
    assert r1["A"]["ci95"] != r3["A"]["ci95"]


def test_bootstrap_ci_contains_mean_and_975_is_wider():
    rng = np.random.default_rng(3)
    d = rng.normal(0.1, 0.1, 20)
    r = paired_bootstrap({"A": d}, n_resamples=10_000, seed=41002)["A"]
    assert r["mean"] == pytest.approx(d.mean())
    assert r["ci95"][0] < r["mean"] < r["ci95"][1]
    assert r["ci975"][0] <= r["ci95"][0] and r["ci975"][1] >= r["ci95"][1]
    assert 0 <= r["p"] <= 1


def test_bootstrap_uses_same_resampled_users_for_both_comparisons():
    d = np.linspace(-0.2, 0.3, 15)
    r = paired_bootstrap({"A": d, "B": d.copy()}, n_resamples=2_000, seed=41002)
    assert r["A"] == r["B"]


def test_bootstrap_p_is_capped_at_one():
    r = paired_bootstrap({"A": np.zeros(10)}, n_resamples=1_000, seed=41002)["A"]
    assert r["p"] == 1.0


def test_holm_two_comparisons():
    assert holm([0.01, 0.04]) == pytest.approx([0.02, 0.04])
    assert holm([0.04, 0.01]) == pytest.approx([0.04, 0.02])
    assert holm([0.03, 0.02]) == pytest.approx([0.04, 0.04])
    assert holm([0.6, 0.9]) == pytest.approx([1.0, 1.0])


def test_wilcoxon_all_zero_differences():
    assert wilcoxon_p(np.zeros(10)) == 1.0


def test_wilcoxon_clear_shift_is_small():
    assert wilcoxon_p(np.linspace(0.05, 0.3, 20)) < 0.001


# --- decision rule (plan section 8.1) ------------------------------------------------------------


@pytest.mark.parametrize(
    ("mean", "p_holm", "ci975", "expected"),
    [
        (0.08, 0.01, (0.01, 0.15), "useful"),
        (
            0.03,
            0.01,
            (0.005, 0.06),
            "inconclusive",
        ),  # significant but below MUI, CI reaches above 0.05
        (
            0.03,
            0.01,
            (0.01, 0.045),
            "equivalent",
        ),  # significant, below MUI, CI inside (-0.05, 0.05)
        (-0.08, 0.01, (-0.15, -0.01), "harm"),
        (0.0, 0.8, (-0.03, 0.03), "equivalent"),
        (0.02, 0.3, (-0.04, 0.09), "inconclusive"),
    ],
)
def test_verdict(mean, p_holm, ci975, expected):
    assert verdict(mean, p_holm, ci975) == expected


# --- temporal set gate (AC-11-25) ------------------------------------------------------------


def test_temporal_set_skipped_below_fifteen_users():
    assert not temporal_set_qualifies({f"u{i}": 5 for i in range(14)})
    assert not temporal_set_qualifies({**{f"u{i}": 5 for i in range(14)}, "x": 4})
    assert temporal_set_qualifies({f"u{i}": 5 for i in range(15)})


# --- end to end on synthetic data -------------------------------------------------------------


def test_synthetic_end_to_end_produces_decision_table():
    data = generate_synthetic(n_raters=30, seed=5)
    report = evaluate(**data, n_resamples=2_000)
    assert report["mode"] == "verdict"
    assert report["counts"]["eval_analysable"] >= MIN_EVAL_USERS_FOR_VERDICT
    rows = {r["comparison"]: r for r in report["decision_table"]}
    assert set(rows) == {"A: full - region-only", "B: full - popular"}
    for r in rows.values():
        assert r["verdict"] in {"useful", "harm", "equivalent", "inconclusive"}
        assert r["p_holm"] >= r["p"]
    assert report["engine_after"] in {"full", "region-only"}
    assert report["temporal"]["reported"] is False
    md = render_markdown(report)
    assert "Decision table" in md and "full - popular" in md


def test_few_eval_users_is_descriptive_pilot_without_verdict():
    data = generate_synthetic(n_raters=3, seed=5)  # one rater: 1 dev + 2 eval at most
    report = evaluate(**data, n_resamples=500)
    assert report["mode"] == "descriptive pilot, no verdict"
    assert report["engine_after"] == "no change"
    for r in report["decision_table"]:
        assert r["verdict"] == "no verdict"
        assert r.get("ci95") is None
    assert "descriptive pilot, no verdict" in render_markdown(report)


@pytest.mark.parametrize("group", ["dev", "eval"])
def test_single_rater_pilot_reports_numbers_in_either_group(group):
    data = generate_synthetic(n_raters=1, seed=2)
    data["participants"]["group"] = group
    report = evaluate(**data, n_resamples=500)
    assert report["mode"] == "descriptive pilot, no verdict"
    assert report["pilot_all_raters_ndcg6"]["full"]["n"] == 1
    assert "Pilot: NDCG@6" in render_markdown(report)


def test_withdrawn_and_test_sessions_are_excluded_and_counted():
    data = generate_synthetic(n_raters=12, seed=9)
    p = data["participants"]
    p.loc[0, "status"] = "withdrawn"
    p.loc[1, "status"] = "test"
    report = evaluate(**data, n_resamples=500)
    assert report["counts"]["withdrawn"] == 1
    assert report["counts"]["test_sessions"] == 1


def test_ineligible_rated_dish_stops_the_run():
    data = generate_synthetic(n_raters=6, seed=1)
    data["ratings"].loc[0, "eligible"] = False
    with pytest.raises(ValueError, match="eligib"):
        evaluate(**data, n_resamples=500)


def test_temporal_set_reported_only_when_enough_users():
    data = generate_synthetic(n_raters=12, seed=4, temporal_users=15)
    report = evaluate(**data, n_resamples=500)
    assert report["temporal"]["reported"] is True
    data = generate_synthetic(n_raters=12, seed=4, temporal_users=14)
    report = evaluate(**data, n_resamples=500)
    assert report["temporal"]["reported"] is False
