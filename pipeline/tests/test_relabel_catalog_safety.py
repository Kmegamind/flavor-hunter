"""#258 [safety]: loading the relabelled catalog changes no dietary data, and keeps the old 17-dim values.

One throwaway database runs the whole path twice: the fixture catalog is loaded, built and published (the "before"
state the app serves today); then the relabel fixture is loaded, `dbt build` runs again and the catalog is published
again (the "after" state). Then:

- AC-11-43 [safety]: for every dish that existed before, every dietary status, allergen status, composition
  (ingredient) row and hidden-ingredient-risk value is byte-identical before and after, in the raw, mart and app
  tables. The relabel is out of scope for dietary data.
- CLAUDE.md hard rule (unknown composition is hidden): a dish that is new after the load (a version row or a new
  dish) has all 13 dietary rules and none of them is `compatible`, `omit_on_request` or `variant_only`: with no
  reviewed dietary label it is hidden from every user who has that rule.
- AC-11-45: the pre-load 17-dim values stay importable next to the new ones as `<dim>_v1` columns: every table that
  has them holds, for each dish that existed before, exactly the value the app served before.
- The audit columns (v23_*, changed_fields_v24, selection_v24) reach no table.

Where the version rows and the `<dim>_v1` columns live is the implementer's choice (open question in
.agent-handoff/258/tests.md); these tests look for them in every schema.
"""

import os
import uuid

import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

DIMS = ["sweet", "salty", "sour_citrus", "sour_ferment", "umami", "richness", "chili_heat", "warm_earthy_spice",
        "herbaceous_green", "allium_pungent", "hardness", "elasticity", "fracturability", "adhesiveness_viscosity",
        "serving_temp", "funky_ferment", "bitter"]
HIDING = ("unknown", "not_compatible")  # the only statuses a dish without a reviewed label may carry
USER_SCHEMAS = "table_schema not in ('pg_catalog', 'information_schema', 'pg_toast')"


def _admin_url() -> str | None:
    from flavor_pipeline.database import resolve_database_url

    if os.environ.get("FH_TEST_DATABASE_URL"):
        return os.environ["FH_TEST_DATABASE_URL"]
    try:
        return resolve_database_url()
    except LookupError:
        return None


def _safety_columns(conn: psycopg.Connection, schema: str, table: str) -> list[str]:
    """The dietary columns of one table: every column of the dietary and ingredient tables; elsewhere the
    `*_status`, allergen and hidden-risk columns (and the raw catalog grammar the dietary rules are derived from)."""
    cols = [r[0] for r in conn.execute(
        "select column_name from information_schema.columns where table_schema = %s and table_name = %s "
        "order by ordinal_position", (schema, table)).fetchall()]
    if table in ("dish_dietary", "dish_ingredients", "dietary_llm_labels"):
        return [c for c in cols if not c.startswith("_")]
    keep = [c for c in cols if c.endswith("_status") or "allergen" in c or c == "hidden_ingredient_risks"]
    if (schema, table) == ("raw", "catalog_dishes"):
        keep.append("flavour_grammar")
    return keep


SAFETY_TABLES = [
    ("raw", "catalog_dishes"), ("raw", "dietary_llm_labels"),
    ("marts", "dim_dish"), ("marts", "dish_dietary"), ("marts", "dish_ingredients"),
    ("public", "dishes"), ("public", "dish_dietary"), ("public", "dish_ingredients"),
]


def _safety_snapshot(url: str, dish_ids: list[str]) -> dict[str, list[str]]:
    """Per table: the text of every dietary row of the given dishes, sorted (byte-level comparison)."""
    out: dict[str, list[str]] = {}
    with psycopg.connect(url) as c:
        for schema, table in SAFETY_TABLES:
            cols = _safety_columns(c, schema, table)
            assert cols, f"{schema}.{table} has no dietary column to compare"
            q = sql.SQL("select row_to_json(t)::text from (select {} from {} where dish_id = any(%s)) t").format(
                sql.SQL(", ").join(sql.Identifier(x) for x in dict.fromkeys(["dish_id", *cols])),
                sql.Identifier(schema, table))
            out[f"{schema}.{table}"] = sorted(r[0] for r in c.execute(q, (dish_ids,)).fetchall())
    return out


def _dims(url: str) -> dict[str, dict[str, str]]:
    with psycopg.connect(url) as c:
        rows = c.execute("select dish_id, " + ", ".join(f"round({d}::numeric, 4)::text" for d in DIMS)
                         + " from public.dishes").fetchall()
    return {r[0]: dict(zip(DIMS, r[1:], strict=True)) for r in rows}


