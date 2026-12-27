"""Split the pipeline test files into N CI shards (`PIPELINE_SHARD=i/N`), so the pytest job runs as parallel jobs.

The split is by FILE, so module-scoped fixtures (one fh_test_* database per module, dbt builds) stay in one shard.
`shards.json` holds each file's measured duration in seconds (local run, `pytest -n 4 --durations=0`, summed per
file). Files are assigned greedily, longest first, to the shard with the least total time so far (ties: lower shard
number, files by name), so the split is the same on every machine and every xdist worker.

No test is ever skipped by sharding: a test file missing from `shards.json` (a new file) still goes to a shard, the
one lightest at that point, with `DEFAULT_SECONDS` as its estimate. test_sharding.py checks that the shards together
hold every test file exactly once. Refresh `shards.json` when the split gets uneven (see its `how` key).
"""

import json
import os
from pathlib import Path

TESTS_DIR = Path(__file__).parent
DURATIONS_FILE = TESTS_DIR / "shards.json"
DEFAULT_SECONDS = 10.0  # estimate for a test file not yet in shards.json
ENV = "PIPELINE_SHARD"


def test_files(tests_dir: Path = TESTS_DIR) -> list[str]:
    """Every test file pytest would collect from the tests folder, as paths relative to it (sorted)."""
    return sorted(p.relative_to(tests_dir).as_posix() for p in tests_dir.rglob("test_*.py")
                  if "fixtures" not in p.relative_to(tests_dir).parts)


def load_durations(path: Path = DURATIONS_FILE) -> dict[str, float]:
    return {k: float(v) for k, v in json.loads(path.read_text(encoding="utf-8"))["seconds"].items()}


def assign(files: list[str], durations: dict[str, float], n: int) -> list[list[str]]:
    """Split `files` into `n` lists (one per shard). Known files first, longest first; then new files by name."""
    if n < 1:
        raise ValueError("shard count must be at least 1")
    known = sorted((f for f in files if f in durations), key=lambda f: (-durations[f], f))
    new = sorted(f for f in files if f not in durations)
    shards: list[list[str]] = [[] for _ in range(n)]
    totals = [0.0] * n
    for f in known + new:
        i = min(range(n), key=lambda k: (totals[k], k))
        shards[i].append(f)
        totals[i] += durations.get(f, DEFAULT_SECONDS)
    return [sorted(s) for s in shards]


def parse_shard(value: str) -> tuple[int, int]:
    """`"2/3"` -> (2, 3). Shards are numbered from 1."""
    try:
        i, n = (int(x) for x in value.split("/"))
    except ValueError:
        raise ValueError(f"{ENV} must look like i/N (e.g. 1/3), got {value!r}") from None
    if not 1 <= i <= n:
        raise ValueError(f"{ENV}={value!r}: shard number must be between 1 and N")
    return i, n


def files_for_current_shard() -> set[str] | None:
    """The test files of the shard named by `PIPELINE_SHARD`, or None when it is unset (run everything)."""
    value = os.environ.get(ENV, "").strip()
    if not value:
        return None
    i, n = parse_shard(value)
    return set(assign(test_files(), load_durations(), n)[i - 1])
