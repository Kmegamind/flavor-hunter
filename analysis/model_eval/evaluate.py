"""Model evaluation harness (issue #94, AC-11-25 to AC-11-27; plan docs/research/model-evaluation-plan.md).

Scores three rankers (full, region-only, popular) on each evaluation rater's eaten-and-rated dishes and writes
the decision table. The rankers themselves are built elsewhere (#99); this harness reads their per-dish scores.

Inputs (CSV, random study ids only; no names, emails or interview material):
- participants: study_id, consent_order, status (completed / withdrawn / test); optional group (dev / eval)
  if the rating tool assigned it at consent; otherwise the seeded block-of-3 split is applied here.
- ratings: study_id, dish_id, answer (loved / fine / not_for_me / not_eaten); optional would_try
  (yes / maybe / no) for uneaten dishes, stratum (home / widely_known / random), eligible (bool).
- scores: study_id, dish_id, ranker, score. Rankers: full, region_only, popular; optional popular_m1 and
  popular_m10 for sensitivity analysis 3.
- temporal (optional): study_id, dish_id, ranker, score, answer (post-meal feedback after the cut-off).

Fewer than 8 analysable evaluation users: no CI, no p, no verdict ("descriptive pilot, no verdict"); the harness
still runs for any number of raters, including one.

Run from the repo root:
    uv run --project analysis python analysis/model_eval/evaluate.py --synthetic
    uv run --project analysis python analysis/model_eval/evaluate.py \
        --participants P.csv --ratings R.csv --scores S.csv [--temporal T.csv]
Output goes to data/staging/model_eval/ (git-ignored).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from metrics import (
    BOOTSTRAP_SEED,
    GAINS,
    HIT_K,
    LOVED_GAIN,
    MIN_EVAL_USERS_FOR_VERDICT,
    MIN_RATED_DISHES,
    MUI,
    N_RESAMPLES,
    TEMPORAL_MIN_ANSWERS,
    WOULD_TRY_GAINS,
    K,
    holm,
    ndcg_at_k,
    null_false_useful_rate,
    paired_bootstrap,
    split_users,
    temporal_set_qualifies,
    tie_aware_hit_rate,
    verdict,
    wilcoxon_p,
)

REPO = HERE.parents[1]
OUT = REPO / "data" / "staging" / "model_eval"

RANKERS = ("full", "region_only", "popular")
COMPARISONS = {"A: full - region-only": "region_only", "B: full - popular": "popular"}
PILOT = "descriptive pilot, no verdict"


# --- per-user metrics -------------------------------------------------------------------------


def _user_metric(
    scores: pd.DataFrame, items: pd.DataFrame, gain_col: str, ranker: str, fn
) -> float | None:
    s = scores[scores["ranker"] == ranker][["dish_id", "score"]]
    merged = items.merge(s, on="dish_id", how="left")
    if merged["score"].isna().any():
        missing = merged.loc[merged["score"].isna(), "dish_id"].tolist()[:3]
        raise ValueError(f"ranker {ranker} has no score for dishes {missing}")
    return fn(merged["score"].tolist(), merged[gain_col].astype(int).tolist())


def per_user_table(
    ratings: pd.DataFrame, scores: pd.DataFrame, rankers: list[str]
) -> pd.DataFrame:
    """One row per user: NDCG@6 and hit rate@3 per ranker over eaten-and-rated dishes, would-try NDCG@6,
    per-stratum NDCG@6, and analysability flags."""
    rows = []
    for sid, r in ratings.groupby("study_id", sort=True):
        sc = scores[scores["study_id"] == sid]
        eaten = r[r["answer"].isin(GAINS)].assign(gain=lambda x: x["answer"].map(GAINS))
        row: dict = {"study_id": sid, "n_rated": len(eaten)}
        row["single_gain"] = eaten["gain"].nunique() == 1
        row["all_not_for_me"] = len(eaten) > 0 and bool((eaten["gain"] == 0).all())
        row["analysable"] = len(eaten) >= MIN_RATED_DISHES and not row["all_not_for_me"]
        for rk in rankers:
            if row["analysable"]:
                row[f"ndcg_{rk}"] = _user_metric(
                    sc, eaten, "gain", rk, lambda s, g: ndcg_at_k(s, g, K)
                )
                row[f"hit_{rk}"] = _user_metric(
                    sc,
                    eaten,
                    "gain",
                    rk,
                    lambda s, g: tie_aware_hit_rate(s, g, HIT_K, LOVED_GAIN),
                )
                if "stratum" in eaten:
                    for stratum, part in eaten.groupby("stratum"):
                        row[f"ndcg_{rk}@{stratum}"] = _user_metric(
                            sc, part, "gain", rk, lambda s, g: ndcg_at_k(s, g, K)
                        )
            if "would_try" in r:
                wt = r[
                    (r["answer"] == "not_eaten") & r["would_try"].isin(WOULD_TRY_GAINS)
                ]
                wt = wt.assign(gain=wt["would_try"].map(WOULD_TRY_GAINS))
                if len(wt) >= MIN_RATED_DISHES:
                    row[f"wouldtry_{rk}"] = _user_metric(
                        sc, wt, "gain", rk, lambda s, g: ndcg_at_k(s, g, K)
                    )
        rows.append(row)
    return pd.DataFrame(rows)


# --- summaries --------------------------------------------------------------------------------


def _mean_ci(values: pd.Series, n_resamples: int, with_ci: bool) -> dict:
    v = values.dropna().astype(float)
    out = {"n": int(v.size), "mean": float(v.mean()) if v.size else None}
    if with_ci and v.size >= 1:
        out["ci95"] = paired_bootstrap(
            {"x": v.to_numpy()}, n_resamples, BOOTSTRAP_SEED
        )["x"]["ci95"]
    return out


def _comparison_rows(
    users: pd.DataFrame, n_resamples: int, with_stats: bool
) -> list[dict]:
    diffs = {
        c: (users["ndcg_full"] - users[f"ndcg_{o}"]).to_numpy(float)
        for c, o in COMPARISONS.items()
    }
    rows = []
    if not with_stats:
        for c, d in diffs.items():
            rows.append(
                {
                    "comparison": c,
                    "n": int(d.size),
                    "mean": float(d.mean()) if d.size else None,
                    "per_user": [round(float(x), 4) for x in d],
                    "verdict": "no verdict",
                }
            )
        return rows
    boot = paired_bootstrap(diffs, n_resamples, BOOTSTRAP_SEED)
    names = list(diffs)
    p_holm = holm([boot[c]["p"] for c in names])
    w = [wilcoxon_p(diffs[c]) for c in names]
    w_holm = holm(w)
    for i, c in enumerate(names):
        b = boot[c]
        v = verdict(b["mean"], p_holm[i], b["ci975"])
        boot_sig = p_holm[i] < 0.05
        wil_sig = w_holm[i] < 0.05
        rows.append(
            {
                "comparison": c,
                "n": int(diffs[c].size),
                "mean": b["mean"],
                "ci95": b["ci95"],
                "ci975": b["ci975"],
                "p": b["p"],
                "p_holm": p_holm[i],
                "wilcoxon_p": w[i],
                "wilcoxon_p_holm": w_holm[i],
                "wilcoxon_disagrees": boot_sig != wil_sig,
                "verdict": v,
                "null_false_useful_rate": null_false_useful_rate(
                    int(diffs[c].size),
                    float(np.std(diffs[c], ddof=1)) if diffs[c].size > 1 else 0.0,
                ),
            }
        )
    return rows


def _engine_after(rows: list[dict], with_stats: bool) -> str:
    """Plan section 8.2."""
    if not with_stats:
        return "no change"
    v = {r["comparison"]: r["verdict"] for r in rows}
    if v["A: full - region-only"] == "useful" and v["B: full - popular"] == "useful":
        return "full"
    return "region-only"


def _sensitivity(
    users: pd.DataFrame, dev_users: pd.DataFrame, rankers: list[str], n_resamples: int
) -> dict:
    """Plan section 9 (reported, never changes the verdict). Concept-group exclusion (item 2) needs the
    catalog's concept groups and is not computed here."""
    out: dict = {}

    def summary(df: pd.DataFrame, other: str) -> dict:
        d = (df["ndcg_full"] - df[f"ndcg_{other}"]).dropna().to_numpy(float)
        res = {"n": int(d.size), "mean": float(d.mean()) if d.size else None}
        if d.size >= MIN_EVAL_USERS_FOR_VERDICT:
            res["ci95"] = paired_bootstrap({"x": d}, n_resamples, BOOTSTRAP_SEED)["x"][
                "ci95"
            ]
        return res

    multi = users[~users["single_gain"]]
    out["1_excluding_single_gain_users"] = {
        c: summary(multi, o) for c, o in COMPARISONS.items()
    }
    for variant in ("popular_m1", "popular_m10"):
        if variant in rankers:
            out[f"3_full_minus_{variant}"] = summary(users, variant)
    both = pd.concat([users, dev_users])
    out["4_with_development_users"] = {
        c: summary(both, o) for c, o in COMPARISONS.items()
    }
    return out


