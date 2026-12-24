"""#258: the relabelled catalog in the app tables, without touching dietary data.

One throwaway database runs the whole path twice: the fixture catalog is loaded, built and published (the "before"
state the app serves today); then the relabel fixture is loaded, plus a later, older delivery that holds a v2.3 row
for `T-6/ref` (which the full delivery has as v2.4), `dbt build` runs again and the catalog is published again (the
"after" state). Then:

- AC-11-43 [safety]: for every dish that existed before, every dietary status, allergen status, composition
  (ingredient) row and hidden-ingredient-risk value is byte-identical before and after, in the raw, mart and app
  tables; the relabel's flavour_grammar never reaches dish_ingredients, composition or any dietary model.
- AC-11-44: version rows and new dishes are their own `public.dishes` rows with `<concept>/<variant>` ids and
  `is_common_version` as delivered; no separate versions table.
- AC-11-45: `public.dishes` has exactly 17 `<dim>_v1` columns holding the pre-load values and one `rubric_version`
  column (v2.3 or v2.4); the app-facing dim columns hold the relabelled values.
- AC-11-49 [safety]: a dish new after the load has a row for each of the 13 rules and none is `compatible`,
  `omit_on_request` or `variant_only` (hidden by default).
- AC-11-50: when raw holds two rubric versions for one dish id, the catalog uses v2.4, whatever the load order.
- The audit columns (v23_*, changed_fields_v24, selection_v24) reach no table.
"""

import csv
import os
import uuid

import psycopg
import pytest
from conftest import RELABEL_DISHES, RELABEL_FIXTURE, STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

DIMS = ["sweet", "salty", "sour_citrus", "sour_ferment", "umami", "richness", "chili_heat", "warm_earthy_spice",
        "herbaceous_green", "allium_pungent", "hardness", "elasticity", "fracturability", "adhesiveness_viscosity",
        "serving_temp", "funky_ferment", "bitter"]
SHOWN = ("compatible", "omit_on_request", "variant_only")  # AC-11-49: none of these on a dish new after the load
USER_SCHEMAS = "table_schema not in ('pg_catalog', 'information_schema', 'pg_toast')"
NEW_IDS = {"T-7/egg", "T-N1/ref", "T-N2/ref"}  # in the relabel fixture, not in the staging fixture catalog
# Every relabel fixture grammar has this base ingredient and no catalog grammar has it (fixtures/relabel/README.md)
RELABEL_ONLY_INGREDIENT = "seasoning base"
OLD_T6_SWEET = "0.6"  # T-6/ref in the later v2.3 delivery; the v2.4 row says 0.15


def _delivered() -> dict[str, dict[str, str]]:
    with (RELABEL_FIXTURE / RELABEL_DISHES).open(newline="", encoding="utf-8") as f:
        return {r["dish_id"]: r for r in csv.DictReader(f)}


def _r4(v: str) -> str:
    return f"{float(v):.4f}"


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


def _dims(url: str, suffix: str = "") -> dict[str, dict[str, str | None]]:
    with psycopg.connect(url) as c:
        rows = c.execute(sql.SQL("select dish_id, {} from public.dishes").format(sql.SQL(", ").join(
            sql.SQL("round({}::numeric, 4)::text").format(sql.Identifier(d + suffix)) for d in DIMS))).fetchall()
    return {r[0]: dict(zip(DIMS, r[1:], strict=True)) for r in rows}


def _relabel():
    try:
        from flavor_pipeline import relabel
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.relabel (the #258 load step) does not exist yet: {e}")
    return relabel


def _only_t6_as_v23(header, rows):
    rows = [r for r in rows if r["dish_id"] == "T-6/ref"]
    rows[0].update(rubric_version="v2.3", run_id="fixture-run-v2.3", sweet=OLD_T6_SWEET,
                   version_note="older v2.3 row: must lose to the v2.4 row")
    return header, rows


def _only_t6_sources_as_v23(header, rows):
    rows = [r for r in rows if r["dish_id"] == "T-6/ref"]
    rows[0].update(rubric_version="v2.3", run_id="fixture-run-v2.3")
    return header, rows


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
        assert not NEW_IDS & set(ids)
        snap_before, dims_before = _safety_snapshot(url, ids), _dims(url)

        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel")))
        # AC-11-50: an older (v2.3) row for T-6/ref loaded after its v2.4 row must not win
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel_old"),
                                                    edit_dishes=_only_t6_as_v23,
                                                    edit_sources=_only_t6_sources_as_v23))
        assert run_dbt(["build"], url) == 0, "dbt build failed after the relabel load"
        pub.publish(url, gates_exit_code=0)
        yield url, ids, snap_before, dims_before, _safety_snapshot(url, ids)
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


