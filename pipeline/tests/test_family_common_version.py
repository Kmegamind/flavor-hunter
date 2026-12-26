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
- AC-11-53 (rewritten 2026-12-25), AC-12-24, AC-11-48: the delivered `is_common_version` is kept as data, unchanged;
  the derived `shown_common_version` (boolean, not null, `marts.dim_dish` -> `public.dishes`) is true on the delivered
  common row when it is a `catalog` row, else on the concept's `<concept>/ref` row when that is a `catalog` row, and
  false elsewhere and on every row of a concept with no catalog row. Scenarios, each a copy of the clean database with
  one raw edit and a rebuild + publish:
    * "pending": the delivered common of T-7 is its relabel_pending row `T-7/egg` (raw.relabel_dishes edited): shown
      on the catalog `T-7/ref`, `is_common_version` unchanged (`T-7/egg` true, `T-7/ref` false);
    * "flip": then `T-7/egg` becomes a catalog row (a raw.catalog_dishes row, as #264 will add) and the pipeline runs
      again with no flag edit: shown moves to `T-7/egg`, `T-7/ref` is no longer shown;
    * "no /ref": the delivered common is pending and the concept has a catalog row but no catalog `/ref` row (the
      catalog `T-7/ref` renamed `T-7/classic`): no shown row; the error check fails and names the concept and each of
      its rows (coordinator 2026-12-25: never guess another row).
- AC-11-53: the error-severity dbt test `assert_dim_dish_one_catalog_common_version_per_concept` tests the derived flag:
  every concept that has a `catalog` row has exactly one `shown_common_version` row, and it is a `catalog` row. It
  passes on the clean build and on "pending" (a pending delivered common is not an error), ignores pending-only
  concepts (T-N1, T-N2), and fails on copies where the shown row is the pending row, where there is none, or two.
  The warn-severity dbt test `assert_warn_pending_common_version` lists every concept with a catalog row whose
  delivered `is_common_version` row is `relabel_pending` (4 live today): warn on "pending", pass on the clean build.
- AC-11-43 [safety]: every dietary status, allergen, composition row and hidden-risk value of an existing dish is
  byte-identical before and after (the snapshot of test_relabel_catalog_safety.py), and no dietary or ingredient
  table has a `family` column.

Synthetic fixture data only (fixtures/relabel/README.md, fixtures/staging/).
"""

import csv
import json
import os
import shutil
import tempfile
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import RELABEL_DISHES, RELABEL_FIXTURE, STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_relabel_catalog_safety import _admin_url, _relabel, _safety_snapshot

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt, target_dir
from flavor_pipeline.load import load
from flavor_pipeline.migrate import MIGRATIONS_DIR, migrate

LAYERS = (("marts", "dim_dish"), ("public", "dishes"))
SEP = "\u00b7"  # the middle dot of AC-12-23 (`noodle_soup·beef`)
VARIES_CATALOG = "T-3/ref"  # a catalog dish edited to main_ingredient = varies
MIXED_CATALOG = "T-11/ref"  # a catalog dish edited to main_ingredient = mixed (not special in AC-12-23)
VARIES_PENDING = "T-N2/ref"  # delivered with varies; relabel_pending (AC-11-49)
FAMILY_CHECK = "assert_dim_dish_family_not_null"
COMMON_CHECK = "assert_dim_dish_one_catalog_common_version_per_concept"
CHECKS = (FAMILY_CHECK, COMMON_CHECK)
PENDING_WARN = "assert_warn_pending_common_version"
# Run on their own after each build (the build excludes them), so a failing or erroring check fails only its tests.
RUN_ALONE = (*CHECKS, PENDING_WARN)
SHOWN = "shown_common_version"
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
        code_before = run_dbt(["build", "--exclude", *RUN_ALONE], url)
        assert code_before == 0, "dbt build failed on the fixture catalog without a relabel (the CI state)"
        run_dbt(["test", "--select", *RUN_ALONE], url)
        results_before = _results()
        pub.publish(url, gates_exit_code=0)
        with psycopg.connect(url) as c:
            ids = [r[0] for r in c.execute("select dish_id from public.dishes order by dish_id").fetchall()]
        before = _safety_snapshot(url, ids)

        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel"),
                                                    edit_dishes=_edit_main_ingredient))
        code_after = run_dbt(["build", "--exclude", *RUN_ALONE], url)
        assert code_after == 0, "dbt build failed after the relabel load"
        run_dbt(["test", "--select", *RUN_ALONE], url)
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


# ------------------------------------------------------------------------------- shown common version scenarios

PENDING_COMMON = "T-7/egg"  # relabel_pending version row of concept T-7 (not in the catalog)
REF = "T-7/ref"  # the catalog row of concept T-7
RENAMED_REF = "T-7/classic"  # the "no /ref" scenario: the catalog row of T-7 under another id


def _make_pending_common(url: str) -> None:
    """The delivered common version of T-7 becomes its relabel_pending row (a raw relabel edit, like the 4 live
    concepts AM-US-024, SA-IN-014, SEU-IB-001, SEU-IT-016)."""
    with psycopg.connect(url, autocommit=True) as c:
        n = c.execute("update raw.relabel_dishes set is_common_version = (dish_id = %s) where concept_id = 'T-7'",
                      (PENDING_COMMON,)).rowcount
        assert n >= 2, "raw.relabel_dishes has no T-7 rows to edit"


def _flip_to_catalog(url: str) -> None:
    """What #264 will do: `T-7/egg` gets a reviewed catalog row (here a copy of the `T-7/ref` catalog row, with its
    dietary statuses), so it is published with source catalog. No is_common_version or shown flag is edited."""
    with psycopg.connect(url, autocommit=True) as c:
        c.execute("create temp table flip as select * from raw.catalog_dishes where dish_id = %s", (REF,))
        assert c.execute("update flip set dish_id = %s, variant_label = 'with braised egg'",
                         (PENDING_COMMON,)).rowcount == 1
        c.execute("insert into raw.catalog_dishes select * from flip")


def _rename_catalog_ref(url: str) -> None:
    """The catalog row of T-7 is not a `/ref` row: `T-7/ref` in the catalog becomes `T-7/classic` (the delivered
    `T-7/ref` relabel row then is a relabel_pending row)."""
    with psycopg.connect(url, autocommit=True) as c:
        assert c.execute("update raw.catalog_dishes set dish_id = %s where dish_id = %s",
                         (RENAMED_REF, REF)).rowcount == 1


def _versions(url: str, schema: str, table: str) -> dict[str, tuple[str, bool, bool | None]]:
    """dish_id -> (source, is_common_version, shown_common_version); shown is None when the column is missing."""
    with psycopg.connect(url) as c:
        rows = c.execute(sql.SQL(
            "select dish_id, source, is_common_version, (to_jsonb(d) -> {})::boolean from {} as d").format(
            sql.Literal(SHOWN), sql.Identifier(schema, table))).fetchall()
    return {r[0]: (r[1], r[2], r[3]) for r in rows}


def _has_shown_column(url: str, schema: str, table: str) -> bool:
    return SHOWN in _columns(url, schema, table)


def _rebuild_and_publish(url: str) -> dict:
    """`dbt build` (without the checks), then the checks alone, then publish; the build itself must pass."""
    code = run_dbt(["build", "--exclude", *RUN_ALONE], url)
    assert code == 0, "dbt build failed"
    test_code = run_dbt(["test", "--select", *RUN_ALONE], url)
    results = _results()
    pub.publish(url, gates_exit_code=0)
    return {"results": results, "test_code": test_code,
            "versions": {f"{s}.{t}": _versions(url, s, t) for s, t in LAYERS},
            "columns": {f"{s}.{t}": _has_shown_column(url, s, t) for s, t in LAYERS}}


def _clone_of(loaded, suffix: str):
    from flavor_pipeline.database import with_dbname

    name = f"fh_test_{uuid.uuid4().hex[:8]}_{suffix}"
    with psycopg.connect(loaded["admin"], autocommit=True) as c:
        c.execute(sql.SQL("create database {} template {}").format(
            sql.Identifier(name), sql.Identifier(loaded["name"])))
    return name, with_dbname(loaded["admin"], name)


def _drop(loaded, name: str) -> None:
    with psycopg.connect(loaded["admin"], autocommit=True) as c:
        c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


@pytest.fixture(scope="module")
def pending_then_flip(loaded):
    """A copy of the clean database: "pending" state (delivered common of T-7 is the pending T-7/egg), rebuilt and
    published; then the "flip" (T-7/egg becomes a catalog row), rebuilt and published again."""
    name, url = _clone_of(loaded, "pending")
    try:
        _make_pending_common(url)
        pending = _rebuild_and_publish(url)
        _flip_to_catalog(url)
        flipped = _rebuild_and_publish(url)
        yield {"pending": pending, "flipped": flipped}
    finally:
        _drop(loaded, name)


@pytest.fixture(scope="module")
def no_ref(loaded):
    """A copy of the clean database where the delivered common of T-7 is pending and T-7 has a catalog row but no
    catalog `/ref` row; rebuilt. Yields the check results and the rows the error check returns (its compiled SQL)."""
    name, url = _clone_of(loaded, "noref")
    try:
        _make_pending_common(url)
        _rename_catalog_ref(url)
        code = run_dbt(["build", "--exclude", *RUN_ALONE], url)
        assert code == 0, "dbt build failed"
        test_code = run_dbt(["test", "--select", COMMON_CHECK], url)
        results = _results()
        compiled = next(target_dir().glob(f"compiled/**/{COMMON_CHECK}.sql"), None)
        failing: tuple[list[str], list[tuple]] | None = None
        if compiled is not None:
            with psycopg.connect(url) as c:
                try:
                    cur = c.execute(compiled.read_text(encoding="utf-8"))
                    failing = ([d.name for d in cur.description], cur.fetchall())
                except psycopg.Error as e:
                    failing = ([f"error: {e}"], [])
        yield {"url": url, "results": results, "test_code": test_code, "failing": failing,
               "versions": _versions(url, "marts", "dim_dish")}
    finally:
        _drop(loaded, name)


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
    # AC-11-53 / AC-12-24: the shown common version of T-7 is its relabel_pending version row, not the catalog row
    "pending_row_is_the_shown_version": (COMMON_CHECK, [
        "update marts.dim_dish set shown_common_version = (dish_id = 'T-7/egg') where concept_id = 'T-7'"]),
    # a concept with a catalog row and a pending row both shown (two shown rows)
    "pending_and_catalog_both_shown": (COMMON_CHECK, [
        "update marts.dim_dish set shown_common_version = true where dish_id = 'T-7/egg'"]),
    # a concept with a catalog row and no shown version at all
    "no_shown_version": (COMMON_CHECK, [
        "update marts.dim_dish set shown_common_version = false where concept_id = 'T-7'"]),
    # two catalog rows of one concept, both shown
    "two_catalog_shown_versions": (COMMON_CHECK, [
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
    """AC-11-49, AC-11-53: a concept with no catalog row (a dish new after the load) is not checked, even when it has
    no shown or common row: only concepts that have a catalog row must have one catalog shown common version."""
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute("update marts.dim_dish set is_common_version = false, shown_common_version = false "
                         "where concept_id = 'T-N1'").rowcount > 0
        assert c.execute("select count(*) from marts.dim_dish where concept_id = 'T-N1' and source = 'catalog'"
                         ).fetchone()[0] == 0
    code = run_dbt(["test", "--select", COMMON_CHECK], clone)
    assert _results().get(COMMON_CHECK, "did not run") == "pass"
    assert code == 0


# ------------------------------------------------------------------------------- AC-11-53: shown_common_version


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_shown_common_version_is_a_non_null_boolean_column(loaded, schema, table):
    """AC-11-53, 11 field table (shown_common_version: bool, derived, not null; CLAUDE.md data-source rule): the mart
    and the app table carry it as boolean, with no null on any row (catalog and relabel_pending) after the load."""
    cols = _columns(loaded["url"], schema, table)
    assert SHOWN in cols, f"{schema}.{table} has no {SHOWN} column (AC-11-53)"
    assert cols[SHOWN] == "boolean"
    got = _versions(loaded["url"], schema, table)
    assert set(loaded["ids"]) <= set(got)
    assert [d for d, v in got.items() if v[2] is None] == []


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_clean_build_shows_the_delivered_common_catalog_row(loaded, schema, table):
    """AC-11-53: when every delivered common row is a catalog row, the shown row is that row (T-7/ref, not the
    pending T-7/egg); every relabel_pending row (T-7/egg, and the pending-only concepts T-N1, T-N2) is not shown."""
    got = _versions(loaded["url"], schema, table)
    expected = {d: (src == "catalog" and common) for d, (src, common, _) in got.items()}
    assert {d: v[2] for d, v in got.items()} == expected
    assert got[REF][2] is True and got[PENDING_COMMON][2] is False
    assert got["T-N1/ref"][2] is False and got["T-N2/ref"][2] is False


@pytest.mark.parametrize("layer", ["marts.dim_dish", "public.dishes"])
def test_pending_delivered_common_shows_the_catalog_ref_row(pending_then_flip, layer):
    """AC-11-53, AC-12-24: the delivered common of T-7 is the relabel_pending T-7/egg: T-7/ref (catalog) is shown,
    T-7/egg is not; the delivered is_common_version is kept unchanged (T-7/egg true, T-7/ref false); pending-only
    concepts have no shown row; every other concept shows its delivered common catalog row."""
    state = pending_then_flip["pending"]
    assert state["columns"][layer], f"{layer} has no {SHOWN} column (AC-11-53)"
    got = state["versions"][layer]
    assert got[PENDING_COMMON] == ("relabel_pending", True, False)
    assert got[REF] == ("catalog", False, True)
    assert [d for d, v in got.items() if d.startswith("T-N") and v[2]] == []
    others = {d: v for d, v in got.items() if not d.startswith("T-7/")}
    assert {d: v[2] for d, v in others.items()} == {d: (v[0] == "catalog" and v[1]) for d, v in others.items()}
    assert [d for d, v in got.items() if v[2] is None] == []


@pytest.mark.parametrize("layer", ["marts.dim_dish", "public.dishes"])
def test_flip_to_catalog_moves_the_shown_version_with_no_flag_edit(pending_then_flip, layer):
    """AC-11-53: once #264 makes the pending delivered common T-7/egg a catalog row, the next build and publish move
    shown_common_version to it, with no edit of either flag; T-7/ref is no longer shown; is_common_version is still
    as delivered."""
    state = pending_then_flip["flipped"]
    assert state["columns"][layer], f"{layer} has no {SHOWN} column (AC-11-53)"
    got = state["versions"][layer]
    assert got[PENDING_COMMON] == ("catalog", True, True)
    assert got[REF] == ("catalog", False, False)
    assert [d for d, v in got.items() if d.startswith("T-7/") and v[2]] == [PENDING_COMMON]


def test_error_check_passes_on_a_pending_delivered_common_and_after_the_flip(pending_then_flip):
    """AC-11-53: a pending delivered common is not an error (the shown row is the catalog /ref row), and the check
    still passes after the flip."""
    for state in ("pending", "flipped"):
        assert pending_then_flip[state]["results"].get(COMMON_CHECK, "did not run") == "pass", state


def test_pending_common_warn_is_a_warn_severity_dbt_test(loaded):
    """AC-11-53: the pending-common list is a singular dbt test of severity warn: it never stops the build."""
    nodes = loaded["nodes"]
    assert PENDING_WARN in nodes, f"dbt test not found: {PENDING_WARN}"
    assert nodes[PENDING_WARN]["config"]["severity"].lower() == "warn"
    assert nodes[PENDING_WARN]["config"]["enabled"] is True


def test_pending_common_warn_lists_the_concept_and_passes_without_one(loaded, pending_then_flip):
    """AC-11-53: the warn check warns on "pending" (T-7's delivered common is relabel_pending) and passes on the clean
    build (no relabel_pending delivered common in a concept with a catalog row; the pending-only T-N1 and T-N2 are not
    listed, since they have nothing to show yet) and after the flip; a warn never fails `dbt test`."""
    assert pending_then_flip["pending"]["results"].get(PENDING_WARN, "did not run") == "warn"
    assert loaded["results_after"].get(PENDING_WARN, "did not run") == "pass"
    assert pending_then_flip["flipped"]["results"].get(PENDING_WARN, "did not run") == "pass"


def test_no_catalog_ref_row_means_no_shown_row_and_the_error_check_fails(no_ref):
    """AC-11-53 (spec assumption, confirmed by the coordinator 2026-12-25): the delivered common of T-7 is pending and
    T-7 has a catalog row (T-7/classic) but no catalog /ref row: no row is shown (another row is never guessed), and
    the error check fails, so publish stops."""
    got = no_ref["versions"]
    assert got[RENAMED_REF][0] == "catalog"
    assert got[REF][0] == "relabel_pending" and got[PENDING_COMMON][:2] == ("relabel_pending", True)
    assert {d: v[2] for d, v in got.items() if d.startswith("T-7/")} == {
        RENAMED_REF: False, REF: False, PENDING_COMMON: False}
    assert no_ref["results"].get(COMMON_CHECK, "did not run") == "fail"
    assert no_ref["test_code"] != 0


def test_error_check_rows_name_the_concept_and_each_of_its_rows(no_ref):
    """Coordinator 2026-12-25: the failing rows of the error check name the concept id and each of its rows (dish_id,
    source, is_common_version), so the fix (a research reissue or the #264 review) is one step."""
    assert no_ref["failing"] is not None, "compiled SQL of the error check not found"
    columns, rows = no_ref["failing"]
    assert {"concept_id", "dish_id", "source", "is_common_version"} <= set(columns), columns
    listed = {(r[columns.index("concept_id")], r[columns.index("dish_id")], r[columns.index("source")],
               r[columns.index("is_common_version")]) for r in rows}
    assert listed == {("T-7", RENAMED_REF, "catalog", False), ("T-7", REF, "relabel_pending", False),
                      ("T-7", PENDING_COMMON, "relabel_pending", True)}


# ------------------------------------------------------------------------------- AC-11-53: migration backfill
#
# Coordinator decision 2026-12-25 (housekeeping default): the live database has public.dishes rows before migration
# 20261225400000 runs. Without a backfill every row would be shown_common_version = false between the migration and
# the next publish, so Today and Swipe would show no dish. The migration must derive the flag for the existing rows
# with exactly the dbt rule of AC-11-53, from `source = 'catalog'` rows only, and be safe to run twice.

SHOWN_MIGRATION = "20261225400000"
ALL_PENDING_CONCEPT = "T-N1"  # every row relabel_pending (a dish new after the load, AC-11-49)


def _shown_migration_file() -> Path:
    from flavor_pipeline.migrate import find_migrations

    found = [m.path for m in find_migrations() if m.version == SHOWN_MIGRATION]
    assert found, f"no migration {SHOWN_MIGRATION} in supabase/migrations/"
    return found[0]


def _expected_shown(rows: list[tuple[str, str, str, bool]]) -> dict[str, bool]:
    """AC-11-53, written out from the AC text, over (dish_id, concept_id, source, is_common_version) rows: per concept,
    the delivered common row when it is a catalog row, else the concept's catalog `<concept>/ref` row, else none
    (a concept with no catalog row has no shown row)."""
    by_concept: dict[str, list[tuple[str, str, str, bool]]] = {}
    for r in rows:
        by_concept.setdefault(r[1], []).append(r)
    shown: dict[str, bool] = {r[0]: False for r in rows}
    for concept, members in by_concept.items():
        catalog = [r for r in members if r[2] == "catalog"]
        common = [r[0] for r in catalog if r[3]]
        ref = [r[0] for r in catalog if r[0] == f"{concept}/ref"]
        pick = common[0] if len(common) == 1 else (ref[0] if ref else None)
        if pick is not None:
            shown[pick] = True
    return shown


def _app_rows(url: str) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(
            "select dish_id, concept_id, source, is_common_version, (to_jsonb(d) -> %s)::boolean "
            "from public.dishes d order by dish_id", (SHOWN,)).fetchall()


def _app_snapshot(url: str) -> list:
    with psycopg.connect(url) as c:
        return [r[0] for r in c.execute("select to_jsonb(d) from public.dishes d order by dish_id").fetchall()]


@pytest.fixture(scope="module")
def backfilled(loaded):
    """A copy of the clean database in the "pending" state (T-7's delivered common is the pending `T-7/egg`, published),
    taken back to the state before migration 20261225400000 (its two columns dropped, its ledger row removed), with
    the published rows still in public.dishes; then `migrate` runs it, as on live. Then the migration file runs a
    second time on the same database."""
    name, url = _clone_of(loaded, "backfill")
    try:
        _make_pending_common(url)
        _rebuild_and_publish(url)
        with psycopg.connect(url, autocommit=True) as c:
            c.execute("alter table public.dishes drop column if exists family, "
                      "drop column if exists shown_common_version")
            # Later migrations stay in place but leave the ledger, so `migrate` (run on a folder that ends at this
            # migration) is not refused as out of order once newer migrations exist.
            c.execute("delete from supabase_migrations.schema_migrations where version >= %s", (SHOWN_MIGRATION,))
        before = [r[:4] for r in _app_rows(url)]
        with tempfile.TemporaryDirectory() as folder:
            for f in sorted(MIGRATIONS_DIR.glob("*.sql")):
                if f.name[:14] <= SHOWN_MIGRATION:
                    shutil.copy(f, folder)
            applied = [m.version for m in migrate(url, Path(folder))]
        after_first = _app_rows(url)
        snap_first = _app_snapshot(url)
        rerun_error = None
        try:
            with psycopg.connect(url) as c:
                c.execute(_shown_migration_file().read_text(encoding="utf-8"))  # type: ignore[arg-type]
        except psycopg.Error as e:
            rerun_error = str(e)
        yield {"before": before, "applied": applied, "after": after_first, "snap_first": snap_first,
               "rerun_error": rerun_error, "snap_second": _app_snapshot(url)}
    finally:
        _drop(loaded, name)


def test_backfill_fixture_has_the_three_concept_kinds(backfilled):
    """Guard: the existing rows cover a normal concept (catalog common), a pending delivered common with a catalog
    /ref (the 4 live cases) and an all-pending concept, and only the #284 migration was re-applied."""
    assert backfilled["applied"] == [SHOWN_MIGRATION]
    rows = {r[0]: r for r in backfilled["before"]}
    assert rows["T-1/ref"][2:] == ("catalog", True)
    assert rows[REF][2:] == ("catalog", False) and rows[PENDING_COMMON][2:] == ("relabel_pending", True)
    pending_only = [r for r in rows.values() if r[1] == ALL_PENDING_CONCEPT]
    assert pending_only and all(r[2] == "relabel_pending" for r in pending_only)


def test_migration_backfills_shown_common_version_on_existing_rows(backfilled):
    """AC-11-53 (backfill): right after the migration, before any publish, every existing row's shown_common_version
    equals the derived rule, so Today and Swipe are not empty until the next publish."""
    after = backfilled["after"]
    got = {r[0]: r[4] for r in after}
    expected = _expected_shown([r[:4] for r in after])
    assert got["T-1/ref"] is True, "a normal concept's catalog common row is not shown after the migration"
    assert (got[REF], got[PENDING_COMMON]) == (True, False), \
        "a pending delivered common with a catalog /ref: the /ref row must be shown, never the pending row"
    assert all(got[d] is False for d, c in ((r[0], r[1]) for r in after) if c == ALL_PENDING_CONCEPT)
    assert got == expected


def test_backfill_shows_exactly_one_catalog_row_per_catalog_concept_and_no_pending_row(backfilled):
    """AC-11-53, AC-11-49 [safety] (coordinator 2026-12-25): after the migration every concept with a catalog row has
    exactly one shown row and it is a catalog row; no relabel_pending row is shown."""
    after = backfilled["after"]
    assert [r[0] for r in after if r[4] and r[2] != "catalog"] == [], "a non-catalog row is shown"
    concepts = {r[1] for r in after if r[2] == "catalog"}
    shown_per = {c: [r[0] for r in after if r[1] == c and r[4]] for c in concepts}
    assert {c: v for c, v in shown_per.items() if len(v) != 1} == {}


def test_backfill_migration_is_idempotent(backfilled):
    """Coordinator 2026-12-25: running the migration file a second time does not fail and changes no row of
    public.dishes."""
    assert backfilled["rerun_error"] is None, f"second run failed: {backfilled['rerun_error']}"
    assert backfilled["snap_second"] == backfilled["snap_first"]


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
