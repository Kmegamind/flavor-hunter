"""#259: popularity and home tiers in the catalog (marts.dim_dish and public.dishes), without touching dietary data.

One throwaway database runs the whole path twice. "Before": the fixture catalog and the relabel fixture are loaded,
`dbt build` runs and the catalog is published (the state #258 leaves). "After": the popularity fixture is loaded,
`dbt build` runs again and the catalog is published again. Then:

- [safety] every dietary status, allergen, composition row and hidden-risk value of every published dish (catalog
  and relabel_pending) is byte-identical before and after (same snapshot as #258's AC-11-43 test);
- AC-11-42: `public.dishes` and `marts.dim_dish` carry `pop_global`, `pop_source`, `pop_home_cn`,
  `pop_home_cn_source`, `china_tier` and the provenance `pop_version`, `pop_computed_at`, with the table checks
  (range [0, 1], enums, paired nulls) refusing anything else;
- no data -> `pop_global = 0.05`, `pop_source = none` (also every dish before any popularity load), with the home
  fields null;
- the owner rule: a version row (`T-7/egg`, absent from the file) inherits its concept's `pop_global`, `pop_source`,
  `pop_home_cn` and `pop_home_cn_source`; whether it is a dish of China is decided by its own region field
  (a copy of the database moves `T-7/egg` to Japan: it keeps the concept's pop_global but gets no home fields);
- a null `pop_home_CN` stays null in the app table, never 0; a delivered 0 stays 0.
"""

import csv
import os
import uuid
from decimal import Decimal

import psycopg
import pytest
from conftest import (
    POPULARITY_FILE,
    POPULARITY_FIXTURE,
    STAGING_FIXTURES,
    make_popularity_delivery,
    make_relabel_delivery,
)
from psycopg import sql
from test_relabel_catalog_safety import _safety_snapshot

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

POP_COLUMNS = ["pop_global", "pop_source", "pop_home_cn", "pop_home_cn_source", "china_tier", "pop_version",
               "pop_computed_at"]
SCORE_FIELDS = ("pop_global", "pop_source", "pop_home_cn", "pop_home_cn_source")
NO_DATA = (Decimal("0.05"), "none", None, None, None)  # pop_global, pop_source, pop_home_cn, its source, china_tier


def _delivered() -> dict[str, dict[str, str]]:
    with (POPULARITY_FIXTURE / POPULARITY_FILE).open(newline="", encoding="utf-8") as f:
        return {r["dish_id"]: r for r in csv.DictReader(f)}


def _want(r: dict[str, str]) -> tuple:
    return (Decimal(r["pop_global"]), r["pop_source"],
            None if r["pop_home_CN"] == "" else Decimal(r["pop_home_CN"]), r["pop_home_CN_source"] or None,
            r["china_tier"] or None)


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


def _popularity(url: str, schema: str = "public", table: str = "dishes") -> dict[str, tuple]:
    """{dish_id: (pop_global, pop_source, pop_home_cn, pop_home_cn_source, china_tier)}, numbers as 4-place
    Decimals so float8 and numeric columns compare alike."""
    with psycopg.connect(url) as c:
        rows = c.execute(sql.SQL(
            "select dish_id, round(pop_global::numeric, 4), pop_source::text, round(pop_home_cn::numeric, 4), "
            "pop_home_cn_source::text, china_tier::text from {}").format(sql.Identifier(schema, table))).fetchall()
    return {r[0]: (None if r[1] is None else r[1].normalize(), r[2], None if r[3] is None else r[3].normalize(),
                   r[4], r[5]) for r in rows}


def _norm(t: tuple) -> tuple:
    return tuple(v.normalize() if isinstance(v, Decimal) else v for v in t)


def _new_db(admin: str, suffix: str, template: str | None = None) -> str:
    name = f"fh_test_{uuid.uuid4().hex[:8]}_{suffix}"
    with psycopg.connect(admin, autocommit=True) as c:
        if template:
            c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name),
                                                                      sql.Identifier(template)))
        else:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    return name


def _drop(admin: str, name: str) -> None:
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