# ------------------------------------------------------------------------------- AC-11-43 [safety]


def test_dietary_data_is_byte_identical_before_and_after_the_load(before_after):
    """AC-11-43 [safety]: no dietary status, allergen, composition row or hidden risk of an existing dish changes."""
    _, ids, before, _, after = before_after
    assert all(before[t] for t in ("public.dish_dietary", "public.dish_ingredients", "marts.dish_dietary")), \
        "nothing to compare: the fixture catalog has no dietary rows"
    assert len(before["public.dish_dietary"]) == 13 * len(ids)
    for table in before:
        assert after[table] == before[table], f"{table}: dietary data changed by the relabel load"


def test_relabel_grammar_never_reaches_composition_or_dietary_models(before_after):
    """AC-11-43 [safety]: the relabel's flavour_grammar is reference and display only. No ingredient of it appears in
    any ingredient or dietary table or view (app, marts, intermediate), and a dish new after the load has no
    composition rows (its only grammar is the relabel's)."""
    url, _, _, _, _ = before_after
    with psycopg.connect(url) as c:
        rels = c.execute(
            "select n.nspname, k.relname from pg_class k join pg_namespace n on n.oid = k.relnamespace "
            "where k.relkind in ('r', 'v', 'm') and n.nspname not in ('pg_catalog', 'information_schema', 'raw') "
            "and (k.relname like '%%dietary%%' or k.relname like '%%ingredient%%')").fetchall()
        assert ("public", "dish_ingredients") in rels and ("marts", "dish_dietary") in rels
        for schema, rel in rels:
            n = c.execute(sql.SQL("select count(*) from {} t where t::text ilike %s").format(
                sql.Identifier(schema, rel)), (f"%{RELABEL_ONLY_INGREDIENT}%",)).fetchone()[0]
            assert n == 0, f"{schema}.{rel} carries ingredients from the relabel grammar"
        for schema in ("public", "marts"):
            n = c.execute(sql.SQL("select count(*) from {} where dish_id = any(%s)").format(
                sql.Identifier(schema, "dish_ingredients")), (sorted(NEW_IDS),)).fetchone()[0]
            assert n == 0, f"{schema}.dish_ingredients has composition rows for a dish new after the load"


# ------------------------------------------------------------------------------- AC-11-44


def test_version_rows_and_new_dishes_are_public_dishes_rows(before_after):
    """AC-11-44: every delivered dish id (incl. the version row T-7/egg and the new dishes) is its own
    `public.dishes` row, `<concept>/<variant>`, with is_common_version as delivered."""
    url, _, _, _, _ = before_after
    delivered = _delivered()
    with psycopg.connect(url) as c:
        got = dict(c.execute("select dish_id, is_common_version from public.dishes where dish_id = any(%s)",
                             (sorted(delivered),)).fetchall())
    assert got == {d: r["is_common_version"] == "True" for d, r in delivered.items()}
    assert got["T-7/ref"] is True and got["T-7/egg"] is False


def test_there_is_no_separate_versions_table(before_after):
    """AC-11-44: versions live in public.dishes only: no other app table carries is_common_version."""
    url, _, _, _, _ = before_after
    with psycopg.connect(url) as c:
        tables = {r[0] for r in c.execute(
            "select table_name from information_schema.columns where table_schema = 'public' "
            "and column_name = 'is_common_version'").fetchall()}
    assert tables == {"dishes"}


# ------------------------------------------------------------------------------- AC-11-49 [safety]