def _temporal(temporal: pd.DataFrame | None, n_resamples: int) -> dict:
    """AC-11-25: descriptive only, reported only if >= 15 users have >= 5 later feedback answers."""
    if temporal is None or temporal.empty:
        return {"reported": False, "qualifying_users": 0}
    answers = temporal[temporal["answer"].isin(GAINS)]
    counts = (
        answers.drop_duplicates(["study_id", "dish_id"])
        .groupby("study_id")
        .size()
        .to_dict()
    )
    qualifying = sum(1 for c in counts.values() if c >= TEMPORAL_MIN_ANSWERS)
    if not temporal_set_qualifies(counts):
        return {"reported": False, "qualifying_users": qualifying}
    ratings = answers[["study_id", "dish_id", "answer"]].drop_duplicates(
        ["study_id", "dish_id"]
    )
    scores = answers[["study_id", "dish_id", "ranker", "score"]]
    per_ranker: dict = {}
    for rk in RANKERS:
        vals = []
        for sid, r in ratings.groupby("study_id"):
            if len(r) < TEMPORAL_MIN_ANSWERS:
                continue
            items = r.assign(gain=r["answer"].map(GAINS))
            v = _user_metric(
                scores[scores["study_id"] == sid],
                items,
                "gain",
                rk,
                lambda s, g: ndcg_at_k(s, g, K),
            )
            if v is not None:
                vals.append(v)
        per_ranker[rk] = _mean_ci(
            pd.Series(vals, dtype=float), n_resamples, with_ci=True
        )
    return {
        "reported": True,
        "qualifying_users": qualifying,
        "label": "descriptive only",
        "ndcg6": per_ranker,
    }