@pytest.fixture(scope="module")
def before_after(tmp_path_factory):
    """(admin, db name, url, ids, safety before, popularity before, safety after) on one throwaway database."""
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
    try:
        name = _new_db(admin, "popsafety")
    except psycopg.OperationalError as e:
        if required:
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        url = with_dbname(admin, name)
        migrate(url)
        load(url, STAGING_FIXTURES)
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel")))
        assert run_dbt(["build"], url) == 0, "dbt build failed before the popularity load"
        pub.publish(url, gates_exit_code=0)
        with psycopg.connect(url) as c:
            ids = [r[0] for r in c.execute("select dish_id from public.dishes order by dish_id").fetchall()]
        assert len(ids) == 13, ids
        snap_before, pop_before = _safety_snapshot(url, ids), _popularity(url)

        pop.load_popularity(url, *make_popularity_delivery(tmp_path_factory.mktemp("popularity")))
        assert run_dbt(["build"], url) == 0, "dbt build failed after the popularity load"
        pub.publish(url, gates_exit_code=0)
        yield admin, name, url, ids, snap_before, pop_before, _safety_snapshot(url, ids)
    finally:
        _drop(admin, name)


# ------------------------------------------------------------------------------------------ [safety]


def test_dietary_data_is_byte_identical_before_and_after_the_popularity_load(before_after):
    """[safety] No dietary status, allergen, composition row or hidden risk of any published dish changes when
    popularity is loaded, in the raw, mart and app tables (relabel_pending dishes included)."""
    _, _, _, ids, before, _, after = before_after
    assert all(before[t] for t in ("public.dish_dietary", "public.dish_ingredients", "marts.dish_dietary"))
    assert len(before["public.dish_dietary"]) == 13 * len(ids)
    for table in before:
        assert after[table] == before[table], f"{table}: dietary data changed by the popularity load"


def test_popularity_reaches_no_dietary_table(before_after):
    """Popularity is a ranking input only: no popularity column in any dietary or ingredient table or view."""
    _, _, url, _, _, _, _ = before_after
    with psycopg.connect(url) as c:
        hits = c.execute(
            "select table_schema || '.' || table_name || '.' || column_name from information_schema.columns "
            "where (table_name like '%%dietary%%' or table_name like '%%ingredient%%') "
            # china_tier / home_tier only: dish_ingredients has its own grammar `tier` column (test change request 2)
            "and (column_name like 'pop\\_%%' or column_name in ('china_tier', 'home_tier'))").fetchall()
    assert hits == []


# ------------------------------------------------------------------------------------------ AC-11-42


def test_public_dishes_and_dim_dish_have_the_popularity_columns(before_after):
    _, _, url, _, _, _, _ = before_after
    with psycopg.connect(url) as c:
        for schema, table in (("public", "dishes"), ("marts", "dim_dish")):
            cols = {r[0] for r in c.execute(
                "select column_name from information_schema.columns where table_schema = %s and table_name = %s",
                (schema, table)).fetchall()}
            assert set(POP_COLUMNS) <= cols, f"{schema}.{table} lacks {sorted(set(POP_COLUMNS) - cols)}"


def test_without_a_popularity_load_every_dish_has_no_data_defaults(before_after):
    """No data -> pop_global 0.05, pop_source none (AC-11-42, owner decision 2026-12-24); home fields null, never 0.
    This is the state of every dish before the first popularity load (and of CI's fixture build)."""
    _, _, _, ids, _, pop_before, _ = before_after
    assert {d: pop_before.get(d) for d in ids} == {d: _norm(NO_DATA) for d in ids}


def test_delivered_values_reach_the_app_table(before_after):
    """AC-11-42: each delivered dish's five fields on public.dishes equal the delivered row."""
    _, _, url, _, _, _, _ = before_after
    got = _popularity(url)
    assert {d: got.get(d) for d in _delivered()} == {d: _norm(_want(r)) for d, r in _delivered().items()}


def test_mart_and_app_table_agree(before_after):
    _, _, url, _, _, _, _ = before_after
    assert _popularity(url, "marts", "dim_dish") == _popularity(url)


def test_a_catalog_dish_without_a_row_gets_no_data_defaults(before_after):
    """T-10/ref has no row in the file and no other row of its concept: pop_global 0.05, pop_source none."""
    _, _, url, _, _, _, _ = before_after
    assert _popularity(url)["T-10/ref"] == _norm(NO_DATA)


