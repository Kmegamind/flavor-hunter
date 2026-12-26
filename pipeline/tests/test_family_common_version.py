"""#284: the derived `family` and the one-catalog-common-version check (AC-12-23, AC-12-24, AC-11-44, AC-11-48).

One throwaway database: the fixture catalog is loaded, built and published without any relabel row (the "before"
state; the dbt build must stay green there, as it is in CI, where no relabel is loaded); then the relabel fixture is
loaded with two edits so both family cases sit on `source = catalog` rows: `T-3/ref` gets `main_ingredient = varies`
and `T-11/ref` gets `main_ingredient = mixed` (every dish of the fixture catalog stays delivered, like the v2.4
delivery, AC-11-52); `dbt build` runs and the catalog is published again (the "after" state). Then:

- AC-12-23: `marts.dim_dish` and `public.dishes` have a text column `family` equal to `eat_format` + "·" +
  `main_ingredient`, or `eat_format` alone when `main_ingredient` is `varies` (the AC names only `varies`, so a
  `mixed` dish keeps `<eat_format>·mixed`). The expected values come from the delivered CSV, not from the database.
- CLAUDE.md data-source rule (each field the engine reads has a non-null test), pattern of AC-11-52: after the load
  every row of `public.dishes` has a family (null rate 0), and the error-severity dbt test
  `assert_dim_dish_family_not_null` holds it: it fails when a delivered dish has no family and passes on the clean
  build. A dish without a relabel row has no eat_format or main_ingredient (AC-11-16: never guessed), so the check
  covers the dishes the relabel delivered (`rubric_version` set); the "before" build, with no relabel at all, passes.
- AC-11-44, AC-12-24, AC-11-48: the error-severity dbt test `assert_dim_dish_one_catalog_common_version_per_concept`:
  every concept that has a `catalog` row has exactly one `is_common_version` row, and that row is a `catalog` row,
  not `relabel_pending`. It passes on the clean build (concept T-7 has a pending version row that is not common;
  concepts T-N1 and T-N2 have only pending rows and are not checked) and fails on a copy of it where the common row of
  a concept is the pending row, where a concept has no common row, or where a concept has two catalog common rows.
- AC-11-43 [safety]: every dietary status, allergen, composition row and hidden-risk value of an existing dish is
  byte-identical before and after (the snapshot of test_relabel_catalog_safety.py), and no dietary or ingredient
  table has a `family` column.

Synthetic fixture data only (fixtures/relabel/README.md, fixtures/staging/).
"""

import csv
import json
import os
import uuid

import psycopg
import pytest
from conftest import RELABEL_DISHES, RELABEL_FIXTURE, STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_relabel_catalog_safety import _admin_url, _relabel, _safety_snapshot

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt, target_dir
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

LAYERS = (("marts", "dim_dish"), ("public", "dishes"))
SEP = "\u00b7"  # the middle dot of AC-12-23 (`noodle_soup·beef`)
VARIES_CATALOG = "T-3/ref"  # a catalog dish edited to main_ingredient = varies
MIXED_CATALOG = "T-11/ref"  # a catalog dish edited to main_ingredient = mixed (not special in AC-12-23)
VARIES_PENDING = "T-N2/ref"  # delivered with varies; relabel_pending (AC-11-49)
FAMILY_CHECK = "assert_dim_dish_family_not_null"
COMMON_CHECK = "assert_dim_dish_one_catalog_common_version_per_concept"
CHECKS = (FAMILY_CHECK, COMMON_CHECK)
EDITS = {VARIES_CATALOG: "varies", MIXED_CATALOG: "mixed"}


def _edit_main_ingredient(header, rows):
    for r in rows:
        if r["dish_id"] in EDITS:
            r["main_ingredient"] = EDITS[r["dish_id"]]
    return header, rows


