"""Metrics and statistics for the model evaluation (issue #94, AC-11-25 to AC-11-27).

Every constant and rule here is fixed in docs/research/model-evaluation-plan.md (pre-registration):
- gains Loved 2 / Fine 1 / Not for me 0 (a ranking convention, not a rating scale), k = 6;
- tie-aware NDCG (McSherry and Najork, 2008): the expected value over all orders of tied dishes;
- split by rater in blocks of 3 in consent order, one development rater per block, split_seed 41001;
- paired percentile bootstrap over users, 10,000 resamples, bootstrap_seed 41002, the same resampled users for
  every comparison; two-sided bootstrap p; Holm across the two primary comparisons;
- Wilcoxon signed-rank (zero_method "pratt") as a cross-check;
- verdicts useful / harm / equivalent / inconclusive with MUI 0.05, evaluated in that order.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence

import numpy as np
from scipy import stats

GAINS = {"loved": 2, "fine": 1, "not_for_me": 0}
WOULD_TRY_GAINS = {"yes": 2, "maybe": 1, "no": 0}
LOVED_GAIN = 2

K = 6
HIT_K = 3
MIN_RATED_DISHES = 6  # AC-11-26: analysable user
MIN_EVAL_USERS_FOR_VERDICT = 8  # plan section 6: fewer = descriptive pilot, no verdict
TEMPORAL_MIN_USERS = 15  # AC-11-25
TEMPORAL_MIN_ANSWERS = 5
MUI = 0.05  # Q23

SPLIT_SEED = 41001
BOOTSTRAP_SEED = 41002
N_RESAMPLES = 10_000


# --- ranking metrics ------------------------------------------------------------------------


def _tie_groups(scores: Sequence[float], gains: Sequence[int]) -> list[list[int]]:
    """Gains grouped by equal score, highest score first."""
    if len(scores) != len(gains):
        raise ValueError("scores and gains must have the same length")
    order = sorted(range(len(scores)), key=lambda i: -scores[i])
    groups: list[list[int]] = []
    last = None
    for i in order:
        if last is None or scores[i] != last:
            groups.append([])
            last = scores[i]
        groups[-1].append(int(gains[i]))
    return groups


def _discount(pos: int) -> float:
    """Discount for a 0-based position."""
    return 1.0 / math.log2(pos + 2)


def ndcg_at_k(
    scores: Sequence[float], gains: Sequence[int], k: int = K
) -> float | None:
    """Tie-aware NDCG@k; None when the ideal DCG is 0 (no positive gain: NDCG undefined)."""
    ideal_gains = sorted((int(g) for g in gains), reverse=True)
    ideal = sum((2**g - 1) * _discount(i) for i, g in enumerate(ideal_gains[:k]))
    if ideal == 0:
        return None
    dcg = 0.0
    start = 0
    for group in _tie_groups(scores, gains):
        if start >= k:
            break
        mean_gain = sum(2**g - 1 for g in group) / len(group)
        dcg += mean_gain * sum(
            _discount(p) for p in range(start, min(start + len(group), k))
        )
        start += len(group)
    return dcg / ideal


def tie_aware_hit_rate(
    scores: Sequence[float],
    gains: Sequence[int],
    k: int = HIT_K,
    target: int = LOVED_GAIN,
) -> float:
    """Probability that at least one dish with gain `target` is in the top k, under random tie order."""
    start = 0
    for group in _tie_groups(scores, gains):
        if start >= k:
            break
        hits = sum(1 for g in group if g == target)
        n = len(group)
        if start + n <= k:
            if hits:
                return 1.0
        else:
            r = k - start  # slots left for this tied group
            return 1.0 - math.comb(n - hits, r) / math.comb(n, r)
        start += n
    return 0.0


# --- split (plan section 3.2) ------------------------------------------------------------------


def split_users(
    ids_in_consent_order: Sequence[str], seed: int = SPLIT_SEED
) -> dict[str, str]:
    """Blocks of 3 in consent order; a seeded permutation picks the development position in each block.

    A partial last block follows the same rule: if the drawn development position is past its end,
    every rater in that block is an evaluation rater.
    """
    rng = np.random.default_rng(seed)
    out: dict[str, str] = {}
    for b in range(0, len(ids_in_consent_order), 3):
        block = list(ids_in_consent_order[b : b + 3])
        dev_pos = int(rng.permutation(3)[0])
        for j, sid in enumerate(block):
            out[sid] = "dev" if j == dev_pos else "eval"
    return out


# --- statistics (plan section 7) ---------------------------------------------------------------


def paired_bootstrap(
    diffs: Mapping[str, Sequence[float]],
    n_resamples: int = N_RESAMPLES,
    seed: int = BOOTSTRAP_SEED,
) -> dict[str, dict]:
    """Percentile bootstrap over users, the same resampled user sets for every comparison.

    Returns per comparison: mean, ci95, ci975 (Bonferroni level for two comparisons) and the two-sided
    bootstrap p = 2 * min(share of resampled means <= 0, share >= 0), capped at 1.
    """
    arrays = {name: np.asarray(d, dtype=float) for name, d in diffs.items()}
    sizes = {a.size for a in arrays.values()}
    if len(sizes) != 1:
        raise ValueError("every comparison needs the same users")
    n = sizes.pop()
    if n == 0:
        raise ValueError("no users")
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, n, size=(n_resamples, n))
    out: dict[str, dict] = {}
    for name, d in arrays.items():
        means = d[idx].mean(axis=1)
        p = min(1.0, 2 * min(float(np.mean(means <= 0)), float(np.mean(means >= 0))))
        out[name] = {
            "mean": float(d.mean()),
            "ci95": (
                float(np.percentile(means, 2.5)),
                float(np.percentile(means, 97.5)),
            ),
            "ci975": (
                float(np.percentile(means, 1.25)),
                float(np.percentile(means, 98.75)),
            ),
            "p": p,
        }
    return out


def holm(pvalues: Sequence[float]) -> list[float]:
    """Holm-adjusted p-values, in the input order, capped at 1."""
    m = len(pvalues)
    order = sorted(range(m), key=lambda i: pvalues[i])
    adjusted = [0.0] * m
    running = 0.0
    for rank, i in enumerate(order):
        running = max(running, min(1.0, (m - rank) * pvalues[i]))
        adjusted[i] = running
    return adjusted


def wilcoxon_p(diffs: Sequence[float]) -> float:
    """Two-sided Wilcoxon signed-rank p (Pratt zero handling); 1.0 when every difference is 0."""
    d = np.asarray(diffs, dtype=float)
    if np.all(d == 0):
        return 1.0
    return float(stats.wilcoxon(d, zero_method="pratt", method="auto").pvalue)


def verdict(
    mean: float, p_holm: float, ci975: tuple[float, float], mui: float = MUI
) -> str:
    """Plan section 8.1, first match wins."""
    if p_holm < 0.05 and mean > 0 and mean >= mui:
        return "useful"
    if p_holm < 0.05 and mean < 0:
        return "harm"
    if -mui < ci975[0] and ci975[1] < mui:
        return "equivalent"
    return "inconclusive"


def null_false_useful_rate(
    n: int,
    sigma: float,
    n_studies: int = 500,
    n_resamples: int = 2_000,
    seed: int = 1,
    mui: float = MUI,
) -> float:
    """Share of simulated null studies (differences ~ Normal(0, sigma), n users) called "useful" by the
    95 % percentile bootstrap (lower bound > 0 and mean >= MUI). Plan section 6, repeated at the realised n."""
    if n < 1 or sigma <= 0:
        return 0.0
    rng = np.random.default_rng(seed)
    useful = 0
    for _ in range(n_studies):
        d = rng.normal(0.0, sigma, n)
        idx = rng.integers(0, n, size=(n_resamples, n))
        means = d[idx].mean(axis=1)
        if np.percentile(means, 2.5) > 0 and d.mean() >= mui:
            useful += 1
    return useful / n_studies


def temporal_set_qualifies(
    later_answers_per_user: Mapping[str, int],
    min_users: int = TEMPORAL_MIN_USERS,
    min_answers: int = TEMPORAL_MIN_ANSWERS,
) -> bool:
    """AC-11-25: the temporal set is reported only if at least 15 users have >= 5 later feedback answers."""
    return (
        sum(1 for c in later_answers_per_user.values() if c >= min_answers) >= min_users
    )