def test_a_dish_new_after_the_load_is_hidden_by_default(before_after):
    """AC-11-49 [safety]: a version row or new dish gets no dietary data from the relabel: a row for each of the 13
    rules and none is compatible, omit_on_request or variant_only, in the app table and the mart."""
    url, ids, _, _, _ = before_after
    with psycopg.connect(url) as c:
        for schema, dishes in (("public", "dishes"), ("marts", "dim_dish")):
            new = {r[0] for r in c.execute(
                sql.SQL("select dish_id from {} where dish_id <> all(%s)").format(sql.Identifier(schema, dishes)),
                (ids,)).fetchall()}
            assert new == NEW_IDS, f"{schema}.{dishes}: dishes new after the load"
            for dish_id in sorted(new):
                rows = c.execute(sql.SQL("select rule, status from {} where dish_id = %s").format(
                    sql.Identifier(schema, "dish_dietary")), (dish_id,)).fetchall()
                assert len({rule for rule, _ in rows}) == 13 and len(rows) == 13, \
                    f"{schema}.dish_dietary: {dish_id} has {len(rows)} rules, not 13"
                shown = [(rule, status) for rule, status in rows if status in SHOWN]
                assert shown == [], f"{schema}: new dish {dish_id} would be shown under {shown}"


# ------------------------------------------------------------------------------- AC-11-45


def test_public_dishes_has_exactly_17_dim_v1_columns_and_one_rubric_version(before_after):
    url, _, _, _, _ = before_after
    with psycopg.connect(url) as c:
        cols = {r[0] for r in c.execute(
            "select column_name from information_schema.columns where table_schema = 'public' "
            "and table_name = 'dishes'").fetchall()}
    assert {x for x in cols if x.endswith("_v1")} == {f"{d}_v1" for d in DIMS}
    assert "rubric_version" in cols
    assert not {x for x in cols if "rubric" in x} - {"rubric_version"}, "one rubric_version per row, not per dim"


def test_dim_v1_columns_hold_the_pre_load_values(before_after):
    """AC-11-45: for every dish that existed before, each `<dim>_v1` on its public.dishes row is exactly the value
    the app served before the load (the rollback)."""
    url, ids, _, dims_before, _ = before_after
    v1 = _dims(url, "_v1")
    assert {d: v1.get(d) for d in ids} == {d: dims_before[d] for d in ids}


def test_app_dim_columns_hold_the_relabelled_values(before_after):
    """AC-11-45: from this load on the app reads the relabelled values: each delivered dish's 17 dims on
    public.dishes equal the delivered (newest rubric) row."""
    url, _, _, _, _ = before_after
    delivered = _delivered()
    now = _dims(url)
    assert {d: now.get(d) for d in delivered} == {d: {k: _r4(r[k]) for k in DIMS} for d, r in delivered.items()}


def test_rubric_version_per_row_is_the_delivered_one(before_after):
    """AC-11-45: one rubric_version per dish row, v2.3 or v2.4, as delivered (newest wins, AC-11-50)."""
    url, _, _, _, _ = before_after
    delivered = _delivered()
    with psycopg.connect(url) as c:
        got = dict(c.execute("select dish_id, rubric_version from public.dishes where dish_id = any(%s)",
                             (sorted(delivered),)).fetchall())
    assert got == {d: r["rubric_version"] for d, r in delivered.items()}
    assert set(got.values()) == {"v2.3", "v2.4"}


def test_fixture_old_and_new_values_differ(before_after):
    """Guard: the fixture catalog's dims (all 0.5) differ from the relabel's, so the _v1 and app-dim tests cannot both
    pass by copying one set of values."""
    _, _, _, dims_before, _ = before_after
    assert {v for d in dims_before.values() for v in d.values()} == {"0.5000"}
    assert _r4(_delivered()["T-6/ref"]["sweet"]) != "0.5000"


# ------------------------------------------------------------------------------- AC-11-50


def test_newer_rubric_version_wins_whatever_the_load_order(before_after):
    """AC-11-50: raw holds T-6/ref as v2.4 (first load) and as v2.3 (loaded later); the catalog uses v2.4."""
    url, _, _, _, _ = before_after
    with psycopg.connect(url) as c:
        raw = sorted(r[0] for r in c.execute(
            "select rubric_version from raw.relabel_dishes where dish_id = 'T-6/ref'").fetchall())
        assert raw == ["v2.3", "v2.4"], "the test needs both rubric versions in raw"
        row = c.execute("select rubric_version, round(sweet::numeric, 4)::text from public.dishes "
                        "where dish_id = 'T-6/ref'").fetchone()
    assert row == ("v2.4", _r4(_delivered()["T-6/ref"]["sweet"]))
    assert row[1] != _r4(OLD_T6_SWEET)


# ------------------------------------------------------------------------------- audit columns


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
