"""#259: error-severity dbt tests on the loaded popularity (AC-11-42) and its coverage in the data-quality summary.

The staging fixtures, the relabel fixture and the popularity fixture are loaded into one throwaway database and
`dbt build` runs once; that build must pass, and every test in pipeline/dbt/tests/popularity/ must run and pass on
it. Then each file in fixtures/broken_popularity/ runs on its own copy of that database (see its README): the raw
table is loosened first, the file breaks one thing, `stg_popularity__dishes` (and `dim_dish` when the file asks) is
rebuilt and the tests the file names are run.

The dbt tests read the staging model `stg_popularity__dishes` (columns `dish_id`, `pop_global`, `pop_source`,
`pop_home_cn`, `pop_home_cn_source`, `china_tier`, `version`, `computed_at`) and `marts.dim_dish` (the same five
popularity fields, plus the existing `concept_id` and `region`). Every popularity test refers to the staging model,
so until it exists dbt skips the tests with a warning and these tests fail on "did not run" rather than breaking the
rest of the dbt project.
"""

import json
import os
import re
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import make_popularity_delivery, make_relabel_delivery
from psycopg import sql

from flavor_pipeline import cli
from flavor_pipeline.dbt import DBT_DIR, run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

HERE = Path(__file__).parent
STAGING_FIXTURES = HERE / "fixtures" / "staging"
BROKEN = HERE / "fixtures" / "broken_popularity"
CASES = sorted(BROKEN.glob("*.sql"))
POP_TESTS_DIR = DBT_DIR / "tests" / "popularity"
POP_TESTS = sorted(p.stem for p in POP_TESTS_DIR.glob("*.sql"))
STAGING_MODEL = "stg_popularity__dishes"
RAW_TABLES = ["dish_popularity"]
ROW_CHANGE = re.compile(r"^\s*(insert|update|delete)\b", re.IGNORECASE)
# dim_dish of the built database: the 10 fixture catalog dishes plus T-7/egg, T-N1/ref and T-N2/ref (relabel)
N_DISHES = 13
EXPECTED_POP_SOURCE = {"wikimedia": 7, "wikimedia_parent_x0.8": 2, "none": 4}  # T-7/egg inherits; T-10/ref none
EXPECTED_HOME_CN = 6  # T-2, T-7/ref, T-7/egg (inherited), T-9, T-N1 (0), T-N2


def _expectations(path: Path) -> dict[str, str]:
    status = {"fails": "fail", "errors": "error", "passes": "pass"}
    text = path.read_text(encoding="utf-8")
    return {t: status[k] for k, t in re.findall(r"^-- (fails|errors|passes): (\S+)$", text, re.M)}


def _rebuilds(path: Path) -> list[str]:
    return re.findall(r"^-- rebuild: (\S+)$", path.read_text(encoding="utf-8"), re.M)


def _statements(path: Path) -> list[str]:
    body = "\n".join(line for line in path.read_text(encoding="utf-8").splitlines() if not line.startswith("--"))
    return [s.strip() for s in re.split(r";\s*$", body, flags=re.M) if s.strip()]


def _results() -> dict[str, str]:
    results = json.loads((DBT_DIR / "target" / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"].split(".")[2]: r["status"] for r in results["results"]}


def _admin_url() -> str | None:
    from flavor_pipeline.database import resolve_database_url

    if os.environ.get("FH_TEST_DATABASE_URL"):
        return os.environ["FH_TEST_DATABASE_URL"]
    try:
        return resolve_database_url()
    except LookupError:
        return None


def _pop():
    try:
        from flavor_pipeline import popularity
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.popularity (the #259 load step) does not exist yet: {e}")
    return popularity


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    """(admin url, database name, dbt exit code, results, manifest nodes) for the fixture catalog + relabel +
    popularity, after one `dbt build`."""
    from flavor_pipeline import relabel as rl
    from flavor_pipeline.database import with_dbname

    pop = _pop()  # first, so a missing load step fails fast instead of after a dbt build
    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_pop"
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
        pop.load_popularity(url, *make_popularity_delivery(tmp_path_factory.mktemp("popularity")))
        code = run_dbt(["build"], url)
        manifest = json.loads((DBT_DIR / "target" / "manifest.json").read_text(encoding="utf-8"))
        yield admin, name, code, _results(), manifest["nodes"]
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _loosen(conn: psycopg.Connection) -> None:
    """Drop what would stop a broken value from being written to raw.dish_popularity: views on it (dbt rebuilds the
    staging model), every constraint, `not null`, and user-defined (enum) column types."""
    views = conn.execute(
        """select distinct format('%%I.%%I', vn.nspname, v.relname)
             from pg_depend d
             join pg_rewrite r on r.oid = d.objid
             join pg_class v on v.oid = r.ev_class
             join pg_namespace vn on vn.oid = v.relnamespace
            where d.refobjid in (select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
                                  where n.nspname = 'raw' and c.relname = any(%s))
              and v.oid <> d.refobjid""", (RAW_TABLES,)).fetchall()
    for (v,) in views:
        conn.execute(f"drop view if exists {v} cascade")
    for t in RAW_TABLES:
        for (con,) in conn.execute(
                "select conname from pg_constraint where conrelid = format('raw.%%I', %s::text)::regclass "
                "and contype in ('c', 'u', 'p', 'f', 'x')", (t,)).fetchall():
            conn.execute(sql.SQL("alter table {} drop constraint if exists {} cascade").format(
                sql.Identifier("raw", t), sql.Identifier(con)))
        for col, nullable, dtype in conn.execute(
                "select column_name, is_nullable, data_type from information_schema.columns "
                "where table_schema = 'raw' and table_name = %s", (t,)).fetchall():
            if nullable == "NO":
                conn.execute(sql.SQL("alter table {} alter column {} drop not null").format(
                    sql.Identifier("raw", t), sql.Identifier(col)))
            if dtype == "USER-DEFINED":
                conn.execute(sql.SQL("alter table {} alter column {} type text using {}::text").format(
                    sql.Identifier("raw", t), sql.Identifier(col), sql.Identifier(col)))


@pytest.fixture
def clone(built):
    from flavor_pipeline.database import with_dbname

    admin, template, code, _, _ = built
    assert code == 0, "the clean popularity fixture build must pass before broken rows can prove anything"
    name = f"fh_test_{uuid.uuid4().hex[:8]}_popbroken"
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name), sql.Identifier(template)))
    try:
        yield with_dbname(admin, name)
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def test_popularity_tests_exist_for_every_check_in_the_issue():
    """The checks #259 names, one dbt test each."""
    assert set(POP_TESTS) >= {
        "assert_popularity_scores_in_range", "assert_popularity_pop_source_in_enum",
        "assert_popularity_china_tier_in_enum", "assert_popularity_home_cn_source_paired",
        "assert_popularity_every_dish_has_pop_global", "assert_popularity_no_data_is_005",
        "assert_popularity_versions_share_concept", "assert_popularity_home_cn_only_for_china",
        "assert_popularity_one_row_per_known_dish"}


