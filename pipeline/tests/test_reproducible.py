"""#58: one command, byte-identical outputs and a run report (AC-11-01, AC-11-02, AC-11-03).

AC-11-03: the same inputs give byte-identical staging CSVs and mart exports. Staging is checked in two
subprocesses with different PYTHONHASHSEED values (set iteration order is the usual source of drift); the marts
are checked by running `flavor-pipeline all --offline` twice, each on its own fresh database.
AC-11-02: the run report records the catalog path + sha256 and each source's manifest.json.
"""

import hashlib
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest

from flavor_pipeline import cli
from flavor_pipeline.config import load_config
from flavor_pipeline.run import OUT, run


def _sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def _cli_args(cmd: str, repo: Path, fixtures: Path, staging: Path, *extra: str) -> list[str]:
    return [cmd, *extra, "--external-dir", str(repo / "data" / "external"), "--staging-dir", str(staging),
            "--catalog-csv", str(fixtures / "catalog" / "dishes.csv"),
            "--catalog-countries", str(fixtures / "catalog" / "fh-data.json")]


# ---------------------------------------------------------------- staging (no database)

def test_staging_is_byte_identical_across_runs_and_hash_seeds(repo, fixtures):
    hashes = []
    for seed in ("0", "4242"):
        staging = repo / f"staging_{seed}"
        env = {**os.environ, "PYTHONHASHSEED": seed}
        done = subprocess.run([sys.executable, "-m", "flavor_pipeline.cli",
                               *_cli_args("run", repo, fixtures, staging, "--offline")],
                              env=env, capture_output=True, text=True, check=False)
        assert done.returncode == 0, done.stderr
        hashes.append({f: _sha(staging / f) for f in OUT.values()})
    assert hashes[0] == hashes[1]


def test_run_report_records_catalog_sha256_and_source_manifests(repo, fixtures, capsys):
    staging = repo / "data" / "staging"
    assert cli.main(_cli_args("run", repo, fixtures, staging, "--offline")) == 0
    rep = json.loads((staging / "run_report.json").read_text(encoding="utf-8"))
    cat = rep["catalog"]["csv"]
    assert cat["path"] == str((fixtures / "catalog" / "dishes.csv").resolve())
    assert cat["sha256"] == _sha(fixtures / "catalog" / "dishes.csv")
    assert rep["catalog"]["countries_json"]["sha256"] == _sha(fixtures / "catalog" / "fh-data.json")
    for name in ("worldcuisines", "wikidata"):
        on_disk = json.loads((repo / "data" / "external" / name / "manifest.json").read_text(encoding="utf-8"))
        assert rep["sources"][name] == on_disk  # URL, licence, row counts, sha256, fetch time
    assert rep["sources"]["worldcuisines"]["source_url"].startswith("https://")
    assert {f["name"] for f in rep["sources"]["worldcuisines"]["files"]} == {"food_kb_text.json",
                                                                           "food_kb_text.csv"}
    assert rep["staging"] == {f: {"rows": rep["staging"][f]["rows"], "sha256": _sha(staging / f)}
                              for f in OUT.values()}
    assert rep["staging"][OUT["catalog"]]["rows"] == 10
    assert rep["marts"] is None  # `run` stops before the database
    assert len(rep["outputs_sha256"]) == 64
    md = (staging / "run_report.md").read_text(encoding="utf-8")
    assert cat["sha256"] in md and "worldcuisines" in md and "food_kb_text.json" in md
    assert "run report written to" in capsys.readouterr().out


def test_run_report_reads_manifests_from_disk_when_fetch_is_skipped(repo):
    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    run(cfg, offline=True)  # writes the manifests
    from flavor_pipeline.report import write_run_report

    run(cfg, skip_fetch=True)
    rep = json.loads(write_run_report(cfg).with_suffix(".json").read_text(encoding="utf-8"))
    assert rep["sources"]["wikidata"]["source"] == "wikidata"
    assert rep["sources"]["worldcuisines"]["licence"]


def test_run_report_says_when_a_source_has_no_manifest(repo):
    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    run(cfg, skip_fetch=True)  # the fixture folders hold raw files but no manifest.json
    from flavor_pipeline.report import write_run_report

    md = write_run_report(cfg)
    rep = json.loads(md.with_suffix(".json").read_text(encoding="utf-8"))
    assert rep["sources"] == {"worldcuisines": None, "wikidata": None}
    assert "no manifest.json" in md.read_text(encoding="utf-8")


def test_outputs_fingerprint_depends_only_on_output_hashes():
    from flavor_pipeline.report import outputs_fingerprint

    a = outputs_fingerprint({"x.csv": {"rows": 1, "sha256": "aa"}}, {"dim_dish": {"rows": 2, "sha256": "bb"}})
    b = outputs_fingerprint({"x.csv": {"rows": 1, "sha256": "aa"}}, {"dim_dish": {"rows": 2, "sha256": "bb"}})
    c = outputs_fingerprint({"x.csv": {"rows": 1, "sha256": "ab"}}, {"dim_dish": {"rows": 2, "sha256": "bb"}})
    assert a == b != c


# ---------------------------------------------------------------- one command, two databases

@pytest.fixture
def two_dbs():
    """Two fresh databases (fh_test_58_*), dropped afterwards. Skipped without a server unless required."""
    import psycopg
    from psycopg import sql

    from flavor_pipeline.database import resolve_database_url, with_dbname

    admin = os.environ.get("FH_TEST_DATABASE_URL")
    if not admin:
        try:
            admin = resolve_database_url()
        except LookupError:
            admin = None
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    names = [f"fh_test_58_{uuid.uuid4().hex[:8]}" for _ in range(2)]
    root = with_dbname(admin, "postgres")
    try:
        with psycopg.connect(root, autocommit=True) as c:
            for n in names:
                c.execute(sql.SQL("create database {}").format(sql.Identifier(n)))
    except psycopg.OperationalError as e:
        if required:
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        yield [with_dbname(admin, n) for n in names]
    finally:
        with psycopg.connect(root, autocommit=True) as c:
            for n in names:
                c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(n)))


def test_all_twice_gives_byte_identical_staging_and_mart_exports(repo, fixtures, two_dbs, capsys):
    reports = []
    for i, url in enumerate(two_dbs):
        staging = repo / f"staging_{i}"
        code = cli.main(_cli_args("all", repo, fixtures, staging, "--offline", "--database-url", url))
        out = capsys.readouterr().out
        assert code == 0, out
        assert "all steps passed" in out and "run report written to" in out
        rep = json.loads((staging / "run_report.json").read_text(encoding="utf-8"))
        assert rep["dbt_build_exit_code"] == 0
        assert rep["published"]  # app catalog tables were replaced
        for name, meta in rep["marts"].items():
            assert meta["sha256"] == _sha(staging / "marts" / f"{name}.csv")
        reports.append(rep)
    a, b = reports
    assert {"dim_dish", "dish_dietary", "dish_ingredients", "dish_aliases", "dish_external_refs", "dim_place",
            "dq_summary"} <= set(a["marts"])
    assert a["marts"]["dim_dish"]["rows"] == 10
    assert a["staging"] == b["staging"]
    assert a["marts"] == b["marts"]
    assert a["outputs_sha256"] == b["outputs_sha256"]
