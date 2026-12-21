"""#27: the app catalog tables (supabase/migrations/*_app_catalog_tables.sql) follow the mart contract.

The marts are built with `dbt build` on the fixture catalog in a throwaway database that also has every migration
applied, so each app table can be compared with the mart it is loaded from (pipeline/dbt/models/marts/README.md):
same column names, order and types, and every mart row fits the table's keys and checks. The read-only rules for
signed-in users are also checked here on plain Postgres (the CI pipeline job); apps/web/tests/db/
catalog-readonly.test.ts checks them through the Data API on the local Supabase stack.
"""

import json
import os
import uuid
from pathlib import Path

import psycopg
import pytest
from psycopg import sql

from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

STAGING_FIXTURES = Path(__file__).parent / "fixtures" / "staging"

# app table -> mart it is loaded from, in load order (places before dishes, dishes before their child tables)
MART_OF = {
    "places": "dim_place",
    "region_priors": "region_priors",
    "dishes": "dim_dish",
    "dish_dietary": "dish_dietary",
    "dish_ingredients": "dish_ingredients",
    "dish_aliases": "dish_aliases",
    "dish_search_names": "dish_search_names",
    "dish_external_refs": "dish_external_refs",
}
CATALOG_TABLES = [*MART_OF, "engine_config"]
SELECT = ["--select", *(f"+{m}" for m in MART_OF.values()), "--indirect-selection", "cautious"]


@pytest.fixture(scope="module")
def catalog_db():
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
    name = f"fh_test_{uuid.uuid4().hex[:8]}"
    try:
        with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if required:
            raise
        pytest.skip(f"database server not reachable: {e}")
    url = with_dbname(admin, name)
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        assert run_dbt(["build", *SELECT], url) == 0, "dbt build failed on the fixture catalog"
        yield url
    finally:
        with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _columns(conn: psycopg.Connection, schema: str, table: str) -> list[tuple[str, str]]:
    return conn.execute(
        """select a.attname, format_type(a.atttypid, a.atttypmod)
             from pg_attribute a
            where a.attrelid = format('%%I.%%I', %s::text, %s::text)::regclass and a.attnum > 0 and not a.attisdropped
            order by a.attnum""",
        (schema, table),
    ).fetchall()


@pytest.mark.parametrize("table", list(MART_OF))
def test_app_table_has_the_mart_columns_in_order(catalog_db, table):
    with psycopg.connect(catalog_db) as c:
        app = _columns(c, "public", table)
        mart = _columns(c, "marts", MART_OF[table])
    assert mart, f"marts.{MART_OF[table]} was not built"
    assert app == mart


def test_every_mart_row_loads_into_the_app_tables(catalog_db):
    """The keys, foreign keys, not-null columns and checks accept the whole mart; rolled back afterwards."""
    with psycopg.connect(catalog_db) as c:
        for table, mart in MART_OF.items():
            c.execute(
                sql.SQL("insert into public.{} select * from marts.{}").format(
                    sql.Identifier(table), sql.Identifier(mart)
                )
            )
        for table, mart in MART_OF.items():
            n_app, n_mart = c.execute(
                sql.SQL("select (select count(*) from public.{}), (select count(*) from marts.{})").format(
                    sql.Identifier(table), sql.Identifier(mart)
                )
            ).fetchone()
            # the fixture catalog has no grammar items or counted matches, so some marts are empty there;
            # the seed-catalog run (`flavor-pipeline all`) exercises those tables
            if table in ("places", "region_priors", "dishes", "dish_dietary"):
                assert n_mart > 0, f"marts.{mart} is empty on the fixture catalog"
            assert n_app == n_mart, table
        c.rollback()


def _dish_row(conn: psycopg.Connection) -> dict:
    """One fixture dish from the mart, as a dict, to make bad variants of."""
    cur = conn.execute("select * from marts.dim_dish order by dish_id limit 1")
    names = [d.name for d in cur.description]
    return dict(zip(names, cur.fetchone(), strict=True))


# text[] columns of the app tables (every other list or dict is jsonb)
TEXT_ARRAYS = {"numbing_ingredients", "inspired_by"}


def _insert(conn: psycopg.Connection, table: str, row: dict) -> None:
    cols = list(row)
    values = [psycopg.types.json.Jsonb(v) if isinstance(v, dict | list) and c not in TEXT_ARRAYS else v
              for c, v in row.items()]
    conn.execute(
        sql.SQL("insert into public.{} ({}) values ({})").format(
            sql.Identifier(table),
            sql.SQL(", ").join(map(sql.Identifier, cols)),
            sql.SQL(", ").join(sql.Placeholder() * len(cols)),
        ),
        values,
    )


