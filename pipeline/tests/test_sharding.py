"""CI runs the pipeline tests as parallel shards (`PIPELINE_SHARD=i/N`, _sharding.py). Sharding must never drop a
test file: every file is in exactly one shard, new files included."""

import os
import re
import subprocess
import sys
from pathlib import Path

import _sharding
import pytest

CI_SHARDS = 5  # .github/workflows/ci.yml, job pipeline-tests, matrix.shard


def _check_partition(files: list[str], shards: list[list[str]]) -> None:
    flat = [f for s in shards for f in s]
    assert len(flat) == len(set(flat)), "a test file is in more than one shard"
    assert set(flat) == set(files), "a test file is in no shard"


@pytest.mark.parametrize("n", [1, 2, CI_SHARDS, 4, 7])
def test_every_test_file_is_in_exactly_one_shard(n):
    files = _sharding.test_files()
    assert "test_sharding.py" in files and "conftest.py" not in files
    _check_partition(files, _sharding.assign(files, _sharding.load_durations(), n))


def test_a_new_file_missing_from_the_duration_map_still_runs(tmp_path):
    for name in ("test_a.py", "test_b.py", "test_new_one.py", "test_new_two.py"):
        (tmp_path / name).write_text("", encoding="utf-8")
    (tmp_path / "fixtures").mkdir()
    (tmp_path / "fixtures" / "test_not_a_test.py").write_text("", encoding="utf-8")
    files = _sharding.test_files(tmp_path)
    assert files == ["test_a.py", "test_b.py", "test_new_one.py", "test_new_two.py"]
    shards = _sharding.assign(files, {"test_a.py": 100.0, "test_b.py": 1.0, "test_gone.py": 50.0}, 2)
    _check_partition(files, shards)
    assert shards == [["test_a.py"], ["test_b.py", "test_new_one.py", "test_new_two.py"]]  # new files: lightest


def test_the_duration_map_lists_only_existing_files():
    """A stale entry does no harm (it is ignored), but a renamed file loses its measured time: keep the map current."""
    assert set(_sharding.load_durations()) <= set(_sharding.test_files())


def test_ci_shards_are_balanced():
    """Measured map: no CI shard is more than 25% above the ideal even split."""
    durations = _sharding.load_durations()
    shards = _sharding.assign(_sharding.test_files(), durations, CI_SHARDS)
    totals = [sum(durations.get(f, _sharding.DEFAULT_SECONDS) for f in s) for s in shards]
    assert max(totals) <= 1.25 * sum(totals) / CI_SHARDS, totals


@pytest.mark.parametrize("value", ["1/3", "3/3", " 2/3 "])
def test_shard_values_parse(value):
    assert _sharding.parse_shard(value.strip())[1] == 3


@pytest.mark.parametrize("value", ["0/3", "4/3", "1", "a/b", "1/0"])
def test_bad_shard_values_are_refused(value):
    with pytest.raises(ValueError):
        _sharding.parse_shard(value)


def test_pytest_collects_each_file_in_exactly_one_shard():
    """End to end through conftest: the files pytest collects under each PIPELINE_SHARD add up to the full suite."""
    tests = Path(__file__).parent

    def collected(shard: str | None) -> dict[str, int]:
        """{test file: number of tests} as `pytest --collect-only -qq` prints it."""
        env = {k: v for k, v in os.environ.items() if k != _sharding.ENV}
        if shard:
            env[_sharding.ENV] = shard
        out = subprocess.run([sys.executable, "-m", "pytest", str(tests), "--collect-only", "-qq",
                              "-p", "no:cacheprovider"],
                             capture_output=True, text=True, env=env, cwd=tests.parent, check=True).stdout
        return {m[1]: int(m[2]) for m in re.finditer(r"^(\S+\.py): (\d+)$", out, re.MULTILINE)}

    full = collected(None)
    parts = [collected(f"{i}/{CI_SHARDS}") for i in range(1, CI_SHARDS + 1)]
    assert len(full) == len(_sharding.test_files()) and all(parts)
    merged: dict[str, int] = {}
    for part in parts:
        assert not set(part) & set(merged), "a test file was collected by two shards"
        merged.update(part)
    assert merged == full  # same files, same number of tests in each