def test_clean_popularity_fixture_builds_and_passes_every_popularity_test(built):
    """AC-11-42: the whole project builds on the fixtures and every popularity test ran and passed (the fixture
    sits on the boundaries 0 and 1 and has a 0 pop_home_CN, so no test is stricter than its rule)."""
    _, _, code, results, _ = built
    assert {t: results.get(t, "did not run") for t in POP_TESTS} == {t: "pass" for t in POP_TESTS}
    assert results.get(STAGING_MODEL, "did not run") == "success"
    assert code == 0


def test_every_popularity_test_is_error_severity_and_has_a_broken_fixture(built):
    """AC-11-42: a check that only warns would not stop the run, and a check no fixture breaks is unproven."""
    _, _, _, _, nodes = built
    tests = {n["name"]: n for n in nodes.values()
             if n["resource_type"] == "test" and n["original_file_path"].startswith("tests/popularity/")}
    assert sorted(tests) == POP_TESTS
    assert {t: n["config"]["severity"].lower() for t, n in tests.items()} == {t: "error" for t in tests}
    assert {t: n["config"]["enabled"] for t, n in tests.items()} == {t: True for t in tests}
    broken = {t for p in CASES for t, s in _expectations(p).items() if s != "pass"}
    assert set(POP_TESTS) <= broken


@pytest.mark.parametrize("case", CASES, ids=[p.stem for p in CASES])
def test_broken_popularity_fixture(clone, case):
    expected = _expectations(case)
    assert expected, f"{case.name} names no test"
    assert set(expected) <= set(POP_TESTS), f"{case.name} names a test that is not in tests/popularity/"
    with psycopg.connect(clone, autocommit=True) as c:
        _loosen(c)
        for stmt in _statements(case):
            cur = c.execute(stmt)
            if ROW_CHANGE.match(stmt):
                assert cur.rowcount > 0, f"{case.name}: statement changed no row: {stmt[:80]}"
    code = cli.main(["dbt", "--database-url", clone, "build", "--select", STAGING_MODEL, *_rebuilds(case),
                     *expected, "--indirect-selection", "cautious"])
    results = _results()
    assert {t: results.get(t) for t in expected} == expected
    assert (code != 0) == any(s != "pass" for s in expected.values())


# ------------------------------------------------------------------------- coverage in the data-quality summary


def test_dq_summary_reports_popularity_coverage(built):
    """The issue: coverage is reported in the data-quality summary. Section `popularity_coverage` of
    marts.dq_summary: one row per pop_source value (zero counts included, `n` dishes of `n_total`) and one row for
    the dishes that have pop_home_CN."""
    from flavor_pipeline.database import with_dbname

    admin, name, code, _, _ = built
    assert code == 0
    with psycopg.connect(with_dbname(admin, name)) as c:
        rows = {r[0]: (r[1], r[2]) for r in c.execute(
            "select summary_key, n, n_total from marts.dq_summary where section = 'popularity_coverage'").fetchall()}
    assert rows, "marts.dq_summary has no popularity_coverage section"
    want = {f"popularity_coverage:pop_source:{k}": (v, N_DISHES) for k, v in EXPECTED_POP_SOURCE.items()}
    want["popularity_coverage:pop_home_cn"] = (EXPECTED_HOME_CN, N_DISHES)
    assert rows == want


def test_dq_report_shows_popularity_coverage(built, tmp_path):
    from flavor_pipeline.database import with_dbname
    from flavor_pipeline.report import write_dq_report

    admin, name, code, _, _ = built
    assert code == 0
    md = write_dq_report(with_dbname(admin, name), tmp_path).read_text(encoding="utf-8")
    assert "## Popularity coverage" in md
    section = md.split("## Popularity coverage", 1)[1].split("\n## ", 1)[0]
    for value in EXPECTED_POP_SOURCE:
        assert value in section, value