# --- main entry ------------------------------------------------------------------------------


def evaluate(
    participants: pd.DataFrame,
    ratings: pd.DataFrame,
    scores: pd.DataFrame,
    temporal: pd.DataFrame | None = None,
    n_resamples: int = N_RESAMPLES,
) -> dict:
    if "eligible" in ratings and not ratings["eligible"].astype(bool).all():
        bad = (
            ratings.loc[~ratings["eligible"].astype(bool), ["study_id", "dish_id"]]
            .head(3)
            .to_dict("records")
        )
        raise ValueError(
            f"rated dishes fail the shared eligibility function; stopping: {bad}"
        )
    missing = set(RANKERS) - set(scores["ranker"].unique())
    if missing:
        raise ValueError(f"missing ranker scores: {sorted(missing)}")
    rankers = [r for r in scores["ranker"].unique().tolist()]

    p = participants.sort_values("consent_order")
    test_ids = set(p.loc[p["status"] == "test", "study_id"])
    raters = p[~p["study_id"].isin(test_ids)]
    if "group" in raters:
        group = dict(zip(raters["study_id"], raters["group"], strict=True))
    else:
        group = split_users(raters["study_id"].tolist())
    withdrawn = set(raters.loc[raters["status"] == "withdrawn", "study_id"])
    kept = [sid for sid in raters["study_id"] if sid not in withdrawn]

    table = per_user_table(ratings[ratings["study_id"].isin(kept)], scores, rankers)
    if table.empty:
        table = pd.DataFrame(
            columns=[
                "study_id",
                "n_rated",
                "single_gain",
                "all_not_for_me",
                "analysable",
            ]
        )
    table["group"] = table["study_id"].map(group)
    eval_all = table[table["group"] == "eval"]
    eval_users = eval_all[eval_all["analysable"].astype(bool)]
    dev_users = table[(table["group"] == "dev") & table["analysable"].astype(bool)]

    counts = {
        "raters": len(raters),
        "test_sessions": len(test_ids),
        "withdrawn": len(withdrawn),
        "dev": sum(1 for s in kept if group.get(s) == "dev"),
        "eval": sum(1 for s in kept if group.get(s) == "eval"),
        "eval_below_six_dishes": int((eval_all["n_rated"] < MIN_RATED_DISHES).sum()),
        "eval_all_not_for_me": int(
            (
                (eval_all["n_rated"] >= MIN_RATED_DISHES)
                & eval_all["all_not_for_me"].astype(bool)
            ).sum()
        ),
        "eval_analysable": len(eval_users),
        "dev_analysable": len(dev_users),
    }
    with_stats = counts["eval_analysable"] >= MIN_EVAL_USERS_FOR_VERDICT
    rows = (
        _comparison_rows(eval_users, n_resamples, with_stats)
        if len(eval_users)
        else [
            {
                "comparison": c,
                "n": 0,
                "mean": None,
                "per_user": [],
                "verdict": "no verdict",
            }
            for c in COMPARISONS
        ]
    )

    def per_ranker(prefix: str) -> dict:
        return {
            rk: _mean_ci(eval_users[f"{prefix}{rk}"], n_resamples, with_stats)
            for rk in RANKERS
            if f"{prefix}{rk}" in eval_users
        }

    secondary = {
        "label": "exploratory, unadjusted",
        "hit_rate3": per_ranker("hit_"),
        "would_try_ndcg6": per_ranker("wouldtry_"),
        "per_stratum_ndcg6": {
            col.split("@", 1)[1] + " / " + col.split("@", 1)[0][5:]: _mean_ci(
                eval_users[col], n_resamples, with_stats
            )
            for col in sorted(
                c for c in eval_users.columns if c.startswith("ndcg_") and "@" in c
            )
            if col.split("@", 1)[0][5:] in RANKERS
        },
    }
    return {
        "mode": "verdict" if with_stats else PILOT,
        "settings": {
            "k": K,
            "mui": MUI,
            "n_resamples": n_resamples,
            "bootstrap_seed": BOOTSTRAP_SEED,
        },
        "counts": counts,
        "decision_table": rows,
        "engine_after": _engine_after(rows, with_stats),
        "ndcg6_by_ranker": per_ranker("ndcg_"),
        # Pilot only: dev and eval raters together, so a one-rater pilot still shows its numbers.
        "pilot_all_raters_ndcg6": None
        if with_stats
        else {
            rk: _mean_ci(
                pd.concat([eval_users, dev_users])[f"ndcg_{rk}"], n_resamples, False
            )
            for rk in RANKERS
            if f"ndcg_{rk}" in eval_users or f"ndcg_{rk}" in dev_users
        },
        "secondary": secondary,
        "sensitivity": _sensitivity(eval_users, dev_users, rankers, n_resamples)
        if len(eval_users)
        else {},
        "temporal": _temporal(temporal, n_resamples),
    }