def _delivered() -> dict[str, dict[str, str]]:
    """The delivered rows as this module loads them (with the two main_ingredient edits)."""
    with (RELABEL_FIXTURE / RELABEL_DISHES).open(newline="", encoding="utf-8") as f:
        rows = {r["dish_id"]: r for r in csv.DictReader(f)}
    for d, v in EDITS.items():
        rows[d]["main_ingredient"] = v
    return rows


def _expected_family(row: dict[str, str]) -> str:
    """AC-12-23, written out from the AC text."""
    if row["main_ingredient"] == "varies":
        return row["eat_format"]
    return f"{row['eat_format']}{SEP}{row['main_ingredient']}"


def _results() -> dict[str, str]:
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"].split(".")[2]: r["status"] for r in results["results"]}


def _test_nodes() -> dict[str, dict]:
    manifest = json.loads((target_dir() / "manifest.json").read_text(encoding="utf-8"))
    return {n["name"]: n for n in manifest["nodes"].values() if n["resource_type"] == "test"}


def _columns(url: str, schema: str, table: str) -> dict[str, str]:
    with psycopg.connect(url) as c:
        return dict(c.execute(
            "select column_name, data_type from information_schema.columns where table_schema = %s "
            "and table_name = %s", (schema, table)).fetchall())


@pytest.fixture(scope="module")
def loaded(tmp_path_factory):
    """A dict: admin url, database name and url, dish ids before, safety snapshots before / after, the dbt exit code
    and results of the build without and with the relabel, and the test nodes of the manifest."""
    from flavor_pipeline.database import with_dbname

    rl = _relabel()
    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_family"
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
        # The two checks run on their own after each build, so a failing check is reported by the test about it
        # instead of stopping the whole module (the build itself must pass without them).
        code_before = run_dbt(["build", "--exclude", *CHECKS], url)
        assert code_before == 0, "dbt build failed on the fixture catalog without a relabel (the CI state)"
        run_dbt(["test", "--select", *CHECKS], url)
        results_before = _results()
        pub.publish(url, gates_exit_code=0)
        with psycopg.connect(url) as c:
            ids = [r[0] for r in c.execute("select dish_id from public.dishes order by dish_id").fetchall()]
        before = _safety_snapshot(url, ids)

        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel"),
                                                    edit_dishes=_edit_main_ingredient))
        code_after = run_dbt(["build", "--exclude", *CHECKS], url)
        assert code_after == 0, "dbt build failed after the relabel load"
        run_dbt(["test", "--select", *CHECKS], url)
        results_after = _results()
        nodes = _test_nodes()
        pub.publish(url, gates_exit_code=0)
        yield {"admin": admin, "name": name, "url": url, "ids": ids, "before": before,
               "after": _safety_snapshot(url, ids), "results_before": results_before,
               "results_after": results_after, "nodes": nodes}
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


