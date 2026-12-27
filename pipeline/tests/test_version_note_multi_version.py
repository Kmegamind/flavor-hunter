"""#300 / #251: the warn-severity dbt test `assert_dim_dish_version_note_multi_version` (AC-11-59).

AC-11-59: over the rows of concepts with more than one `source = catalog` row, the allowed null rate of `version_note`
is 0; a warn-severity dbt test counts the rows that break this and never stops the build or publish. A concept "has
more than one version" only by its `catalog` rows: `relabel_pending` rows never count (AC-11-49), and a
single-version concept may have a null note (the note is not shown).

One throwaway database, the staging fixture catalog plus the relabel fixture (fixtures/relabel/README.md): concept T-7
has the catalog row `T-7/ref` and the relabel_pending version row `T-7/egg`, both with a note; `T-3/ref` (single
version) has an empty note. The states, in order, each followed by a rebuild of `dim_dish` and the warn test alone:

  * "clean": the relabel as delivered: no multi-version catalog concept -> pass;
  * "pending blank": the pending `T-7/egg` loses its note -> still pass (a pending row never counts);
  * "two versions, one blank": `T-7/egg` becomes a catalog row (as #264 will do; the same copy as
    test_family_common_version.py) with its note still blank -> warn, count 1, and the warn never fails `dbt test`
    or publish;
  * "two versions, both noted": the note is delivered again -> pass.

Synthetic fixture data only.
"""

import json
import os
import uuid

import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_family_common_version import PENDING_COMMON, _flip_to_catalog
from test_relabel_catalog_safety import _admin_url, _relabel

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt, target_dir
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

WARN = "assert_dim_dish_version_note_multi_version"
SINGLE_BLANK = "T-3/ref"  # single-version concept delivered with an empty note


def _nodes() -> dict[str, dict]:
    manifest = json.loads((target_dir() / "manifest.json").read_text(encoding="utf-8"))
    return {n["name"]: n for n in manifest["nodes"].values() if n["resource_type"] == "test"}


def _warn_result() -> dict:
    """Status and failure count of the warn test in the last dbt run ("did not run" when it is not there)."""
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
    for r in results["results"]:
        if r["unique_id"].split(".")[2] == WARN:
            return {"status": r["status"], "failures": r.get("failures")}
    return {"status": "did not run", "failures": None}


def _rebuild(url: str) -> dict:
    """`dbt build` without the warn test (a partial build would leave models other tests read unbuilt), then the warn
    test alone."""
    code = run_dbt(["build", "--exclude", WARN], url)
    assert code == 0, "dbt build failed"
    test_code = run_dbt(["test", "--select", WARN], url)
    return {"test_code": test_code, **_warn_result()}


def _set_note(url: str, dish_id: str, note: str) -> None:
    with psycopg.connect(url, autocommit=True) as c:
        assert c.execute("update raw.relabel_dishes set version_note = %s where dish_id = %s",
                         (note, dish_id)).rowcount == 1, f"raw.relabel_dishes has no {dish_id} row"


def _note(url: str, schema: str, table: str, dish_id: str) -> tuple[str, str | None] | None:
    with psycopg.connect(url) as c:
        row = c.execute(sql.SQL("select source, version_note from {} where dish_id = %s").format(
            sql.Identifier(schema, table)), (dish_id,)).fetchone()
    return (row[0], row[1]) if row else None


@pytest.fixture(scope="module")
def states(tmp_path_factory):
    from flavor_pipeline.database import with_dbname

    rl = _relabel()
    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_vnote"
    try:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if required:
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        url = with_dbname(admin, name)
        migrate(url)
        load(url, STAGING_FIXTURES)
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel")))
        with psycopg.connect(url) as c:
            delivered = c.execute("select version_note from raw.relabel_dishes where dish_id = %s",
                                  (PENDING_COMMON,)).fetchone()[0]
        out: dict[str, dict] = {}
        out["clean"] = _rebuild(url)
        out["nodes"] = _nodes()
        out["clean"]["single_blank"] = _note(url, "marts", "dim_dish", SINGLE_BLANK)

        _set_note(url, PENDING_COMMON, "")
        out["pending_blank"] = _rebuild(url)
        out["pending_blank"]["row"] = _note(url, "marts", "dim_dish", PENDING_COMMON)

        _flip_to_catalog(url)
        out["one_blank"] = _rebuild(url)
        out["one_blank"]["row"] = _note(url, "marts", "dim_dish", PENDING_COMMON)
        try:
            pub.publish(url, gates_exit_code=0)
            out["one_blank"]["publish"] = "ok"
        except Exception as e:  # the test reports what stopped publish
            out["one_blank"]["publish"] = f"failed: {e}"

        _set_note(url, PENDING_COMMON, delivered)
        out["both_noted"] = _rebuild(url)
        yield out
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def test_fixture_states_are_what_the_test_needs(states):
    """Guard: the single-version blank note is null in dim_dish; T-7/egg is pending, then a catalog row with no note."""
    assert states["clean"]["single_blank"] == ("catalog", None)
    assert states["pending_blank"]["row"] == ("relabel_pending", None)
    assert states["one_blank"]["row"] == ("catalog", None)


def test_warn_test_exists_with_warn_severity(states):
    """AC-11-59: a singular dbt test of severity warn (it never stops the build), in the warn tests folder."""
    nodes = states["nodes"]
    assert WARN in nodes, f"dbt test {WARN} does not exist"
    assert nodes[WARN]["config"]["severity"].lower() == "warn"
    assert "warn" in nodes[WARN]["original_file_path"].split("/")[-2], nodes[WARN]["original_file_path"]


def test_no_warning_when_every_multi_version_row_has_a_note(states):
    """AC-11-59: pass on the clean build (a single-version concept with a null note is allowed) and when both catalog
    versions of T-7 carry a note."""
    assert states["clean"]["status"] == "pass", states["clean"]
    assert states["both_noted"]["status"] == "pass", states["both_noted"]


def test_a_relabel_pending_row_never_counts(states):
    """AC-11-59, AC-11-49: T-7 has one catalog row while T-7/egg is pending, so its blank note is not counted."""
    assert states["pending_blank"]["status"] == "pass", states["pending_blank"]


def test_one_catalog_version_without_a_note_warns_with_count_1(states):
    """AC-11-59: two catalog versions of T-7, one with a null note: the warn test warns and counts exactly that row."""
    assert states["one_blank"]["status"] == "warn", states["one_blank"]
    assert states["one_blank"]["failures"] == 1, states["one_blank"]


def test_the_warning_never_stops_dbt_test_or_publish(states):
    """AC-11-59: a missing note is not a safety problem: `dbt test` exits 0 on the warning and publish goes on."""
    assert states["one_blank"]["status"] == "warn", "the warn test did not run"
    assert states["one_blank"]["test_code"] == 0
    assert states["one_blank"]["publish"] == "ok"
