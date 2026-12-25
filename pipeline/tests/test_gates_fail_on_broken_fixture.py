"""#25: the error-severity quality gates on the dish marts (AC-11-08, AC-11-09, AC-07-01, AC-07-07).

The marts are built once from the staging fixtures (that build must pass every gate). Then each file in
fixtures/broken/ runs on its own copy of that database (`create database ... template ...`) and
`flavor-pipeline dbt test` runs the tests the file names (see fixtures/broken/README.md):

- `-- fails: <test>`: the test fails and the run exits non-zero, so a broken row stops the pipeline;
- `-- passes: <test>`: the test still passes (the gate is not stricter than the rule).

Gate SQL: pipeline/dbt/tests/gates/ (dietary logic, grammar) plus the column tests in
pipeline/dbt/models/marts/_dish_marts.yml and pipeline/dbt/tests/marts/.
"""

import json
import os
import re
import uuid
from pathlib import Path

import psycopg
import pytest
from psycopg import sql

from flavor_pipeline import cli
from flavor_pipeline.dbt import DBT_DIR, run_dbt, target_dir
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

HERE = Path(__file__).parent
STAGING_FIXTURES = HERE / "fixtures" / "staging"
BROKEN = HERE / "fixtures" / "broken"
CASES = sorted(BROKEN.glob("*.sql"))
GATES_DIR = DBT_DIR / "tests" / "gates"
MARTS = ["dim_dish", "dish_dietary", "dish_ingredients", "dish_aliases", "dish_external_refs"]
# the marts, everything they depend on, dim_place (dim_dish.country_code refers to it), and every test on them
SELECT = ["--select", *(f"+{m}" for m in MARTS), "+dim_place", "--indirect-selection", "cautious"]
ROW_CHANGE = re.compile(r"^\s*(insert|update|delete)\b", re.IGNORECASE)


def _expectations(path: Path) -> dict[str, str]:
    """Test name -> expected dbt status: `fails` -> fail, `errors` -> error (the test query itself breaks, which
    also stops the run), `passes` -> pass."""
    status = {"fails": "fail", "errors": "error", "passes": "pass"}
    text = path.read_text(encoding="utf-8")
    return {t: status[k] for k, t in re.findall(r"^-- (fails|errors|passes): (\S+)$", text, re.M)}


def _statements(path: Path) -> list[str]:
    body = "\n".join(line for line in path.read_text(encoding="utf-8").splitlines() if not line.startswith("--"))
    return [s.strip() for s in re.split(r";\s*$", body, flags=re.M) if s.strip()]


def _results() -> dict[str, str]:
    """Test name -> status in the last dbt invocation (target/run_results.json)."""
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"].split(".")[2]: r["status"] for r in results["results"]}


def _admin_url() -> str | None:
    from flavor_pipeline.database import resolve_database_url

    if os.environ.get("FH_TEST_DATABASE_URL"):
        return os.environ["FH_TEST_DATABASE_URL"]
    try:
        return resolve_database_url()
    except LookupError:
        return None


@pytest.fixture(scope="module")
def built():
    """(admin url, name of a database with the marts built from the staging fixtures, its build exit code)."""
    from flavor_pipeline.database import with_dbname

    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_gates"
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
        code = run_dbt(["build", *SELECT], url)
        yield admin, name, code, _results()
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


@pytest.fixture
def clone(built):
    """A fresh copy of the built database for one broken fixture; dropped afterwards."""
    from flavor_pipeline.database import with_dbname

    admin, template, code, _ = built
    assert code == 0, "the clean fixture build must pass before broken rows can prove anything"
    name = f"fh_test_{uuid.uuid4().hex[:8]}_broken"
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name), sql.Identifier(template)))
    try:
        yield with_dbname(admin, name)
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def test_clean_fixture_passes_every_gate(built):
    _, _, code, results = built
    assert code == 0
    gates = sorted(p.stem for p in GATES_DIR.glob("*.sql"))
    assert gates, "no gate tests found in pipeline/dbt/tests/gates/"
    assert {g: results.get(g) for g in gates} == {g: "pass" for g in gates}


def test_every_gate_is_error_severity_and_has_a_broken_fixture(built):
    """AC-11-08: a gate that only warns would not stop the run, and a gate no fixture breaks is unproven."""
    manifest = json.loads((target_dir() / "manifest.json").read_text(encoding="utf-8"))
    gate_tests = [n for n in manifest["nodes"].values() if n["resource_type"] == "test" and (
        n["original_file_path"].startswith(("tests/gates/", "tests/marts/"))
        or n["original_file_path"] == "models/marts/_dish_marts.yml")]
    assert gate_tests
    assert {n["name"]: n["config"]["severity"].lower() for n in gate_tests} == \
        {n["name"]: "error" for n in gate_tests}
    broken = {t for p in CASES for t, s in _expectations(p).items() if s != "pass"}
    assert {p.stem for p in GATES_DIR.glob("*.sql")} <= broken


@pytest.mark.parametrize("case", CASES, ids=[p.stem for p in CASES])
def test_broken_fixture(clone, case):
    expected = _expectations(case)
    assert expected, f"{case.name} names no test"
    with psycopg.connect(clone, autocommit=True) as c:
        for stmt in _statements(case):
            cur = c.execute(stmt)
            if ROW_CHANGE.match(stmt):
                assert cur.rowcount > 0, f"{case.name}: statement changed no row: {stmt[:80]}"
    code = cli.main(["dbt", "--database-url", clone, "test", "--select", *expected])
    results = _results()
    assert {t: results.get(t) for t in expected} == expected
    # any failing error-severity test makes the run exit non-zero; an allowed case alone exits 0
    assert (code != 0) == any(s != "pass" for s in expected.values())