def test_a_version_row_inherits_its_concepts_popularity(before_after):
    """Owner rule (AC-11-42 pop_global and pop_home_CN rows): T-7/egg is absent from the file and inherits T-7/ref's
    pop_global, pop_source, pop_home_cn and pop_home_cn_source (both rows are dishes of China)."""
    _, _, url, _, _, _, _ = before_after
    got = _popularity(url)
    t7 = _norm(_want(_delivered()["T-7/ref"]))
    assert got["T-7/ref"] == t7
    assert got["T-7/egg"][:4] == t7[:4], "T-7/egg must carry its concept's popularity"
    assert got["T-7/egg"][0] != Decimal("0.05"), "the version row fell back to no data instead of inheriting"


def test_a_null_pop_home_cn_stays_null_and_zero_stays_zero(before_after):
    """Rows without pop_home_CN are non-Chinese dishes: null in the app table, never 0. T-N1/ref's 0 stays 0."""
    _, _, url, _, _, _, _ = before_after
    got = _popularity(url)
    for dish_id in ("T-1/ref", "T-3/ref", "T-6/ref", "T-8/ref", "T-10/ref", "T-11/ref", "T-12/ref"):
        assert got[dish_id][2:] == (None, None, None), dish_id
    assert got["T-N1/ref"][2:4] == (Decimal("0"), "fixture_tier_only")


def test_provenance_reaches_the_app_table(before_after):
    """version and computed_at of the delivered rows, as pop_version and pop_computed_at."""
    _, _, url, _, _, _, _ = before_after
    with psycopg.connect(url) as c:
        rows = dict(((r[0]), (r[1], r[2])) for r in c.execute(
            "select dish_id, pop_version, to_char(pop_computed_at, 'YYYY-MM-DD') from public.dishes").fetchall())
    assert {d: rows.get(d) for d in _delivered()} == {d: ("pop-v1", "2026-12-20") for d in _delivered()}


APP_TABLE_REFUSES = [
    pytest.param("pop_global = 1.0004", id="pop_global-above-1"),
    pytest.param("pop_global = -0.01", id="pop_global-below-0"),
    pytest.param("pop_global = null", id="pop_global-null"),
    pytest.param("pop_home_cn = 1.0004", id="pop_home_cn-above-1"),
    pytest.param("pop_home_cn = -0.01", id="pop_home_cn-below-0"),
    pytest.param("pop_source = 'wikipedia'", id="pop_source-not-in-enum"),
    pytest.param("china_tier = 'common'", id="china_tier-not-in-enum"),
    pytest.param("pop_home_cn_source = null", id="pop_home_cn-without-source"),
    pytest.param("pop_home_cn = null", id="source-without-pop_home_cn"),
]


@pytest.mark.parametrize("assignment", APP_TABLE_REFUSES)
def test_app_table_checks_refuse_values_outside_the_field_table(before_after, assignment):
    """AC-11-42: the app table enforces the ranges, enums and paired nulls itself (T-9/ref has every field set)."""
    _, _, url, _, _, _, _ = before_after
    with psycopg.connect(url) as c, pytest.raises(psycopg.errors.IntegrityError):
        c.execute(f"update public.dishes set {assignment} where dish_id = 'T-9/ref'")


# --------------------------------------------------------------- a version's own region decides "dish of China"


@pytest.fixture(scope="module")
def version_outside_china(before_after):
    """A copy of the after database where the version row T-7/egg is delivered as a dish of Japan; `dbt build`
    again. Returns (dbt exit code, popularity of marts.dim_dish)."""
    from flavor_pipeline.database import with_dbname

    admin, template, _, _, _, _, _ = before_after
    name = _new_db(admin, "popregion", template)
    try:
        url = with_dbname(admin, name)
        with psycopg.connect(url) as c:
            assert c.execute("update raw.relabel_dishes set region = 'Japan', subregion = 'National' "
                             "where dish_id = 'T-7/egg'").rowcount >= 1
        code = run_dbt(["build"], url)
        yield code, _popularity(url, "marts", "dim_dish")
    finally:
        _drop(admin, name)


def test_a_version_outside_china_inherits_pop_global_but_no_home_fields(version_outside_china):
    """AC-11-42 pop_home_CN row: whether a version is a dish of China is decided by the version's own region field,
    not its concept's. T-7/egg (now Japan) keeps T-7/ref's pop_global and pop_source, and has no pop_home_cn,
    pop_home_cn_source or china_tier; the build (with every popularity gate) still passes."""
    code, got = version_outside_china
    t7 = _norm(_want(_delivered()["T-7/ref"]))
    assert got["T-7/egg"] == (t7[0], t7[1], None, None, None)
    assert got["T-7/ref"] == t7
    assert code == 0