@pytest.mark.parametrize(
    "change",
    [
        {"meal_role": "drink"},
        {"course_group": "dessert"},
        {"sweet": 1.5},
        {"chili_heat": None},
        {"numbing_level": 3},
        {"country_code": "ZZ"},  # not in places
        {"flavour_grammar": ["not", "an", "object"]},
        {"origin_kind": "invented"},                                   # #210: the five kinds or null
        {"origin_kind": "traditional", "inspired_by": ["CN"]},          # traditional has no inspired-by places
        {"origin_kind": "shared", "inspired_by": ["CN"]},               # shared names at least 2 places
        {"origin_kind": None, "origin_story": "A story."},              # unlabelled has no text
        {"origin_kind": "fusion", "inspired_by": ["cn"]},               # place codes are ISO alpha-2
    ],
    ids=lambda ch: "-".join(f"{k}={v}" for k, v in ch.items()) if len(ch) > 1 else next(iter(ch)),
)
def test_dishes_reject_rows_the_contract_forbids(catalog_db, change):
    with psycopg.connect(catalog_db) as c:
        c.execute("insert into public.places select * from marts.dim_place")
        row = _dish_row(c) | change
        with pytest.raises(psycopg.errors.IntegrityError):
            _insert(c, "dishes", row)
            c.execute("set constraints all immediate")
        c.rollback()


def test_dish_dietary_rejects_an_unknown_rule(catalog_db):
    with psycopg.connect(catalog_db) as c:
        c.execute("insert into public.places select * from marts.dim_place")
        c.execute("insert into public.dishes select * from marts.dim_dish")
        dish_id = c.execute("select min(dish_id) from public.dishes").fetchone()[0]
        with pytest.raises(psycopg.errors.CheckViolation):
            c.execute(
                "insert into public.dish_dietary (dish_id, rule, status, status_source, derived_from,"
                " labelled_status) values (%s, 'nut_free', 'compatible', 'label', 'x', 'compatible')",
                (dish_id,),
            )
        c.rollback()


def test_engine_config_keeps_one_active_version_matching_its_json(catalog_db):
    def add(c, version, config, active):
        c.execute(
            "insert into public.engine_config (version, config, is_active) values (%s, %s, %s)",
            (version, json.dumps(config), active),
        )

    with psycopg.connect(catalog_db) as c:
        add(c, "v1", {"version": "v1", "dimensionWeights": {"sweet": 1}}, True)
        add(c, "v0", {"version": "v0", "dimensionWeights": {}}, False)
        with pytest.raises(psycopg.errors.UniqueViolation), c.transaction():
            add(c, "v2", {"version": "v2", "dimensionWeights": {}}, True)
        with pytest.raises(psycopg.errors.CheckViolation), c.transaction():
            add(c, "v3", {"version": "other", "dimensionWeights": {}}, False)
        with pytest.raises(psycopg.errors.CheckViolation), c.transaction():
            add(c, "v4", ["not", "an", "object"], False)
        c.rollback()


@pytest.mark.parametrize("table", CATALOG_TABLES)
def test_catalog_table_is_read_only_for_signed_in_users_and_closed_to_anon(catalog_db, table):
    with psycopg.connect(catalog_db) as c:
        rls, comment = c.execute(
            "select relrowsecurity, obj_description(oid, 'pg_class') from pg_class"
            " where oid = format('public.%%I', %s::text)::regclass",
            (table,),
        ).fetchone()
        assert rls, "row level security is not enabled"
        assert "fh:catalog" in (comment or "")
        policies = c.execute(
            "select cmd, roles::text[], qual from pg_policies where schemaname = 'public' and tablename = %s",
            (table,),
        ).fetchall()
        assert policies == [("SELECT", ["authenticated"], "true")]
        privileges = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]
        granted = {
            role: [p for p in privileges if c.execute(
                "select has_table_privilege(%s, format('public.%%I', %s::text), %s)", (role, table, p)
            ).fetchone()[0]]
            for role in ["anon", "authenticated", "service_role"]
        }
        assert granted == {"anon": [], "authenticated": ["SELECT"], "service_role": ["SELECT"]}


def test_a_signed_in_user_cannot_write_a_catalog_table(catalog_db):
    with psycopg.connect(catalog_db) as c:
        c.execute("insert into public.places select * from marts.dim_place")
        c.execute("set local role authenticated")
        assert c.execute("select count(*) from public.places").fetchone()[0] > 0
        for stmt in [
            "insert into public.places (iso2, display_name, display_name_source, flag_emoji, alt_names,"
            " n_catalog_dishes, n_catalog_mains) values ('QQ', 'Q', 'iso_3166', 'q', '{}', 0, 0)",
            "update public.places set display_name = display_name || '!'",
            "delete from public.places",
        ]:
            with pytest.raises(psycopg.errors.InsufficientPrivilege), c.transaction():
                c.execute(stmt)
        c.rollback()