# --- synthetic data ---------------------------------------------------------------------------


def generate_synthetic(
    n_raters: int = 30, seed: int = 0, n_dishes: int = 30, temporal_users: int = 0
) -> dict[str, pd.DataFrame | None]:
    """Synthetic study shaped like the rating tool's export. Each rater has a latent liking per dish; the
    full ranker sees it with the least noise, then region-only, then popular. Not real data."""
    rng = np.random.default_rng(seed)
    participants = pd.DataFrame(
        {
            "study_id": [f"syn{i:03d}" for i in range(n_raters)],
            "consent_order": range(1, n_raters + 1),
            "status": "completed",
        }
    )
    strata = ["home", "widely_known", "random"]
    rating_rows, score_rows = [], []

    def scores_for(sid: str, dish: str, liking: float) -> None:
        noise = {
            "full": 0.6,
            "region_only": 0.9,
            "popular": 1.1,
            "popular_m1": 1.2,
            "popular_m10": 1.0,
        }
        for rk, sd in noise.items():
            score_rows.append(
                {
                    "study_id": sid,
                    "dish_id": dish,
                    "ranker": rk,
                    "score": round(liking + rng.normal(0, sd), 6),
                }
            )

    for sid in participants["study_id"]:
        for j in range(n_dishes):
            dish = f"d{j:03d}"
            liking = rng.normal()
            if rng.random() < 0.6:
                answer = (
                    "loved"
                    if liking > 0.5
                    else "fine"
                    if liking > -0.5
                    else "not_for_me"
                )
                would_try = None
            else:
                answer = "not_eaten"
                would_try = (
                    "yes" if liking > 0.3 else "maybe" if liking > -0.5 else "no"
                )
            rating_rows.append(
                {
                    "study_id": sid,
                    "dish_id": dish,
                    "answer": answer,
                    "would_try": would_try,
                    "stratum": strata[j % 3],
                    "eligible": True,
                }
            )
            scores_for(sid, dish, liking)

    temporal = None
    if temporal_users:
        trows = []
        for u in range(temporal_users):
            sid = f"app{u:03d}"
            for j in range(TEMPORAL_MIN_ANSWERS):
                liking = rng.normal()
                answer = (
                    "loved"
                    if liking > 0.5
                    else "fine"
                    if liking > -0.5
                    else "not_for_me"
                )
                for rk, sd in {"full": 0.6, "region_only": 0.9, "popular": 1.1}.items():
                    trows.append(
                        {
                            "study_id": sid,
                            "dish_id": f"t{j:03d}",
                            "ranker": rk,
                            "score": liking + rng.normal(0, sd),
                            "answer": answer,
                        }
                    )
        temporal = pd.DataFrame(trows)
    return {
        "participants": participants,
        "ratings": pd.DataFrame(rating_rows),
        "scores": pd.DataFrame(score_rows),
        "temporal": temporal,
    }