@pytest.fixture
def clone(loaded):
    """A copy of the database after the clean build and publish, for one broken case."""
    from flavor_pipeline.database import with_dbname

    name = f"fh_test_{uuid.uuid4().hex[:8]}_fambroken"
    with psycopg.connect(loaded["admin"], autocommit=True) as c:
        c.execute(sql.SQL("create database {} template {}").format(
            sql.Identifier(name), sql.Identifier(loaded["name"])))
    try:
        yield with_dbname(loaded["admin"], name)
    finally:
        with psycopg.connect(loaded["admin"], autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _family(url: str, schema: str, table: str) -> dict[str, str | None]:
    assert "family" in _columns(url, schema, table), f"{schema}.{table} has no family column (AC-12-23)"
    with psycopg.connect(url) as c:
        return dict(c.execute(sql.SQL("select dish_id, family from {}").format(
            sql.Identifier(schema, table))).fetchall())


# ------------------------------------------------------------------------------- fixture guard


def test_fixture_covers_both_family_cases_on_catalog_and_pending_rows():
    """Guard: the edited delivery has `varies` on a catalog row and on a relabel_pending row, `mixed` on a catalog row,
    and plain rows, so the rule cannot pass by accident."""
    delivered = _delivered()
    assert delivered[VARIES_CATALOG]["main_ingredient"] == "varies"
    assert delivered[VARIES_PENDING]["main_ingredient"] == "varies"
    assert delivered[MIXED_CATALOG]["main_ingredient"] == "mixed"
    plain = [d for d, r in delivered.items() if r["main_ingredient"] not in ("varies", "mixed")]
    assert len(plain) >= 5
    assert all(r["eat_format"] and r["main_ingredient"] for r in delivered.values())


# ------------------------------------------------------------------------------- AC-12-23: the family rule


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_family_is_a_text_column(loaded, schema, table):
    """AC-12-23, 11 field table (family: text, derived): the mart and the app table carry `family` as text."""
    cols = _columns(loaded["url"], schema, table)
    assert "family" in cols, f"{schema}.{table} has no family column"
    assert cols["family"] == "text"


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_family_is_eat_format_dot_main_ingredient_or_eat_format_alone_for_varies(loaded, schema, table):
    """AC-12-23: every delivered dish's family is `eat_format·main_ingredient` (for example `noodle_soup·beef`), or
    `eat_format` alone when main_ingredient is `varies` (catalog T-3/ref and pending T-N2/ref); `mixed` is not
    special (T-11/ref is `plate·mixed`)."""
    delivered = _delivered()
    got = _family(loaded["url"], schema, table)
    assert {d: got.get(d) for d in delivered} == {d: _expected_family(r) for d, r in delivered.items()}
    assert got["T-12/ref"] == f"noodle_soup{SEP}beef"
    assert got[VARIES_CATALOG] == "plate"
    assert got[MIXED_CATALOG] == f"plate{SEP}mixed"


def test_family_is_not_null_for_any_dish_after_the_load(loaded):
    """CLAUDE.md data-source rule, AC-11-52 pattern: every dish in public.dishes has a relabel row in this delivery,
    so after the load the null rate of family over public.dishes is 0 (catalog and relabel_pending rows)."""
    got = _family(loaded["url"], "public", "dishes")
    assert set(loaded["ids"]) <= set(got), "a fixture catalog dish is missing from public.dishes"
    assert [d for d, f in got.items() if f is None] == []
    with psycopg.connect(loaded["url"]) as c:
        assert c.execute("select count(*) from public.dishes where source = 'catalog'").fetchone()[0] > 0


# ------------------------------------------------------------------------------- the two dbt checks


def test_both_checks_are_error_severity_dbt_tests(loaded):
    """#284: the family check and the common-version check are singular dbt tests of severity error, so a failure
    stops `dbt build` and publish."""
    nodes = loaded["nodes"]
    missing = [t for t in CHECKS if t not in nodes]
    assert missing == [], f"dbt tests not found: {missing}"
    assert {t: nodes[t]["config"]["severity"].lower() for t in CHECKS} == {t: "error" for t in CHECKS}
    assert {t: nodes[t]["config"]["enabled"] for t in CHECKS} == {t: True for t in CHECKS}


def test_both_checks_pass_with_and_without_a_relabel(loaded):
    """Both checks run and pass on the clean build after the relabel load (T-7 has a non-common pending version row;
    T-N1 and T-N2 are pending-only concepts) and on the build without any relabel row (the CI state, where no dish
    has an eat_format yet)."""
    assert {t: loaded["results_after"].get(t, "did not run") for t in CHECKS} == {t: "pass" for t in CHECKS}
    assert {t: loaded["results_before"].get(t, "did not run") for t in CHECKS} == {t: "pass" for t in CHECKS}


# Each broken case: statements run on a copy of the clean build (marts.dim_dish is a table), then only the named
# check runs. The statements must change at least one row.
BROKEN = {
    # a delivered catalog dish without a family (CLAUDE.md data-source rule)
    "family_null_on_a_delivered_dish": (FAMILY_CHECK, [
        "update marts.dim_dish set family = null where dish_id = 'T-2/ref'"]),
    # a delivered relabel_pending dish without a family
    "family_null_on_a_pending_dish": (FAMILY_CHECK, [
        "update marts.dim_dish set family = null where dish_id = 'T-N2/ref'"]),
    # AC-11-44 / AC-12-24: the common version of T-7 is its relabel_pending version row, not the catalog row
    "pending_row_is_the_common_version": (COMMON_CHECK, [
        "update marts.dim_dish set is_common_version = (dish_id = 'T-7/egg') where concept_id = 'T-7'"]),
    # a concept with a catalog row and a pending row both marked common (two common rows)
    "pending_and_catalog_both_common": (COMMON_CHECK, [
        "update marts.dim_dish set is_common_version = true where dish_id = 'T-7/egg'"]),
    # a concept with a catalog row and no common version at all
    "no_common_version": (COMMON_CHECK, [
        "update marts.dim_dish set is_common_version = false where concept_id = 'T-7'"]),
    # two catalog rows of one concept, both common
    "two_catalog_common_versions": (COMMON_CHECK, [
        "update marts.dim_dish set concept_id = 'T-2' where dish_id = 'T-3/ref'"]),
}


@pytest.mark.parametrize("case", sorted(BROKEN))
def test_check_fails_on_a_broken_copy(clone, case):
    """Each check fails (and `dbt test` exits non-zero) on a copy of the clean build that breaks its rule."""
    check, statements = BROKEN[case]
    with psycopg.connect(clone, autocommit=True) as c:
        for stmt in statements:
            assert c.execute(stmt).rowcount > 0, f"{case}: statement changed no row: {stmt}"
    code = run_dbt(["test", "--select", check], clone)
    assert _results().get(check, "did not run") == "fail"
    assert code != 0


def test_common_check_ignores_a_concept_with_only_pending_rows(clone):
    """AC-11-49: a concept with no catalog row (a dish new after the load) is not checked, even when it has no common
    row: only concepts that have a catalog row must have one catalog common version."""
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute("update marts.dim_dish set is_common_version = false where concept_id = 'T-N1'").rowcount > 0
        assert c.execute("select count(*) from marts.dim_dish where concept_id = 'T-N1' and source = 'catalog'"
                         ).fetchone()[0] == 0
    code = run_dbt(["test", "--select", COMMON_CHECK], clone)
    assert _results().get(COMMON_CHECK, "did not run") == "pass"
    assert code == 0


# ------------------------------------------------------------------------------- AC-11-43 [safety]


def test_dietary_data_is_byte_identical_before_and_after_the_load(loaded):
    """AC-11-43 [safety]: deriving and publishing family changes no dietary status, allergen status, composition row
    or hidden-risk value of any existing dish, in the raw, mart and app tables."""
    before, after, ids = loaded["before"], loaded["after"], loaded["ids"]
    assert all(before[t] for t in ("public.dish_dietary", "public.dish_ingredients", "marts.dish_dietary")), \
        "nothing to compare: the fixture catalog has no dietary rows"
    assert len(before["public.dish_dietary"]) == 13 * len(ids)
    for table in before:
        assert after[table] == before[table], f"{table}: dietary data changed by the load"


def test_family_reaches_no_dietary_table(loaded):
    """AC-11-43 [safety]: family is a ranking and ordering input only: no dietary or ingredient table or view has a
    family column."""
    with psycopg.connect(loaded["url"]) as c:
        hits = c.execute(
            "select table_schema || '.' || table_name from information_schema.columns "
            "where table_schema not in ('pg_catalog', 'information_schema') "
            "and (table_name like '%%dietary%%' or table_name like '%%ingredient%%') "
            "and column_name = 'family'").fetchall()
    assert hits == []
