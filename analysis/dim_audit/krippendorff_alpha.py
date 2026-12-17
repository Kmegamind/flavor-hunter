"""Krippendorff's alpha (nominal / interval) with a unit-level bootstrap.

Data layout: a 2-D array, rows = coders (raters or LLM runs), columns = units (dishes),
np.nan = missing. Implemented from Krippendorff (2011) "Computing Krippendorff's
Alpha-Reliability" via the coincidence-matrix formulation, so no extra dependency is needed.
Used by the S2 audit for the pilot-vs-master proxy and by the planned validation experiments.
"""

from __future__ import annotations

import numpy as np


def _pairable(data: np.ndarray) -> list[np.ndarray]:
    """Values of each unit that has at least two non-missing ratings."""
    units = []
    for col in np.asarray(data, dtype=float).T:
        vals = col[~np.isnan(col)]
        if vals.size >= 2:
            units.append(vals)
    return units


def alpha(data: np.ndarray, metric: str = "interval") -> float:
    """Krippendorff's alpha for one variable. metric: 'interval' or 'nominal'."""
    units = _pairable(data)
    if not units:
        return float("nan")
    if metric == "interval":
        delta = lambda a, b: (a - b) ** 2  # noqa: E731
    elif metric == "nominal":
        delta = lambda a, b: (a != b).astype(float)  # noqa: E731
    else:
        raise ValueError(f"unknown metric {metric!r}")

    # Observed disagreement: within-unit pairs, each unit weighted by 1 / (m_u - 1).
    n = sum(u.size for u in units)
    d_o = 0.0
    for u in units:
        d = delta(u[:, None], u[None, :])
        d_o += d.sum() / (u.size - 1)
    d_o /= n

    # Expected disagreement: all pairs of pairable values, ignoring unit membership.
    allv = np.concatenate(units)
    if metric == "interval":
        # sum_{i != j} (v_i - v_j)^2 = 2 n sum v^2 - 2 (sum v)^2
        s1, s2 = allv.sum(), (allv**2).sum()
        tot = 2 * n * s2 - 2 * s1**2
    else:
        _, counts = np.unique(allv, return_counts=True)
        tot = n * n - (counts**2).sum()
    d_e = tot / (n * (n - 1))
    if d_e == 0:
        return 1.0 if d_o == 0 else float("nan")
    return float(1.0 - d_o / d_e)


def bootstrap_alpha(
    data: np.ndarray,
    metric: str = "interval",
    n_boot: int = 2000,
    seed: int = 0,
    level: float = 0.95,
) -> tuple[float, float]:
    """Percentile CI from resampling units (columns) with replacement."""
    data = np.asarray(data, dtype=float)
    rng = np.random.default_rng(seed)
    k = data.shape[1]
    stats = np.empty(n_boot)
    for b in range(n_boot):
        idx = rng.integers(0, k, k)
        stats[b] = alpha(data[:, idx], metric)
    tail = (1 - level) / 2 * 100
    lo, hi = np.nanpercentile(stats, [tail, 100 - tail])
    return float(lo), float(hi)
