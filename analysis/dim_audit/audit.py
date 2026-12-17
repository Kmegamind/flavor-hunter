"""S2 audit of the 17 flavour/texture dimensions in the LLM-drafted dish catalog.

Run from the repo root:
    uv run --project analysis python analysis/dim_audit/audit.py
Optional: --catalog PATH (default: the published seed catalog data/seed/catalog/dishes.csv),
--pilot PATH (default: the backup folder next to the repo), --boot N.

Writes CSV/JSON tables to analysis/dim_audit/outputs/ and PNG figures to
docs/research/figures/17-dim-audit/. Deterministic (fixed seeds). No network, no LLM calls.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from matplotlib.colors import LinearSegmentedColormap  # noqa: E402
from scipy.cluster.hierarchy import leaves_list, linkage  # noqa: E402
from scipy.spatial.distance import squareform  # noqa: E402
from scipy.stats import rankdata  # noqa: E402
from sklearn.decomposition import FactorAnalysis  # noqa: E402

from krippendorff_alpha import alpha, bootstrap_alpha  # noqa: E402

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
OUT = HERE / "outputs"
FIG = REPO / "docs" / "research" / "figures" / "17-dim-audit"


def _default_backup() -> Path:
    # The repo may be checked out directly (flavor-hunter/) or as a worktree
    # (flavor-hunter/.claude/worktrees/<name>/); the backup sits next to flavor-hunter/.
    for parent in REPO.parents:
        cand = parent / "_backup_2026-12-17"
        if cand.exists():
            return cand
    return REPO.parent / "_backup_2026-12-17"


BACKUP = _default_backup()

DIMS = [
    "sweet", "salty", "sour_citrus", "sour_ferment", "umami", "richness", "chili_heat",
    "warm_earthy_spice", "herbaceous_green", "allium_pungent", "hardness", "elasticity",
    "fracturability", "adhesiveness_viscosity", "serving_temp", "funky_ferment", "bitter",
]
GROUP = {
    "sweet": "taste", "salty": "taste", "sour_citrus": "taste", "sour_ferment": "taste",
    "umami": "taste", "richness": "taste", "chili_heat": "trigeminal",
    "warm_earthy_spice": "aroma", "herbaceous_green": "aroma", "allium_pungent": "aroma",
    "hardness": "texture", "elasticity": "texture", "fracturability": "texture",
    "adhesiveness_viscosity": "texture", "serving_temp": "temperature",
    "funky_ferment": "acquired", "bitter": "acquired",
}
SHORT = {
    "sweet": "sweet", "salty": "salty", "sour_citrus": "sour citrus", "sour_ferment": "sour ferment",
    "umami": "umami", "richness": "richness", "chili_heat": "chili heat",
    "warm_earthy_spice": "warm spice", "herbaceous_green": "herbaceous", "allium_pungent": "allium",
    "hardness": "hardness", "elasticity": "elasticity", "fracturability": "fracturability",
    "adhesiveness_viscosity": "adhesive/viscous", "serving_temp": "serving temp",
    "funky_ferment": "funky ferment", "bitter": "bitter",
}

# Reference palette from the dataviz skill (light mode), validated for these two slots.
BLUE, ORANGE = "#257de0", "#f47230"
TEXT, TEXT2, GRID, SURFACE = "#191919", "#666666", "#e6e6e6", "#ffffff"
DIVERGING = LinearSegmentedColormap.from_list(
    "blue_gray_red", ["#1757ac", "#519ced", "#efefef", "#f18a8a", "#c42e2f"]
)
SEQ = LinearSegmentedColormap.from_list("blue_seq", ["#f4f8fd", "#9dc8f7", "#257de0", "#0e3d7e"])


# ----------------------------------------------------------------------------- helpers
def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return (float("nan"), float("nan"))
    p = k / n
    den = 1 + z * z / n
    c = (p + z * z / (2 * n)) / den
    h = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (max(0.0, c - h), min(1.0, c + h))


def pct_ci(stats: np.ndarray) -> tuple[float, float]:
    lo, hi = np.nanpercentile(stats, [2.5, 97.5], axis=0)
    return lo, hi


def eta_sq(y: np.ndarray, codes: np.ndarray, k: int) -> tuple[float, float]:
    """Eta-squared and omega-squared of a one-way layout (codes = 0..k-1)."""
    n = y.size
    cnt = np.bincount(codes, minlength=k)
    s = np.bincount(codes, weights=y, minlength=k)
    m = y.mean()
    ss_t = ((y - m) ** 2).sum()
    nz = cnt > 0
    ss_b = (s[nz] ** 2 / cnt[nz]).sum() - n * m * m
    if ss_t == 0:
        return 0.0, 0.0
    k_eff = nz.sum()
    ms_w = (ss_t - ss_b) / (n - k_eff)
    omega = (ss_b - (k_eff - 1) * ms_w) / (ss_t + ms_w)
    return ss_b / ss_t, omega


def eta_sq_matrix(X: np.ndarray, codes: np.ndarray, k: int) -> np.ndarray:
    """Eta-squared for each column of X (vectorised)."""
    n = X.shape[0]
    onehot = np.zeros((n, k))
    onehot[np.arange(n), codes] = 1
    cnt = onehot.sum(0)
    s = onehot.T @ X
    m = X.mean(0)
    ss_t = ((X - m) ** 2).sum(0)
    nz = cnt > 0
    ss_b = (s[nz] ** 2 / cnt[nz, None]).sum(0) - n * m * m
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(ss_t > 0, ss_b / ss_t, 0.0)


def spearman_matrix(X: np.ndarray) -> np.ndarray:
    R = np.apply_along_axis(rankdata, 0, X)
    return np.corrcoef(R, rowvar=False)


def style_axes(ax, grid_axis="x"):
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    for s in ("left", "bottom"):
        ax.spines[s].set_color("#bdbdbd")
    ax.tick_params(colors=TEXT2, labelsize=8)
    ax.grid(axis=grid_axis, color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)


def savefig(fig, name):
    FIG.mkdir(parents=True, exist_ok=True)
    fig.savefig(FIG / name, dpi=200, bbox_inches="tight", facecolor=SURFACE)
    plt.close(fig)


# ----------------------------------------------------------------------------- 1. describe
def describe(df: pd.DataFrame) -> pd.DataFrame:
    X = df[DIMS].to_numpy()
    n = len(df)
    rows = []
    for j, d in enumerate(DIMS):
        x = X[:, j]
        vals, cnt = np.unique(np.round(x, 4), return_counts=True)
        p = cnt / n
        z = int((x == 0).sum())
        zlo, zhi = wilson(z, n)
        top_share = p.max()
        # share of all dish pairs whose values differ by >= 0.25 (one anchor step)
        diff = np.abs(vals[:, None] - vals[None, :]) >= 0.25 - 1e-9
        pair_sep = float((p[:, None] * p[None, :] * diff).sum())
        rows.append(
            {
                "dimension": d,
                "group": GROUP[d],
                "n": n,
                "mean": x.mean(),
                "sd": x.std(ddof=1),
                "p05": np.percentile(x, 5),
                "median": np.median(x),
                "p95": np.percentile(x, 95),
                "min": x.min(),
                "max": x.max(),
                "share_zero": z / n,
                "share_zero_lo": zlo,
                "share_zero_hi": zhi,
                "share_le_0.1": (x <= 0.1 + 1e-9).mean(),
                "n_distinct": len(vals),
                "share_on_0.05_grid": np.isclose(np.round(x / 0.05) * 0.05, x).mean(),
                "share_on_0.1_grid": np.isclose(np.round(x / 0.1) * 0.1, x).mean(),
                "share_on_0.25_grid": np.isclose(np.round(x / 0.25) * 0.25, x).mean(),
                "modal_value": vals[p.argmax()],
                "modal_share": top_share,
                "effective_levels": float(np.exp(-(p * np.log(p)).sum())),
                "pair_separation_0.25": pair_sep,
            }
        )
    return pd.DataFrame(rows)


def fig_distributions(df: pd.DataFrame, desc: pd.DataFrame):
    fig, axes = plt.subplots(5, 4, figsize=(11, 11.5), sharex=True)
    bins = np.arange(-0.025, 1.05, 0.05)
    for ax, d in zip(axes.ravel(), DIMS):
        x = df[d].to_numpy()
        ax.hist(x, bins=bins, color=BLUE, edgecolor=SURFACE, linewidth=0.8)
        r = desc.set_index("dimension").loc[d]
        ax.set_title(SHORT[d], fontsize=9.5, color=TEXT, loc="left", pad=3)
        right = r["median"] < 0.5  # put the note on the side away from the bulk of the data
        ax.text(
            0.98 if right else 0.02, 0.95,
            f"zeros {r.share_zero:.0%}\nSD {r.sd:.2f}\nlevels≈{r.effective_levels:.1f}",
            transform=ax.transAxes, ha="right" if right else "left", va="top", fontsize=7.5, color=TEXT2,
        )
        style_axes(ax, "y")
        ax.set_xlim(-0.05, 1.05)
        ax.set_xticks([0, 0.25, 0.5, 0.75, 1])
        ax.tick_params(labelbottom=True)
    for ax in axes.ravel()[len(DIMS):]:
        ax.axis("off")
    axes.ravel()[len(DIMS)].text(
        0, 0.6,
        "Each panel: number of dishes per value\n(bins 0.05 wide; n = 2,237 dishes).\n"
        "'levels' = exp(entropy): how many\nequally-used values the dimension\neffectively has.",
        fontsize=8, color=TEXT2, va="top",
    )
    fig.suptitle("Distribution of each dimension across the 2,237-dish catalog", x=0.01, ha="left",
                 fontsize=12, color=TEXT)
    fig.supylabel("dishes", fontsize=9, color=TEXT2)
    fig.tight_layout()
    savefig(fig, "fig1_distributions.png")


# ----------------------------------------------------------------------------- 2. redundancy
def redundancy(df: pd.DataFrame, n_boot: int, rng: np.random.Generator) -> dict:
    X = df[DIMS].to_numpy()
    n = X.shape[0]
    rho = spearman_matrix(X)
    boots = np.empty((n_boot, len(DIMS), len(DIMS)))
    for b in range(n_boot):
        boots[b] = spearman_matrix(X[rng.integers(0, n, n)])
    lo, hi = pct_ci(boots)
    pairs = []
    for i in range(len(DIMS)):
        for j in range(i + 1, len(DIMS)):
            pairs.append(
                {"dim_a": DIMS[i], "dim_b": DIMS[j], "rho": rho[i, j], "rho_lo": lo[i, j],
                 "rho_hi": hi[i, j], "n": n}
            )
    pairs = pd.DataFrame(pairs).assign(abs_rho=lambda t: t.rho.abs()).sort_values(
        "abs_rho", ascending=False)

    # Squared multiple correlation: how well the other 16 dims predict each dim (linear, z-scored).
    def smc(Xs):
        Z = (Xs - Xs.mean(0)) / Xs.std(0, ddof=1)
        C = np.corrcoef(Z, rowvar=False)
        return 1 - 1 / np.diag(np.linalg.inv(C))

    smc_pt = smc(X)
    smc_b = np.array([smc(X[rng.integers(0, n, n)]) for _ in range(n_boot)])
    s_lo, s_hi = pct_ci(smc_b)
    smc_df = pd.DataFrame({"dimension": DIMS, "smc": smc_pt, "smc_lo": s_lo, "smc_hi": s_hi, "n": n})

    # PCA on standardised dims (correlation matrix), with bootstrap CIs and Horn's parallel analysis.
    def pca_eig(Xs):
        C = np.corrcoef(Xs, rowvar=False)
        w, v = np.linalg.eigh(C)
        o = np.argsort(w)[::-1]
        return w[o], v[:, o]

    w, v = pca_eig(X)
    ve = w / w.sum()
    ve_b = np.array([pca_eig(X[rng.integers(0, n, n)])[0] / len(DIMS) for _ in range(n_boot)])
    ve_lo, ve_hi = pct_ci(ve_b)
    # Parallel analysis: eigenvalues of data with each column independently permuted (keeps marginals).
    pa = np.array(
        [pca_eig(np.column_stack([rng.permutation(X[:, j]) for j in range(X.shape[1])]))[0]
         for _ in range(max(200, n_boot // 5))]
    )
    pa95 = np.percentile(pa, 95, axis=0)
    n_keep = int(np.argmax(w <= pa95)) if (w <= pa95).any() else len(w)
    pca_df = pd.DataFrame({
        "component": [f"PC{i + 1}" for i in range(len(DIMS))], "eigenvalue": w,
        "var_explained": ve, "var_lo": ve_lo, "var_hi": ve_hi, "cum_var": np.cumsum(ve),
        "parallel_95pct_eigen": pa95, "n": n,
    })
    sign = np.sign(v[np.abs(v).argmax(0), np.arange(v.shape[1])])
    load = pd.DataFrame(v * sign * np.sqrt(np.maximum(w, 0)), index=DIMS,
                        columns=[f"PC{i + 1}" for i in range(len(DIMS))])

    # Factor analysis (ML, varimax) with the number of factors from parallel analysis.
    Z = (X - X.mean(0)) / X.std(0, ddof=1)
    fa = FactorAnalysis(n_components=n_keep, rotation="varimax", random_state=0).fit(Z)
    L = fa.components_.T
    L = L * np.sign(L[np.abs(L).argmax(0), np.arange(L.shape[1])])
    order = np.argsort(-(L**2).sum(0))
    L = L[:, order]
    fa_df = pd.DataFrame(L, index=DIMS, columns=[f"F{i + 1}" for i in range(n_keep)])
    fa_df["communality"] = (L**2).sum(1)
    fa_df["uniqueness"] = fa.noise_variance_

    return dict(rho=rho, pairs=pairs, smc=smc_df, pca=pca_df, loadings=load, fa=fa_df,
                n_factors=n_keep)


def fig_spearman(rho: np.ndarray, title: str, name: str, n: int):
    D = 1 - np.abs(rho)
    np.fill_diagonal(D, 0)
    order = leaves_list(linkage(squareform(D, checks=False), "average"))
    R = rho[np.ix_(order, order)]
    labels = [SHORT[DIMS[i]] for i in order]
    fig, ax = plt.subplots(figsize=(8.6, 7.6))
    im = ax.imshow(R, cmap=DIVERGING, vmin=-1, vmax=1)
    ax.set_xticks(range(len(labels)), labels, rotation=55, ha="right", fontsize=8, color=TEXT)
    ax.set_yticks(range(len(labels)), labels, fontsize=8, color=TEXT)
    for i in range(len(labels)):
        for j in range(len(labels)):
            if i != j:
                val = R[i, j]
                ax.text(j, i, f"{val:.2f}".replace("0.", ".").replace("-.", "−."), ha="center",
                        va="center", fontsize=6.3, color=SURFACE if abs(val) > 0.55 else TEXT)
    ax.set_xticks(np.arange(-0.5, len(labels)), minor=True)
    ax.set_yticks(np.arange(-0.5, len(labels)), minor=True)
    ax.grid(which="minor", color=SURFACE, linewidth=1.5)
    ax.tick_params(which="both", length=0)
    for s in ax.spines.values():
        s.set_visible(False)
    cb = fig.colorbar(im, ax=ax, fraction=0.04, pad=0.02)
    cb.set_label("Spearman ρ", color=TEXT2, fontsize=8)
    cb.ax.tick_params(labelsize=7, colors=TEXT2)
    cb.outline.set_visible(False)
    ax.set_title(f"{title} (n = {n:,}; ordered by clustering on |ρ|)", loc="left", fontsize=10.5,
                 color=TEXT)
    savefig(fig, name)


def fig_pca(pca: pd.DataFrame, n_keep: int):
    fig, ax = plt.subplots(figsize=(8, 4))
    x = np.arange(1, len(pca) + 1)
    pv = pca.var_explained * 100
    ax.bar(x, pv, color=[BLUE if i < n_keep else "#9dc8f7" for i in range(len(pca))], width=0.7,
           edgecolor=SURFACE, linewidth=1)
    ax.errorbar(x, pv, yerr=[pv - pca.var_lo * 100, pca.var_hi * 100 - pv], fmt="none",
                ecolor=TEXT2, elinewidth=1, capsize=2)
    ax.plot(x, pca.parallel_95pct_eigen / len(DIMS) * 100, color=TEXT, linestyle="--", linewidth=1.5,
            marker="o", markersize=3)
    ax.text(len(pca) - 0.2, pca.parallel_95pct_eigen.iloc[-1] / len(DIMS) * 100 + 1.2,
            "chance level (parallel analysis, 95th pct)", ha="right", fontsize=7.5, color=TEXT)
    for i in range(4):
        ax.text(x[i], pv.iloc[i] + 1.6 + (pca.var_hi.iloc[i] * 100 - pv.iloc[i]), f"{pv.iloc[i]:.1f}%",
                ha="center", fontsize=7.5, color=TEXT)
    ax.set_xticks(x, [f"PC{i}" for i in x], fontsize=7.5)
    ax.set_ylim(0, pca.var_hi.max() * 100 * 1.18)
    ax.set_ylabel("% of total variance", fontsize=8.5, color=TEXT2)
    style_axes(ax, "y")
    ax.set_title(
        f"PCA of the 17 dimensions: 4 components clearly, {n_keep} in total, beat chance",
        loc="left", fontsize=10.5, color=TEXT)
    fig.text(0.01, -0.03, "Bars: variance explained (95% bootstrap CI, n = 2,237 dishes). "
             "Dark bars = above chance.", fontsize=7.5, color=TEXT2)
    savefig(fig, "fig3_pca_scree.png")


def fig_loadings(fa: pd.DataFrame):
    F = fa[[c for c in fa.columns if c.startswith("F")]]
    fig, ax = plt.subplots(figsize=(1.1 * F.shape[1] + 3.2, 7))
    im = ax.imshow(F.to_numpy(), cmap=DIVERGING, vmin=-1, vmax=1, aspect="auto")
    ax.set_yticks(range(len(F)), [SHORT[d] for d in F.index], fontsize=8, color=TEXT)
    ax.set_xticks(range(F.shape[1]), F.columns, fontsize=8, color=TEXT)
    for i in range(F.shape[0]):
        for j in range(F.shape[1]):
            v = F.iat[i, j]
            if abs(v) >= 0.3:
                ax.text(j, i, f"{v:.2f}", ha="center", va="center", fontsize=7,
                        color=SURFACE if abs(v) > 0.6 else TEXT)
    ax.set_xticks(np.arange(-0.5, F.shape[1]), minor=True)
    ax.set_yticks(np.arange(-0.5, F.shape[0]), minor=True)
    ax.grid(which="minor", color=SURFACE, linewidth=1.5)
    ax.tick_params(which="both", length=0)
    for s in ax.spines.values():
        s.set_visible(False)
    cb = fig.colorbar(im, ax=ax, fraction=0.05, pad=0.03)
    cb.set_label("loading", color=TEXT2, fontsize=8)
    cb.ax.tick_params(labelsize=7, colors=TEXT2)
    cb.outline.set_visible(False)
    ax.set_title("Factor loadings (ML, varimax); |loading| ≥ 0.30 printed", loc="left", fontsize=10,
                 color=TEXT)
    savefig(fig, "fig4_factor_loadings.png")


# ----------------------------------------------------------------------------- 3. discriminability
def discriminability(df: pd.DataFrame, n_boot: int, rng: np.random.Generator) -> pd.DataFrame:
    rows = []
    specs = [
        ("region", df, "region"),  # all dishes
        ("region_mains", df[df.meal_role == "main"], "region"),
        ("meal_role", df, "meal_role"),
    ]
    for label, sub, col in specs:
        X = sub[DIMS].to_numpy()
        codes, uniq = pd.factorize(sub[col])
        k = len(uniq)
        n = len(sub)
        pt = eta_sq_matrix(X, codes, k)
        omg = np.array([eta_sq(X[:, j], codes, k)[1] for j in range(len(DIMS))])
        # Stratified bootstrap (resample dishes within each group, group sizes fixed) and the
        # *basic* (reverse-percentile) interval. A plain percentile interval is biased upward for
        # eta^2 with many groups: resampling adds noise to the group means, which inflates eta^2,
        # so the point estimate can fall below its own percentile interval.
        groups = [np.where(codes == g)[0] for g in range(k)]
        bs = np.empty((n_boot, len(DIMS)))
        for b in range(n_boot):
            idx = np.concatenate([rng.choice(g, g.size) for g in groups])
            bs[b] = eta_sq_matrix(X[idx], codes[idx], k)
        q_lo, q_hi = pct_ci(bs)
        lo, hi = np.clip(2 * pt - q_hi, 0, 1), np.clip(2 * pt - q_lo, 0, 1)
        perm = np.array([eta_sq_matrix(X, rng.permutation(codes), k) for _ in range(max(200, n_boot // 5))])
        null95 = np.percentile(perm, 95, axis=0)
        for j, d in enumerate(DIMS):
            rows.append({
                "grouping": label, "dimension": d, "n": n, "k_groups": k, "eta_sq": pt[j],
                "eta_lo": lo[j], "eta_hi": hi[j], "omega_sq": omg[j], "null_eta_95pct": null95[j],
            })
    return pd.DataFrame(rows)


def fig_eta(disc: pd.DataFrame):
    a = disc[disc.grouping == "region_mains"].set_index("dimension")
    b = disc[disc.grouping == "meal_role"].set_index("dimension")
    order = a.sort_values("eta_sq").index
    y = np.arange(len(order))
    fig, ax = plt.subplots(figsize=(8, 6.4))
    off = 0.17
    for frame, col, lab, dy in ((a, BLUE, "region (36 groups, mains only, n = 1,680)", off),
                                (b, ORANGE, "meal role (6 groups, all dishes, n = 2,237)", -off)):
        f = frame.loc[order]
        ax.hlines(y + dy, f.eta_lo, f.eta_hi, color=col, linewidth=2)
        ax.plot(f.eta_sq, y + dy, "o", color=col, markersize=6, markeredgecolor=SURFACE,
                markeredgewidth=1.2, label=lab)
    ax.plot(a.loc[order].null_eta_95pct, y + off, "|", color=TEXT2, markersize=9,
            label="region: chance level (95th pct of shuffled labels)")
    ax.set_yticks(y, [SHORT[d] for d in order], fontsize=8.5, color=TEXT)
    ax.set_xlabel("η² = share of the dimension's variance explained by the grouping (95% bootstrap CI)",
                  fontsize=8.5, color=TEXT2)
    ax.set_xlim(0, max(a.eta_hi.max(), b.eta_hi.max()) * 1.08)
    style_axes(ax, "x")
    ax.legend(frameon=False, fontsize=7.8, loc="lower center", bbox_to_anchor=(0.5, 1.0), ncol=1,
              labelcolor=TEXT)
    ax.set_title("How much each dimension separates regions vs meal roles", loc="left", fontsize=10.5,
                 color=TEXT, pad=62)
    savefig(fig, "fig5_eta_squared.png")


# ----------------------------------------------------------------------------- 4. sanity checks
CHILI_RX = re.compile(
    r"\bchil(?:e|i|li)(?:e?s)?\b|gochujang|gochugaru|sambal|harissa|sriracha|jalape|habanero|"
    r"scotch bonnet|cayenne|bird'?s eye|\bpiri\b|berbere|mitmita|guajillo|\barbol|chipotle|"
    r"\bserrano\b(?! ham)|"
    r"nduja|tabasco|hot sauce|doubanjiang|la jiao|wasabi|\bkimchi\b|\baji\b|ají|rocoto|"
    r"chiltepin|pequin|fresno|thai chil|zhug|shatta|pili|biber|\bpul\b",
    re.I,
)
MILD_PEPPER_RX = re.compile(r"sichuan pepper|timur|bell pepper|sweet pepper|poblano|sweet chil", re.I)
FROZEN_RX = re.compile(r"ice cream|gelato|sorbet|kulfi|granita|frozen|popsicle|paleta|halo-halo|"
                       r"bingsu|patbingsu|shaved ice|ais kacang|cendol|faloodeh|semifreddo|affogato", re.I)
COLD_RX = re.compile(r"\bcold\b|chilled|gazpacho|salmorejo|naengmyeon|ceviche|\bsalad\b|tartare|"
                     r"sashimi|carpaccio|poke\b|kinilaw|okroshka|tarator|hiyayakko|zaru|soba salad", re.I)
HOT_RX = re.compile(r"\bsoup\b|\bstew\b|hot ?pot|\bbroth\b|\bpho\b|ramen|congee|porridge|jjigae|"
                    r"\bcurry\b|sizzling|fondue|tagine|\bdal\b|chowder|gumbo|laksa", re.I)


def parse_grammar(g: str) -> list[dict]:
    j = json.loads(g)
    items = []
    for tier, arr in j.items():
        for it in arr:
            items.append({"tier": tier, "ingredient": it.get("ingredient", ""),
                          "prominence": float(it.get("prominence", 0)),
                          "drives": it.get("drives", []) or [], "optional": bool(it.get("optional", False))})
    return items


def sanity(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame, dict]:
    flags = []
    n = len(df)
    X = df[DIMS]
    summary = {
        "n_dishes": n,
        "values_outside_0_1": int(((X < 0) | (X > 1)).to_numpy().sum()),
        "missing_values": int(X.isna().to_numpy().sum()),
        "values_off_0.05_grid": int((~np.isclose(np.round(X / 0.05) * 0.05, X)).sum()),
        "all_zero_dishes": int((X.sum(axis=1) == 0).sum()),
    }
    off = df.loc[(~np.isclose(np.round(X / 0.05) * 0.05, X)).any(axis=1), ["dish_id", "canonical_name"] + DIMS]
    for _, r in off.iterrows():
        bad = [d for d in DIMS if not np.isclose(round(r[d] / 0.05) * 0.05, r[d])]
        for d in bad:
            flags.append({"check": "off_0.05_grid", "dimension": d, "dish_id": r.dish_id,
                          "name": r.canonical_name, "value": r[d], "detail": "value not a multiple of 0.05"})

    driven = {d: np.zeros(n, bool) for d in DIMS}  # some item drives d (any prominence)
    driven_strong = {d: np.zeros(n, bool) for d in DIMS}  # item with prominence >= 0.3 drives d
    chili_ing = np.zeros(n, bool)
    chili_names: list[str] = [""] * n
    sichuan_drives_heat = np.zeros(n, bool)
    unknown_drive = 0
    for i, g in enumerate(df.flavour_grammar.to_numpy()):
        for it in parse_grammar(g):
            for d in it["drives"]:
                if d in driven:
                    driven[d][i] = True
                    # optional items (garnish / sides not in the rated version) are not counted
                    if it["prominence"] >= 0.3 and not it["optional"]:
                        driven_strong[d][i] = True
                else:
                    unknown_drive += 1
            ing = it["ingredient"]
            if CHILI_RX.search(ing) and not MILD_PEPPER_RX.search(ing) and not it["optional"]:
                chili_ing[i] = True
                chili_names[i] = chili_names[i] or ing
            if re.search(r"sichuan pepper|timur|huajiao|sansho", ing, re.I) and "chili_heat" in it["drives"] \
                    and not CHILI_RX.search(ing):
                sichuan_drives_heat[i] = True
    summary["grammar_drive_names_not_in_17_dims"] = unknown_drive

    rows = []
    for d in DIMS:
        v = df[d].to_numpy()
        a = driven_strong[d] & (v == 0)
        b = (v >= 0.5) & ~driven[d]
        rows.append({
            "dimension": d,
            "n": n,
            "dishes_with_driver": int(driven[d].sum()),
            "driver_prom_ge_0.3_but_value_0": int(a.sum()),
            "value_ge_0.5_but_no_driver": int(b.sum()),
            "share_value_ge_0.5_without_driver": (b.sum() / max(1, (v >= 0.5).sum())),
            "n_value_ge_0.5": int((v >= 0.5).sum()),
        })
        for i in np.where(a)[0][:400]:
            flags.append({"check": "grammar_drives_but_zero", "dimension": d, "dish_id": df.dish_id.iat[i],
                          "name": df.canonical_name.iat[i], "value": v[i], "detail": "non-optional item with prominence>=0.3 drives this dim"})
    grammar_tbl = pd.DataFrame(rows)

    heat = df.chili_heat.to_numpy()
    chili_zero = chili_ing & (heat == 0)
    summary["chili_ingredient_in_grammar"] = int(chili_ing.sum())
    summary["chili_ingredient_but_heat_0"] = int(chili_zero.sum())
    summary["chili_ingredient_but_heat_le_0.1"] = int((chili_ing & (heat <= 0.1)).sum())
    summary["chili_heat_ge_0.5_no_chili_ingredient_no_driver"] = int(((heat >= 0.5) & ~chili_ing & ~driven["chili_heat"]).sum())
    summary["sichuan_pepper_listed_as_driving_chili_heat"] = int(sichuan_drives_heat.sum())
    for i in np.where(chili_zero)[0]:
        flags.append({"check": "chili_in_grammar_heat_0", "dimension": "chili_heat", "dish_id": df.dish_id.iat[i],
                      "name": df.canonical_name.iat[i], "value": heat[i], "detail": chili_names[i]})
    for i in np.where(sichuan_drives_heat)[0]:
        flags.append({"check": "sichuan_pepper_drives_chili_heat", "dimension": "chili_heat",
                      "dish_id": df.dish_id.iat[i], "name": df.canonical_name.iat[i], "value": heat[i],
                      "detail": "definition says numbing is NOT chili_heat"})

    names = (df.canonical_name.fillna("") + " " + df.variant_label.fillna("")).to_numpy()
    st = df.serving_temp.to_numpy()
    frozen = np.array([bool(FROZEN_RX.search(s)) for s in names])
    cold = np.array([bool(COLD_RX.search(s)) for s in names])
    hot = np.array([bool(HOT_RX.search(s)) for s in names]) & ~cold
    checks = {
        "frozen_name_but_serving_temp_gt_0.25": frozen & (st > 0.25),
        "cold_name_but_serving_temp_ge_0.75": cold & (st >= 0.75),
        "hot_dish_name_but_serving_temp_le_0.5": hot & (st <= 0.5),
    }
    summary["serving_temp_name_matches"] = {"frozen": int(frozen.sum()), "cold": int(cold.sum()),
                                            "hot": int(hot.sum())}
    for k, m in checks.items():
        summary[k] = int(m.sum())
        for i in np.where(m)[0]:
            flags.append({"check": k, "dimension": "serving_temp", "dish_id": df.dish_id.iat[i],
                          "name": df.canonical_name.iat[i], "value": st[i], "detail": names[i].strip()})
    summary["serving_temp_value_counts"] = {f"{k:.2f}": int(v) for k, v in
                                           pd.Series(np.round(st, 2)).value_counts().sort_index().items()}
    summary["serving_temp_share_on_anchor_grid_0.25"] = float(np.isclose(np.round(st / 0.25) * 0.25, st).mean())

    # Meaning check for desserts: sweet should be high.
    des = (df.meal_role == "dessert").to_numpy()
    low_sweet = des & (df.sweet.to_numpy() < 0.3)
    summary["desserts"] = int(des.sum())
    summary["dessert_sweet_lt_0.3"] = int(low_sweet.sum())
    for i in np.where(low_sweet)[0]:
        flags.append({"check": "dessert_sweet_lt_0.3", "dimension": "sweet", "dish_id": df.dish_id.iat[i],
                      "name": df.canonical_name.iat[i], "value": df.sweet.iat[i], "detail": ""})
    return grammar_tbl, pd.DataFrame(flags), summary


def fig_sanity(grammar_tbl: pd.DataFrame):
    g = grammar_tbl.set_index("dimension").loc[DIMS]
    order = g.sort_values("share_value_ge_0.5_without_driver").index
    y = np.arange(len(order))
    fig, ax = plt.subplots(figsize=(8, 5.6))
    share = g.loc[order, "share_value_ge_0.5_without_driver"] * 100
    nn = g.loc[order, "n_value_ge_0.5"]
    ax.barh(y, share, color=BLUE, height=0.62, edgecolor=SURFACE)
    for yi, s, k, nv in zip(y, share, g.loc[order, "value_ge_0.5_but_no_driver"], nn):
        ax.text(s + 1, yi, f"{s:.0f}%  ({k} of {nv})", va="center", fontsize=7.5, color=TEXT)
    ax.set_yticks(y, [SHORT[d] for d in order], fontsize=8.5, color=TEXT)
    ax.set_xlabel("% of dishes scored ≥ 0.5 whose flavour_grammar names no ingredient driving the dimension",
                  fontsize=8.2, color=TEXT2)
    ax.set_xlim(0, 112)
    style_axes(ax, "x")
    ax.set_title("Grammar–vector consistency: strong scores with no stated cause", loc="left",
                 fontsize=10.5, color=TEXT)
    fig.text(0.01, -0.04, "Serving temp, hardness and salty are rarely ingredient-driven (cooking method, "
             "seasoning), so a missing driver there is expected, not an error. n = 2,237 dishes.",
             fontsize=7.5, color=TEXT2)
    savefig(fig, "fig6_grammar_consistency.png")


# ----------------------------------------------------------------------------- existing repeat-label proxy
def pilot_proxy(df: pd.DataFrame, pilot_path: Path, n_boot: int) -> pd.DataFrame | None:
    """Pilot draft vs master for the same 50 dishes: checks whether ANY repeat-label evidence exists.

    Result on the current files: 14 of 17 dimensions are identical (the master copied the pilot
    values); only the deliberately recalibrated salty / hardness / fracturability, plus allium,
    changed. So this is NOT a reliability estimate; it shows that no independent re-labelling exists.
    """
    if not pilot_path.exists():
        return None
    p = pd.read_csv(pilot_path)
    m = p.merge(df, on="dish_id", suffixes=("_pilot", ""))
    rows = []
    for d in DIMS:
        a, b = m[f"{d}_pilot"].to_numpy(), m[d].to_numpy()
        data = np.vstack([a, b])
        lo, hi = bootstrap_alpha(data, n_boot=n_boot, seed=7)
        rows.append({"dimension": d, "n_dishes": len(m), "alpha_interval": alpha(data), "alpha_lo": lo,
                     "alpha_hi": hi, "share_changed": float((~np.isclose(a, b)).mean()),
                     "mean_abs_change": float(np.abs(a - b).mean()),
                     "recalibrated_by_design": d in ("salty", "hardness", "fracturability")})
    return pd.DataFrame(rows)


# ----------------------------------------------------------------------------- 6. experiment design aids
def precision_sim(df: pd.DataFrame, n_units: int, n_coders: int, target: float, dims: list[str],
                  n_sim: int, rng: np.random.Generator, grid: float) -> pd.DataFrame:
    """Expected sampling spread of alpha for a planned design (simulated; NOT experiment results)."""
    rows = []
    for d in dims:
        pool = df[d].to_numpy()
        var_t = pool.var()
        # noise SD so that true reliability var_t / (var_t + s^2) == target
        s = np.sqrt(var_t * (1 - target) / target)
        al = []
        for _ in range(n_sim):
            t = rng.choice(pool, n_units)
            data = np.clip(np.round((t + rng.normal(0, s, (n_coders, n_units))) / grid) * grid, 0, 1)
            al.append(alpha(data))
        al = np.array(al)
        rows.append({"dimension": d, "n_units": n_units, "n_coders": n_coders, "target_alpha": target, "rating_grid": grid,
                     "sim_mean_alpha": al.mean(), "sim_p2.5": np.percentile(al, 2.5),
                     "sim_p97.5": np.percentile(al, 97.5), "n_sim": n_sim})
    return pd.DataFrame(rows)


def draw_samples(df: pd.DataFrame, seed: int = 20261217) -> tuple[pd.DataFrame, pd.DataFrame]:
    """100 dishes for the LLM re-labelling study; 40 of them for the human panel.

    LLM-100: 70 mains + 30 non-mains, at most 4 per region, stratified so every dimension has
    >= 5 dishes scored 0 and >= 5 scored >= 0.5 in the current draft (when the catalog has them).
    Human-40: subset of LLM-100: 28 mains + 12 non-mains, at most 2 per region, every dimension
    >= 3 dishes at 0 and >= 3 at >= 0.5; widely known dishes preferred (shorter names as a weak
    proxy is NOT used; instead raters may skip unknown dishes).
    """
    rng = np.random.default_rng(seed)

    def greedy(pool: pd.DataFrame, n_main: int, n_other: int, per_region: int, need: int) -> pd.DataFrame:
        pool = pool.sample(frac=1, random_state=int(rng.integers(1e9)))
        chosen: list[int] = []
        reg: dict[str, int] = {}
        quota = {"main": n_main, "other": n_other}
        low = {d: 0 for d in DIMS}
        high = {d: 0 for d in DIMS}

        def gain(r):
            return sum((r[d] == 0 and low[d] < need) + (r[d] >= 0.5 and high[d] < need) for d in DIMS)

        while len(chosen) < n_main + n_other:
            best, best_g = None, -1
            for idx, r in pool.iterrows():
                if idx in chosen or reg.get(r.region, 0) >= per_region:
                    continue
                kind = "main" if r.meal_role == "main" else "other"
                if quota[kind] == 0:
                    continue
                g = gain(r)
                if g > best_g:
                    best, best_g = idx, g
                if best_g >= 6:
                    break
            if best is None:
                break
            r = pool.loc[best]
            chosen.append(best)
            reg[r.region] = reg.get(r.region, 0) + 1
            quota["main" if r.meal_role == "main" else "other"] -= 1
            for d in DIMS:
                low[d] += r[d] == 0
                high[d] += r[d] >= 0.5
        return pool.loc[chosen]

    cols = ["dish_id", "canonical_name", "variant_label", "region", "subregion", "meal_role"] + DIMS
    llm100 = greedy(df, 70, 30, 4, 5)[cols].reset_index(drop=True)
    human40 = greedy(llm100, 28, 12, 2, 3)[cols].reset_index(drop=True)
    return llm100, human40


# ----------------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--catalog", type=Path, default=REPO / "data" / "seed" / "catalog" / "dishes.csv")
    ap.add_argument("--pilot", type=Path, default=BACKUP / "dishes_v2_pilot_llm_draft.csv")
    ap.add_argument("--boot", type=int, default=1000)
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(42)

    df = pd.read_csv(args.catalog)
    assert len(df) > 0 and set(DIMS) <= set(df.columns)
    mains = df[df.meal_role == "main"]
    stats: dict = {"n_dishes": len(df), "n_mains": len(mains), "n_regions": int(df.region.nunique()),
                   "meal_role_counts": df.meal_role.value_counts().to_dict(), "bootstrap_reps": args.boot}

    # 1. Describe
    desc = describe(df)
    desc.to_csv(OUT / "describe_all.csv", index=False, float_format="%.4f")
    describe(mains).to_csv(OUT / "describe_mains.csv", index=False, float_format="%.4f")
    df.groupby("meal_role")[DIMS].mean().T.to_csv(OUT / "mean_by_meal_role.csv", float_format="%.3f")
    df.groupby("meal_role")[DIMS].apply(lambda t: (t == 0).mean()).T.to_csv(
        OUT / "zero_share_by_meal_role.csv", float_format="%.3f")
    reg = df.groupby("region")[DIMS].mean()
    reg.insert(0, "n", df.groupby("region").size())
    reg.to_csv(OUT / "mean_by_region.csv", float_format="%.3f")
    fig_distributions(df, desc)

    # 2. Redundancy (all dishes, and mains only as sensitivity check)
    red = redundancy(df, args.boot, rng)
    red["pairs"].to_csv(OUT / "spearman_pairs_all.csv", index=False, float_format="%.4f")
    pd.DataFrame(red["rho"], index=DIMS, columns=DIMS).to_csv(OUT / "spearman_matrix_all.csv", float_format="%.3f")
    red["smc"].to_csv(OUT / "smc_all.csv", index=False, float_format="%.4f")
    red["pca"].to_csv(OUT / "pca_all.csv", index=False, float_format="%.4f")
    red["loadings"].iloc[:, :6].to_csv(OUT / "pca_loadings_all.csv", float_format="%.3f")
    red["fa"].to_csv(OUT / "factor_loadings_all.csv", float_format="%.3f")
    red_m = redundancy(mains, args.boot, rng)
    red_m["pairs"].to_csv(OUT / "spearman_pairs_mains.csv", index=False, float_format="%.4f")
    red_m["smc"].to_csv(OUT / "smc_mains.csv", index=False, float_format="%.4f")
    red_m["pca"].to_csv(OUT / "pca_mains.csv", index=False, float_format="%.4f")
    red_m["fa"].to_csv(OUT / "factor_loadings_mains.csv", float_format="%.3f")
    stats["n_factors_parallel_all"] = red["n_factors"]
    stats["n_factors_parallel_mains"] = red_m["n_factors"]
    fig_spearman(red["rho"], "Spearman correlations between dimensions, all dishes",
                 "fig2_spearman_all.png", len(df))
    fig_spearman(red_m["rho"], "Spearman correlations between dimensions, mains only",
                 "fig2b_spearman_mains.png", len(mains))
    fig_pca(red["pca"], red["n_factors"])
    fig_loadings(red["fa"])

    # 3. Discriminability
    disc = discriminability(df, args.boot, rng)
    disc.to_csv(OUT / "eta_squared.csv", index=False, float_format="%.4f")
    fig_eta(disc)

    # 4. Sanity
    gtbl, flags, san = sanity(df)
    gtbl.to_csv(OUT / "grammar_consistency.csv", index=False, float_format="%.4f")
    flags.to_csv(OUT / "sanity_flags.csv", index=False)
    stats["sanity"] = san
    fig_sanity(gtbl)

    # How much of hardness / fracturability / salty is fixed by the v2.0.2 recalibration rule class?
    recal_path = BACKUP / "dishdn" / "recalibration_v2.0.2_salty_hardness.csv"  # not published; backup only
    if recal_path.exists():
        rc = pd.read_csv(recal_path)  # one row per catalog dish, v2.0.2 value + rule class applied
        out = {"n_rows": len(rc)}
        for dim, rule in (("hardness", "hardness_rule"), ("salty", "salty_rule")):
            codes, uniq = pd.factorize(rc[rule].astype(str))
            y = rc[f"{dim}_v202"].to_numpy(float)
            e, _ = eta_sq(y, codes, len(uniq))
            out[f"{dim}_eta_sq_by_rule_class"] = e
            out[f"{dim}_n_rule_classes"] = len(uniq)
        stats["recalibration_rule_share"] = out

    # Existing repeat-label proxy (pilot draft vs master, 50 dishes)
    prox = pilot_proxy(df, args.pilot, args.boot)
    if prox is not None:
        prox.to_csv(OUT / "pilot_vs_master_alpha.csv", index=False, float_format="%.4f")

    # 6. Design aids: expected precision of the planned studies and the dish samples
    sims = []
    for target in (0.667, 0.80):
        sims.append(precision_sim(df, 100, 3, target, ["umami", "sour_ferment", "bitter"], 400, rng, 0.05))
        for grid in (0.25, 0.1):  # 5-point scale vs 0-10 scale for human raters
            sims.append(precision_sim(df, 40, 4, target, ["umami", "sour_ferment", "bitter"], 400, rng, grid))
    pd.concat(sims).to_csv(OUT / "planned_alpha_precision_sim.csv", index=False, float_format="%.4f")
    llm100, human40 = draw_samples(df)
    llm100.to_csv(OUT / "planned_llm_consistency_sample_100.csv", index=False)
    human40.to_csv(OUT / "planned_human_annotation_sample_40.csv", index=False)
    stats["llm100_regions"] = int(llm100.region.nunique())
    stats["human40_regions"] = int(human40.region.nunique())
    stats["human40_meal_roles"] = human40.meal_role.value_counts().to_dict()

    (OUT / "stats.json").write_text(json.dumps(stats, indent=2, default=float))
    print(json.dumps(stats, indent=2, default=float))


if __name__ == "__main__":
    main()