def _relabel():
    try:
        from flavor_pipeline import relabel
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.relabel (the #258 load step) does not exist yet: {e}")
    return relabel


@pytest.fixture(scope="module")
def before_after(tmp_path_factory):
    """(url, ids before, safety snapshot before, dims before, safety snapshot after) on one throwaway database."""
    from flavor_pipeline.database import with_dbname

    rl = _relabel()  # first, so a missing load step fails fast instead of after a dbt build
    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_rlsafety"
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
        assert run_dbt(["build"], url) == 0, "dbt build failed on the fixture catalog (before the relabel)"
        pub.publish(url, gates_exit_code=0)
        with psycopg.connect(url) as c:
            ids = [r[0] for r in c.execute("select dish_id from public.dishes order by dish_id").fetchall()]
        assert ids, "the fixture catalog published no dish"
        snap_before, dims_before = _safety_snapshot(url, ids), _dims(url)

        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel")))
        assert run_dbt(["build"], url) == 0, "dbt build failed after the relabel load"
        pub.publish(url, gates_exit_code=0)
        yield url, ids, snap_before, dims_before, _safety_snapshot(url, ids)
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def test_dietary_data_is_byte_identical_before_and_after_the_load(before_after):
    """AC-11-43 [safety]: no dietary status, allergen, composition row or hidden risk of an existing dish changes."""
    _, ids, before, _, after = before_after
    assert all(before[t] for t in ("public.dish_dietary", "public.dish_ingredients", "marts.dish_dietary")), \
        "nothing to compare: the fixture catalog has no dietary rows"
    assert len(before["public.dish_dietary"]) == 13 * len(ids)
    for table in before:
        assert after[table] == before[table], f"{table}: dietary data changed by the relabel load"


def test_a_dish_new_after_the_load_is_hidden_from_every_dietary_rule(before_after):
    """CLAUDE.md hard rule: a version row or new dish has no reviewed dietary label, so every one of its 13 rules is
    unknown (or not_compatible from an ingredient): never shown to a user who has that rule."""
    url, ids, _, _, _ = before_after
    with psycopg.connect(url) as c:
        for schema, dishes, dietary in (("public", "dishes", "dish_dietary"), ("marts", "dim_dish", "dish_dietary")):
            new = [r[0] for r in c.execute(
                sql.SQL("select dish_id from {} where dish_id <> all(%s)").format(sql.Identifier(schema, dishes)),
                (ids,)).fetchall()]
            for dish_id in new:
                rows = c.execute(sql.SQL("select rule, status from {} where dish_id = %s").format(
                    sql.Identifier(schema, dietary)), (dish_id,)).fetchall()
                assert len(rows) == 13, f"{schema}.{dietary}: {dish_id} has {len(rows)} rules, not 13"
                shown = [(rule, status) for rule, status in rows if status not in HIDING]
                assert shown == [], f"{schema}: new dish {dish_id} would be shown under {shown}"


def test_dim_v1_columns_hold_the_pre_load_values(before_after):
    """AC-11-45: next to the new values, each of the 17 dims keeps its pre-load value as `<dim>_v1`, so a later
    decision can choose old or new per dimension. Every dish that existed before appears in at least one table with
    all 17 `<dim>_v1` columns, and every such table holds exactly the value the app served before."""
    url, ids, _, dims_before, _ = before_after
    with psycopg.connect(url) as c:
        tables = [tuple(r) for r in c.execute(
            "select table_schema, table_name from information_schema.columns "
            f"where {USER_SCHEMAS} and column_name = any(%s) "
            "group by table_schema, table_name having count(distinct column_name) = %s",
            ([f"{d}_v1" for d in DIMS], len(DIMS))).fetchall()]
        assert tables, "no table has the 17 <dim>_v1 columns (AC-11-45)"
        covered: set[str] = set()
        for schema, table in tables:
            has_id = c.execute("select 1 from information_schema.columns where table_schema = %s "
                               "and table_name = %s and column_name = 'dish_id'", (schema, table)).fetchone()
            assert has_id, f"{schema}.{table} has <dim>_v1 columns but no dish_id"
            rows = c.execute(
                sql.SQL("select dish_id, {} from {} where dish_id = any(%s)").format(
                    sql.SQL(", ").join(sql.SQL("round({}::numeric, 4)::text").format(sql.Identifier(f"{d}_v1"))
                                       for d in DIMS),
                    sql.Identifier(schema, table)), (ids,)).fetchall()
            for r in rows:
                got = dict(zip(DIMS, r[1:], strict=True))
                assert got == dims_before[r[0]], f"{schema}.{table}: {r[0]} <dim>_v1 differs from the pre-load values"
                covered.add(r[0])
        assert covered == set(ids), f"dishes without a <dim>_v1 snapshot: {sorted(set(ids) - covered)}"


def test_new_values_differ_from_v1_on_the_fixture(before_after):
    """Guard: the relabel fixture's dims differ from the fixture catalog's (all 0.5), so the <dim>_v1 test cannot pass
    by copying the new values."""
    _, ids, _, dims_before, _ = before_after
    assert {v for d in dims_before.values() for v in d.values()} == {"0.5000"}
    assert "T-7/ref" in ids


def test_audit_columns_reach_no_table(before_after):
    url, _, _, _, _ = before_after
    with psycopg.connect(url) as c:
        cols = c.execute(
            "select table_schema || '.' || table_name || '.' || column_name from information_schema.columns "
            f"where {USER_SCHEMAS} and (column_name like 'v23\\_%%' "
            "or column_name in ('changed_fields_v24', 'selection_v24'))").fetchall()
        assert cols == []
        for schema, table in (("public", "dishes"), ("marts", "dim_dish")):
            n = c.execute(sql.SQL("select count(*) from {} t where t::text like '%%audit-marker%%'").format(
                sql.Identifier(schema, table))).fetchone()[0]
            assert n == 0, f"{schema}.{table} carries audit text"
