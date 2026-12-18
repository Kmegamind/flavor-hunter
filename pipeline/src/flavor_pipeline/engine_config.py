"""The weighted-dimension list (issue #43, AC-11-23): validate data/seed/engine_config.json, load it into
`public.engine_config`.

The seed is the one list of dimensions that carry ranking weight, each with the verdict it earned in a recorded
study (`verdicts`, `studies`); serving_temp and bitter stay off with their reason (`offVector`). `validate` repeats
the checks of apps/web/src/engine/config/weighted-dimensions.ts, so a list without evidence never reaches the
database. The engine reads the active row; its `version` is stored with every pick as `engine_version`, so a
version names one list for good: loading a different configuration under an existing version is refused.

Run on its own: `uv run --project pipeline python -m flavor_pipeline.engine_config [--database-url URL]`.
"""

import argparse
import json
import math
import sys
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb

from flavor_pipeline.database import REPO_ROOT
from flavor_pipeline.staging.catalog import DIMS

SEED_PATH = REPO_ROOT / "data" / "seed" / "engine_config.json"

# Off the vector until the owner decides (17-dim audit section 6); mirrors EXCLUDED_FROM_WEIGHTS in config.ts.
EXCLUDED = ("serving_temp", "bitter")
VERDICTS = ("pass", "coarse", "fail")
# Pre-registered for the #21 study (docs/research/2026-12-18-llm-self-consistency.md).
PASS_ALPHA = 0.8
MIN_ALPHA = 0.667


class EngineConfigError(ValueError):
    pass


def verdict_by_rule(alpha: float, ci_low: float) -> str:
    """pass: alpha >= 0.80 and CI lower bound >= 0.667; coarse: alpha >= 0.667 otherwise; fail: below."""
    if alpha >= PASS_ALPHA and ci_low >= MIN_ALPHA:
        return "pass"
    return "coarse" if alpha >= MIN_ALPHA else "fail"


def _number(x: object) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def validate(data: object) -> list[str]:
    """Problems with an engine configuration's weighted-dimension list; empty = valid."""
    if not isinstance(data, dict):
        return ["engine_config must be an object"]
    problems: list[str] = []
    version = data.get("version")
    if not isinstance(version, str) or not version.strip() or len(version) > 128:
        problems.append("version must be a non-empty string of at most 128 characters")
    weights = data.get("dimensionWeights")
    bins = data.get("coarseBins", {})
    studies = data.get("studies")
    verdicts = data.get("verdicts")
    off = data.get("offVector")
    for name, value in (("dimensionWeights", weights), ("coarseBins", bins), ("studies", studies),
                        ("verdicts", verdicts), ("offVector", off)):
        if not isinstance(value, dict):
            problems.append(f"{name} must be an object")
    if problems:
        return problems

    weighted = []
    for dim, w in weights.items():
        if dim not in DIMS:
            problems.append(f"unknown dimension {dim} in dimensionWeights")
        elif not _number(w) or w < 0:
            problems.append(f"dimensionWeights.{dim} must be a number >= 0")
        elif w > 0:
            weighted.append(dim)

    for dim, v in verdicts.items():
        if dim not in DIMS:
            problems.append(f"unknown dimension {dim} in verdicts")
            continue
        if not isinstance(v, dict):
            problems.append(f"verdicts.{dim} must be an object")
            continue
        if v.get("verdict") not in VERDICTS:
            problems.append(f"verdicts.{dim}.verdict must be one of {', '.join(VERDICTS)}")
        if not isinstance(studies.get(v.get("study")), dict):
            problems.append(f"verdicts.{dim} cites study {v.get('study')}, which is not in studies")
        nums = [v.get(k) for k in ("alpha", "ciLow", "ciHigh")]
        if not all(_number(n) and -1 <= n <= 1 for n in nums):
            problems.append(f"verdicts.{dim}: alpha, ciLow and ciHigh must be numbers in [-1, 1]")
            continue
        alpha, ci_low, ci_high = nums
        if not ci_low <= alpha <= ci_high:
            problems.append(f"verdicts.{dim} needs ciLow <= alpha <= ciHigh")
        elif v.get("verdict") in VERDICTS and v["verdict"] != verdict_by_rule(alpha, ci_low):
            problems.append(f"verdicts.{dim} says {v['verdict']}, but the rule gives "
                            f"{verdict_by_rule(alpha, ci_low)}")

    for dim in weighted:
        v = verdicts.get(dim)
        if not isinstance(v, dict):
            problems.append(f"{dim} carries weight but has no recorded verdict (AC-11-23)")
        elif v.get("verdict") not in ("pass", "coarse"):
            problems.append(f"{dim} carries weight but its verdict is {v.get('verdict')}")
        elif v["verdict"] == "coarse" and dim not in bins:
            problems.append(f"{dim} is coarse in {v.get('study')} and needs coarse bins to carry weight")
        if dim in EXCLUDED:
            problems.append(f"{dim} stays off the vector until the owner decides (AC-11-23)")

    for dim, reason in off.items():
        if dim not in DIMS:
            problems.append(f"unknown dimension {dim} in offVector")
        elif not isinstance(reason, str) or not reason.strip():
            problems.append(f"offVector.{dim} must give a reason")
        elif dim in weighted:
            problems.append(f"{dim} is in offVector but carries weight")
    for dim in EXCLUDED:
        if dim not in off:
            problems.append(f"{dim} needs its reason in offVector")
    return problems


def read_seed(path: Path = SEED_PATH) -> dict:
    """Read and validate the seed file; raises EngineConfigError listing every problem."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    problems = validate(data)
    if problems:
        raise EngineConfigError(f"{path}: invalid engine configuration:\n  " + "\n  ".join(problems))
    return data


def write_engine_config(conn: psycopg.Connection, data: dict) -> None:
    """Insert `data` as a version (if new) and make it the only active one, inside the caller's transaction."""
    version = data["version"]
    row = conn.execute("select config = %s from public.engine_config where version = %s",
                       (Jsonb(data), version)).fetchone()
    if row is None:
        conn.execute("insert into public.engine_config (version, config) values (%s, %s)", (version, Jsonb(data)))
    elif not row[0]:
        raise EngineConfigError(f"engine_config version {version} is already loaded with a different "
                                "configuration; give the changed list a new version (picks store it)")
    conn.execute("update public.engine_config set is_active = false where is_active and version <> %s", (version,))
    conn.execute("update public.engine_config set is_active = true where version = %s", (version,))


def load_engine_config(url: str, path: Path = SEED_PATH) -> str:
    """Validate the seed and load it as the active engine configuration, in one transaction. Returns its version."""
    data = read_seed(path)
    with psycopg.connect(url) as conn:  # commit on success, rollback on any error
        write_engine_config(conn, data)
    return data["version"]


def main(argv: list[str] | None = None) -> int:
    from flavor_pipeline.database import redact, resolve_database_url

    ap = argparse.ArgumentParser(prog="python -m flavor_pipeline.engine_config", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database-url", help="Postgres URL (default: env DATABASE_URL, then the repo's .env)")
    ap.add_argument("--seed", type=Path, default=SEED_PATH, help="engine configuration JSON")
    args = ap.parse_args(argv)
    try:
        url = resolve_database_url(args.database_url)
        version = load_engine_config(url, args.seed)
    except (EngineConfigError, LookupError, ValueError, psycopg.Error) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    print(f"engine_config ({redact(url)}): active version {version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