# --- report -----------------------------------------------------------------------------------


def _fmt(x) -> str:
    if x is None:
        return "-"
    if isinstance(x, tuple | list):
        return "[" + ", ".join(f"{v:.3f}" for v in x) + "]"
    if isinstance(x, float):
        return f"{x:.3f}"
    return str(x)


def render_markdown(report: dict) -> str:
    lines = [f"# Model evaluation: {report['mode']}", ""]
    if report["mode"] != "verdict":
        lines += [
            (
                f"Fewer than {MIN_EVAL_USERS_FOR_VERDICT} analysable evaluation users: no CI, no p-value, no verdict; "
                "the launch configuration stays (plan section 6)."
            ),
            "",
        ]
    lines += (
        ["## Counts", ""] + [f"- {k}: {v}" for k, v in report["counts"].items()] + [""]
    )
    lines += ["## Decision table", ""]
    if report["mode"] == "verdict":
        lines += [
            "| Comparison | n | Mean diff | 95 % CI | 97.5 % CI | p (boot) | p Holm | Wilcoxon p Holm | Verdict |",
            "|---|---:|---:|---|---|---:|---:|---:|---|",
        ]
        for r in report["decision_table"]:
            lines.append(
                f"| {r['comparison']} | {r['n']} | {_fmt(r['mean'])} | {_fmt(r['ci95'])} | {_fmt(r['ci975'])} "
                f"| {_fmt(r['p'])} | {_fmt(r['p_holm'])} | {_fmt(r['wilcoxon_p_holm'])} | {r['verdict']} |"
            )
        lines.append("")
        for r in report["decision_table"]:
            if r["wilcoxon_disagrees"]:
                lines.append(
                    f"- {r['comparison']}: Wilcoxon disagrees with the bootstrap; the bootstrap governs."
                )
            lines.append(
                f"- {r['comparison']}: false-useful rate under the null at n = {r['n']}: "
                f"{r['null_false_useful_rate']:.1%} (nominal 2.5 %)."
            )
    else:
        lines += [
            "| Comparison | n | Mean diff | Per-user differences | Verdict |",
            "|---|---:|---:|---|---|",
        ]
        for r in report["decision_table"]:
            lines.append(
                f"| {r['comparison']} | {r['n']} | {_fmt(r['mean'])} | {_fmt(r['per_user'])} | {r['verdict']} |"
            )
    lines += [
        "",
        f"Engine after the evaluation: **{report['engine_after']}**",
        "",
        "## NDCG@6 by ranker",
        "",
    ]
    for rk, v in report["ndcg6_by_ranker"].items():
        lines.append(
            f"- {rk}: mean {_fmt(v['mean'])}, 95 % CI {_fmt(v.get('ci95'))}, n = {v['n']}"
        )
    if report["pilot_all_raters_ndcg6"]:
        lines += [
            "",
            "## Pilot: NDCG@6 by ranker, development and evaluation raters together",
            "",
        ]
        for rk, v in report["pilot_all_raters_ndcg6"].items():
            lines.append(f"- {rk}: mean {_fmt(v['mean'])}, n = {v['n']}")
    lines += ["", "## Secondary metrics (exploratory, unadjusted)", ""]
    for name in ("hit_rate3", "would_try_ndcg6", "per_stratum_ndcg6"):
        for rk, v in report["secondary"][name].items():
            lines.append(
                f"- {name} {rk}: mean {_fmt(v['mean'])}, 95 % CI {_fmt(v.get('ci95'))}, n = {v['n']}"
            )
    lines += [
        "",
        "## Sensitivity (never changes the verdict)",
        "",
        "```",
        json.dumps(report["sensitivity"], indent=1),
    ]
    lines += ["```", "", "## Temporal set (descriptive only)", ""]
    t = report["temporal"]
    if not t["reported"]:
        lines.append(
            f"Not reported: {t['qualifying_users']} users qualify (needs 15 with >= 5 later answers)."
        )
    else:
        for rk, v in t["ndcg6"].items():
            lines.append(
                f"- {rk}: mean {_fmt(v['mean'])}, 95 % CI {_fmt(v.get('ci95'))}, n = {v['n']}"
            )
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument(
        "--synthetic",
        action="store_true",
        help="run on synthetic data (no real data needed)",
    )
    ap.add_argument("--n-raters", type=int, default=30)
    ap.add_argument(
        "--seed", type=int, default=0, help="synthetic data seed (not a plan seed)"
    )
    ap.add_argument("--participants", type=Path)
    ap.add_argument("--ratings", type=Path)
    ap.add_argument("--scores", type=Path)
    ap.add_argument("--temporal", type=Path)
    ap.add_argument("--out", type=Path, default=OUT)
    args = ap.parse_args(argv)

    if args.synthetic:
        data = generate_synthetic(n_raters=args.n_raters, seed=args.seed)
        name = "synthetic"
    else:
        if not (args.participants and args.ratings and args.scores):
            ap.error(
                "--participants, --ratings and --scores are required without --synthetic"
            )
        data = {
            "participants": pd.read_csv(args.participants),
            "ratings": pd.read_csv(args.ratings),
            "scores": pd.read_csv(args.scores),
            "temporal": pd.read_csv(args.temporal) if args.temporal else None,
        }
        name = "evaluation"
    report = evaluate(**data)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / f"{name}_report.json").write_text(
        json.dumps(report, indent=1, default=str)
    )
    md = render_markdown(report)
    (args.out / f"{name}_report.md").write_text(md)
    print(md)


if __name__ == "__main__":
    main()
