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

Round 3 (spec c3b5451):
- AC-11-49 [safety]: a dish new after the load has `source = relabel_pending` (existing dishes keep `catalog`) and
  the fixed hidden-risk note.
- AC-11-45: a new dish has all 17 `<dim>_v1` empty; every row has all 17 filled or all 17 empty.
- AC-11-42: `public.dishes` has the layer-3 columns (names, types, values as delivered, table checks refuse values
  outside the enums and ranges); `numbing_level` is unchanged. A second throwaway database loads a delivery without
  `T-10/ref`: a catalog dish the relabel does not deliver has every layer-3 column null.

Round 4 (spec 24cea95):
- AC-11-42 / AC-11-43 [safety]: the relabel grammar is in `public.dishes.flavour_grammar_relabel` only; the catalog
  `flavour_grammar` is byte-identical for existing dishes (in the byte-identity snapshot) and has no body and no
  relabel ingredient on new dishes; the relabel-only ingredient appears in no other column outside raw.
"""

import csv
import json
import os
import uuid

import psycopg
import pytest
from conftest import RELABEL_DISHES, RELABEL_FIXTURE, RELABEL_SOURCES, STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from psycopg.types.json import Jsonb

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
# AC-11-55 / AC-11-43 (rewritten 2026-12-26): the only relations outside raw and the relabel staging models that may
# carry the relabel grammar besides `flavour_grammar_relabel` columns: the draft composition of the relabel_pending
# dishes, which lives only in `intermediate` and is never published. Named exactly; nothing else is allowed.
DRAFT_GRAMMAR_COLUMNS = {
    ("intermediate", "int_composition_draft", "flavour_grammar_draft"),
    ("intermediate", "int_dish_ingredients_draft", "ingredient"),
    ("intermediate", "int_dish_ingredients_draft", "ingredient_norm"),
}
DRAFT_GRAMMAR_RELATIONS = {(s, t) for s, t, _ in DRAFT_GRAMMAR_COLUMNS}
# Catalog relations that must never carry the relabel grammar (the draft exception must not leak into them)
CATALOG_COMPOSITION_RELATIONS = [
    ("marts", "dish_ingredients"), ("marts", "dish_dietary"), ("intermediate", "int_dietary_derived"),
    ("public", "dish_ingredients"), ("public", "dish_dietary"),
]
OLD_T6_SWEET = "0.6"  # T-6/ref in the later v2.3 delivery; the v2.4 row says 0.15
BLANK = "   "  # a delivered variant_label / version_note of spaces only (AC-11-44: counts as empty)
T2_CATALOG_LABEL = "street style"  # the catalog label T-2/ref gets in the without_t10 database (no lexicon term)
# Round 7 (AC-11-44): delivered (variant_label, version_note) padded with whitespace, starting and/or ending with the
# letter v, in the without_t10 database. They must publish trimmed of whitespace only, letters intact.
PADDED_V_VALUES = {
    "T-8/ref": (" vegan ", "  Kyiv style v  "),
    "T-9/ref": ("\t v \t", "\tvariant served cold, with velvet sauce v\t "),
}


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
    # numbing_level (from the catalog grammar, read by the personal limits) is unchanged too (AC-11-42, round 3)
    keep = [c for c in cols if c.endswith("_status") or "allergen" in c
            or c in ("hidden_ingredient_risks", "numbing_level")]
    # The catalog grammar the limits and dietary rules read: unchanged in raw, the mart and the app (AC-11-43, round 4)
    if (schema, table) in (("raw", "catalog_dishes"), ("marts", "dim_dish"), ("public", "dishes")):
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
    composition rows (its only grammar is the relabel's).

    Exception (AC-11-55, AC-11-43 rewritten 2026-12-26): `intermediate.int_dish_ingredients_draft` is built from the
    relabel grammar of the relabel_pending dishes, so only its `ingredient` / `ingredient_norm` columns may carry it,
    and only on rows of dishes new after the load. Every other column of it, and every other relation (including
    `int_dietary_derived_draft`), is checked as before."""
    url, _, _, _, _ = before_after
    marker = f"%{RELABEL_ONLY_INGREDIENT}%"
    with psycopg.connect(url) as c:
        rels = c.execute(
            "select n.nspname, k.relname from pg_class k join pg_namespace n on n.oid = k.relnamespace "
            "where k.relkind in ('r', 'v', 'm') and n.nspname not in ('pg_catalog', 'information_schema', 'raw') "
            "and (k.relname like '%%dietary%%' or k.relname like '%%ingredient%%')").fetchall()
        assert ("public", "dish_ingredients") in rels and ("marts", "dish_dietary") in rels
        for schema, rel in rels:
            if (schema, rel) in DRAFT_GRAMMAR_RELATIONS:
                allowed = {col for s, t, col in DRAFT_GRAMMAR_COLUMNS if (s, t) == (schema, rel)}
                other = [r[0] for r in c.execute(
                    "select column_name from information_schema.columns where table_schema = %s and table_name = %s",
                    (schema, rel)).fetchall() if r[0] not in allowed]
                assert other, f"{schema}.{rel} has no column besides the allowed draft columns"
                n = c.execute(sql.SQL("select count(*) from {} t where (row_to_json(t)::jsonb - %s::text[])"
                                      "::text ilike %s").format(sql.Identifier(schema, rel)),
                              (sorted(allowed), marker)).fetchone()[0]
                assert n == 0, f"{schema}.{rel} carries the relabel grammar outside {sorted(allowed)}"
                stray = c.execute(sql.SQL("select distinct dish_id from {} t where t::text ilike %s "
                                          "and not (dish_id = any(%s))").format(sql.Identifier(schema, rel)),
                                  (marker, sorted(NEW_IDS))).fetchall()
                assert stray == [], f"{schema}.{rel} carries the relabel grammar for non-pending dishes {stray}"
                continue
            n = c.execute(sql.SQL("select count(*) from {} t where t::text ilike %s").format(
                sql.Identifier(schema, rel)), (marker,)).fetchone()[0]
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


# ------------------------------------------------------------------------------- round 3: AC-11-49 [safety]

PENDING = "relabel_pending"
PENDING_NOTE = "Composition not reviewed yet: ask about every allergen."


def test_new_dishes_are_relabel_pending_and_existing_dishes_keep_catalog(before_after):
    """AC-11-49 [safety]: every dish new after the load is published with source = relabel_pending, so the shared
    eligibility function (which recommends only `catalog`) hides it from every user, with or without rules; every
    dish that existed before keeps source = catalog. Checked in the mart and in the app table."""
    url, ids, _, _, _ = before_after
    with psycopg.connect(url) as c:
        for schema, table in (("marts", "dim_dish"), ("public", "dishes")):
            got = dict(c.execute(sql.SQL("select dish_id, source from {}").format(
                sql.Identifier(schema, table))).fetchall())
            assert {d: got.get(d) for d in sorted(NEW_IDS)} == dict.fromkeys(sorted(NEW_IDS), PENDING), \
                f"{schema}.{table}: a dish new after the load is not relabel_pending"
            assert {d: got.get(d) for d in ids} == dict.fromkeys(ids, "catalog"), \
                f"{schema}.{table}: an existing dish lost source = catalog"
            assert set(got.values()) == {"catalog", PENDING}


def test_new_dishes_carry_the_fixed_hidden_risk_note(before_after):
    """AC-11-49: a new dish's hidden_ingredient_risks is the fixed note, not derived from the relabel (existing
    dishes' notes are covered by the byte-identity test)."""
    url, _, _, _, _ = before_after
    with psycopg.connect(url) as c:
        for schema, table in (("marts", "dim_dish"), ("public", "dishes")):
            got = dict(c.execute(sql.SQL("select dish_id, hidden_ingredient_risks from {} where dish_id = any(%s)")
                                 .format(sql.Identifier(schema, table)), (sorted(NEW_IDS),)).fetchall())
            assert got == dict.fromkeys(NEW_IDS, PENDING_NOTE), f"{schema}.{table}"


# ------------------------------------------------------------------------------- round 3: AC-11-45


def _v1_nulls(url: str) -> dict[str, int]:
    """Per public.dishes row: how many of its 17 `<dim>_v1` columns are null."""
    with psycopg.connect(url) as c:
        return dict(c.execute(sql.SQL("select dish_id, num_nulls({}) from public.dishes").format(
            sql.SQL(", ").join(sql.Identifier(f"{d}_v1") for d in DIMS))).fetchall())


def test_new_dishes_have_all_17_dim_v1_columns_empty(before_after):
    """AC-11-45: a dish new after the load has no pre-relabel value: all 17 `<dim>_v1` are null."""
    url, _, _, _, _ = before_after
    nulls = _v1_nulls(url)
    assert {d: nulls.get(d) for d in sorted(NEW_IDS)} == dict.fromkeys(sorted(NEW_IDS), 17)


def test_every_row_has_all_17_dim_v1_filled_or_all_17_empty(before_after):
    """AC-11-45: no row has some `<dim>_v1` filled and some empty."""
    url, ids, _, _, _ = before_after
    nulls = _v1_nulls(url)
    assert {d: n for d, n in nulls.items() if n not in (0, 17)} == {}
    assert {nulls[d] for d in ids} == {0}, "an existing dish lost its pre-load values"


# ------------------------------------------------------------------------------- round 3: AC-11-42

LAYER3_ENUMS = ["pattern", "carrier", "crisp_element", "main_ingredient", "main_seasoned", "eat_format", "funk_type"]
LAYER3_SCALES = ["sauce_amount", "sauce_thickness", "crisp_strength"]
LAYER3 = [*LAYER3_ENUMS, *LAYER3_SCALES, "numbing", "eaten_with", "flavour_sources"]
FAMILIES = ["citrusy", "fruity", "herbal", "roasted_smoky", "spicy_warm", "nutty", "mushroom", "caramel", "cheesy",
            "dairy_cream", "coconut", "numbing", "marine", "fermented_bean", "pickled", "pungent_funk"]
TEXT_TYPES = {"text", "character varying", "USER-DEFINED"}
SCALE_TYPES = {"numeric", "real", "double precision"}


def _delivered_sources() -> dict[str, dict[str, str]]:
    with (RELABEL_FIXTURE / RELABEL_SOURCES).open(newline="", encoding="utf-8") as f:
        return {r["dish_id"]: r for r in csv.DictReader(f)}


def _dish_columns(url: str) -> dict[str, str]:
    with psycopg.connect(url) as c:
        return dict(c.execute(
            "select column_name, data_type from information_schema.columns where table_schema = 'public' "
            "and table_name = 'dishes'").fetchall())


def _layer3(url: str, dish_ids: list[str]) -> dict[str, dict]:
    """The layer-3 values of public.dishes rows, scales rounded to 4 places, eaten_with as a JSON list."""
    cols = [sql.Identifier(c) for c in LAYER3_ENUMS]
    cols += [sql.SQL("round({}::numeric, 4)::text").format(sql.Identifier(c)) for c in LAYER3_SCALES]
    cols += [sql.SQL("{}::int").format(sql.Identifier("numbing")),
             sql.SQL("to_jsonb({})").format(sql.Identifier("eaten_with")),
             sql.SQL("{}::jsonb").format(sql.Identifier("flavour_sources"))]
    with psycopg.connect(url) as c:
        rows = c.execute(sql.SQL("select dish_id, {} from public.dishes where dish_id = any(%s)").format(
            sql.SQL(", ").join(cols)), (dish_ids,)).fetchall()
    return {r[0]: dict(zip(LAYER3, r[1:], strict=True)) for r in rows}


def test_public_dishes_has_the_layer3_columns_with_their_types(before_after):
    """AC-11-42: the layer-3 fields are `public.dishes` columns named as in the field table and in
    stg_relabel__dishes: enums as text, scales as numbers, numbing as an integer, eaten_with as an array,
    flavour_sources as one jsonb object."""
    url, _, _, _, _ = before_after
    cols = _dish_columns(url)
    missing = [c for c in LAYER3 if c not in cols]
    assert missing == [], f"public.dishes lacks the layer-3 columns {missing}"
    assert {c: cols[c] for c in LAYER3_ENUMS if cols[c] not in TEXT_TYPES} == {}
    assert {c: cols[c] for c in LAYER3_SCALES if cols[c] not in SCALE_TYPES} == {}
    assert cols["numbing"] in {"smallint", "integer"}
    assert cols["eaten_with"] in {"ARRAY", "jsonb"}
    assert cols["flavour_sources"] == "jsonb"
    assert "numbing_level" in cols, "numbing_level stays; the layer-3 numbing does not replace it"


def test_layer3_values_match_the_delivered_rows(before_after):
    """AC-11-42: every delivered dish's layer-3 values on public.dishes are the delivered (newest rubric) row's."""
    url, _, _, _, _ = before_after
    delivered, sources = _delivered(), _delivered_sources()
    got = _layer3(url, sorted(delivered))
    want = {}
    for d, r in delivered.items():
        want[d] = {c: r[c] for c in LAYER3_ENUMS}
        want[d].update({c: _r4(r[c]) for c in LAYER3_SCALES})
        want[d].update(numbing=int(r["numbing"]), eaten_with=json.loads(r["eaten_with"]),
                       flavour_sources={f: float(sources[d][f]) for f in FAMILIES})
    for d in got:
        got[d]["flavour_sources"] = {k: float(v) for k, v in (got[d]["flavour_sources"] or {}).items()}
    assert got == want


def test_flavour_sources_holds_exactly_the_16_families_on_every_delivered_row(before_after):
    """AC-11-42: flavour_sources is one object keyed by the 16 family names of stg_relabel__flavour_sources."""
    url, _, _, _, _ = before_after
    delivered = _delivered()
    with psycopg.connect(url) as c:
        rows = c.execute("select dish_id, jsonb_typeof(flavour_sources::jsonb), "
                         "array(select jsonb_object_keys(flavour_sources::jsonb) order by 1) from public.dishes "
                         "where dish_id = any(%s)", (sorted(delivered),)).fetchall()
    assert {r[0] for r in rows} == set(delivered)
    assert {(t, tuple(k)) for _, t, k in rows} == {("object", tuple(sorted(FAMILIES)))}


def _bad_sources(edit) -> Jsonb:
    obj = dict.fromkeys(FAMILIES, 0.0)
    edit(obj)
    return Jsonb(obj)


BAD_LAYER3_VALUES = [
    ("pattern", "not_a_pattern"), ("carrier", "not_a_carrier"), ("crisp_element", "not_an_element"),
    ("main_ingredient", "not_an_ingredient"), ("main_seasoned", "spiced"), ("eat_format", "not_a_format"),
    ("funk_type", "not_a_funk"), ("sauce_amount", 1.5), ("sauce_thickness", -0.1), ("crisp_strength", 1.05),
    ("numbing", 3), ("numbing", -1),
]
BAD_FLAVOUR_SOURCES = {
    "value above 1": lambda o: o.update(citrusy=1.5),
    "value below 0": lambda o: o.update(marine=-0.1),
    "missing family": lambda o: o.pop("pungent_funk"),
    "unknown family": lambda o: o.update(not_a_family=0.0),
}


@pytest.mark.parametrize(("column", "value"), BAD_LAYER3_VALUES, ids=[f"{c}={v}" for c, v in BAD_LAYER3_VALUES])
def test_layer3_table_checks_refuse_values_outside_the_enums_and_ranges(before_after, column, value):
    """AC-11-42: `public.dishes` refuses a layer-3 value outside the raw relabel tables' enums and ranges."""
    url, _, _, _, _ = before_after
    assert column in _dish_columns(url), f"public.dishes has no {column} column"
    with psycopg.connect(url) as c, pytest.raises((psycopg.errors.IntegrityError, psycopg.errors.DataError)):
        c.execute(sql.SQL("update public.dishes set {} = %s where dish_id = 'T-1/ref'").format(
            sql.Identifier(column)), (value,))


@pytest.mark.parametrize("case", sorted(BAD_FLAVOUR_SOURCES))
def test_flavour_sources_table_check_refuses_a_bad_object(before_after, case):
    """AC-11-42: flavour_sources must be the 16 families, each 0-1; anything else is refused by the table."""
    url, _, _, _, _ = before_after
    assert "flavour_sources" in _dish_columns(url), "public.dishes has no flavour_sources column"
    with psycopg.connect(url) as c, pytest.raises((psycopg.errors.IntegrityError, psycopg.errors.DataError)):
        c.execute("update public.dishes set flavour_sources = %s where dish_id = 'T-1/ref'",
                  (_bad_sources(BAD_FLAVOUR_SOURCES[case]),))


def test_numbing_level_is_unchanged_by_the_load(before_after):
    """AC-11-42: numbing_level (from the catalog grammar, read by the personal limits) is byte-identical for every
    existing dish; the layer-3 numbing does not replace it."""
    _, _, before, _, after = before_after
    assert before["public.dishes"] and all('"numbing_level"' in r for r in before["public.dishes"]), \
        "the before/after snapshot does not carry numbing_level"
    assert after["public.dishes"] == before["public.dishes"]


@pytest.fixture(scope="module")
def without_t10(tmp_path_factory):
    """A second throwaway database: the fixture catalog plus a delivery without T-10/ref (dishes and sources), in
    which T-1/ref (catalog variant label `anko`) is delivered with an empty variant label, T-2/ref (catalog variant
    label `street style`, set in raw before the build) with a variant label of spaces only, and T-6/ref with a
    version note of spaces only (AC-11-44)."""
    from flavor_pipeline.database import with_dbname

    rl = _relabel()
    admin = _admin_url()
    if not admin:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_rlnot10"
    try:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")

    def drop_t10(header, rows):
        return header, [r for r in rows if r["dish_id"] != "T-10/ref"]

    def drop_t10_blank_t1_label(header, rows):
        # T-1/ref has variant label `anko` in the catalog; this delivery leaves it empty (owner decision 2026-12-24,
        # test_an_empty_delivered_variant_label_keeps_the_catalog_label). T-2/ref gets a label of spaces only and
        # T-6/ref a note of spaces only (AC-11-44: blank counts as empty, test_a_blank_delivered_*).
        header, rows = drop_t10(header, rows)
        for r in rows:
            if r["dish_id"] == "T-1/ref":
                r["variant_label"] = ""
            if r["dish_id"] == "T-2/ref":
                r["variant_label"] = BLANK
            if r["dish_id"] == "T-6/ref":
                r["version_note"] = BLANK
            # AC-11-44: non-blank values with whitespace around letters `v` at either end (round 7: on Postgres 15
            # E'\v' is the letter v, so a trim set holding it also strips real letters).
            for dish_id, (label, note) in PADDED_V_VALUES.items():
                if r["dish_id"] == dish_id:
                    r["variant_label"], r["version_note"] = label, note
        return header, rows

    try:
        url = with_dbname(admin, name)
        migrate(url)
        load(url, STAGING_FIXTURES)
        with psycopg.connect(url) as c:  # T-2/ref has no catalog label in the fixture: give it one
            assert c.execute("update raw.catalog_dishes set variant_label = %s where dish_id = 'T-2/ref'",
                             (T2_CATALOG_LABEL,)).rowcount == 1
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel_not10"),
                                                    edit_dishes=drop_t10_blank_t1_label, edit_sources=drop_t10))
        assert run_dbt(["build"], url) == 0, "dbt build failed after a relabel load without T-10/ref"
        pub.publish(url, gates_exit_code=0)
        yield url
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def test_a_catalog_dish_the_relabel_does_not_deliver_has_null_layer3_fields(without_t10):
    """AC-11-42: T-10/ref is a catalog dish the relabel does not deliver: every layer-3 column is null and it keeps
    source = catalog; delivered dishes have theirs (so the test is not vacuous)."""
    url = without_t10
    got = _layer3(url, ["T-10/ref", "T-1/ref"])
    assert got["T-10/ref"] == dict.fromkeys(LAYER3)
    assert all(v is not None for v in got["T-1/ref"].values()), got["T-1/ref"]
    with psycopg.connect(url) as c:
        assert c.execute("select source from public.dishes where dish_id = 'T-10/ref'").fetchone() == ("catalog",)


# ------------------------------------------------------------------------------- round 4: flavour_grammar_relabel


def test_flavour_grammar_relabel_holds_the_delivered_grammar(before_after):
    """AC-11-42 / AC-11-43: public.dishes.flavour_grammar_relabel holds each delivered dish's relabel grammar (newest
    rubric row), as JSON equal to the delivered text."""
    url, _, _, _, _ = before_after
    delivered = _delivered()
    cols = _dish_columns(url)
    assert "flavour_grammar_relabel" in cols, "public.dishes has no flavour_grammar_relabel column"
    assert cols["flavour_grammar_relabel"] in {"jsonb", "json"}
    with psycopg.connect(url) as c:
        got = dict(c.execute("select dish_id, flavour_grammar_relabel::jsonb from public.dishes "
                             "where dish_id = any(%s)", (sorted(delivered),)).fetchall())
    assert got == {d: json.loads(r["flavour_grammar"]) for d, r in delivered.items()}


def test_new_dishes_have_no_catalog_grammar_body(before_after):
    """AC-11-49: a dish new after the load has no catalog grammar: `flavour_grammar` has no body and holds nothing
    from the relabel grammar (that is in flavour_grammar_relabel only). Mart and app table."""
    url, _, _, _, _ = before_after
    with psycopg.connect(url) as c:
        for schema, table in (("marts", "dim_dish"), ("public", "dishes")):
            rows = c.execute(sql.SQL(
                "select dish_id, flavour_grammar::text, "
                "coalesce(jsonb_array_length(case when jsonb_typeof(flavour_grammar::jsonb -> 'body') = 'array' "
                "then flavour_grammar::jsonb -> 'body' end), 0) from {} where dish_id = any(%s)").format(
                    sql.Identifier(schema, table)), (sorted(NEW_IDS),)).fetchall()
            assert {r[0] for r in rows} == NEW_IDS
            assert {r[0]: r[2] for r in rows} == dict.fromkeys(NEW_IDS, 0), f"{schema}.{table}: a new dish has a body"
            leaked = [r[0] for r in rows if r[1] and RELABEL_ONLY_INGREDIENT in r[1]]
            assert leaked == [], f"{schema}.{table}.flavour_grammar carries the relabel grammar for {leaked}"


def test_relabel_grammar_marker_is_only_in_flavour_grammar_relabel_and_raw(before_after):
    """AC-11-43 [safety]: the fixture's relabel-only ingredient appears nowhere outside the raw tables and the relabel
    staging models except in `flavour_grammar_relabel` columns (in staging and intermediate models, a column whose
    name says `relabel`). In particular never in `flavour_grammar`, dish_ingredients or a dietary model."""
    url, _, _, _, _ = before_after
    with psycopg.connect(url) as c:
        cols = c.execute(
            "select c.table_schema, c.table_name, c.column_name from information_schema.columns c "
            f"where c.{USER_SCHEMAS} and c.table_schema <> 'raw' "
            "and c.table_name not like 'stg\\_relabel\\_\\_%%' and c.data_type in "
            "('text', 'character varying', 'json', 'jsonb', 'ARRAY')").fetchall()
        hits = []
        for schema, table, column in cols:
            n = c.execute(sql.SQL("select count(*) from {} where {}::text ilike %s").format(
                sql.Identifier(schema, table), sql.Identifier(column)), (f"%{RELABEL_ONLY_INGREDIENT}%",)).fetchone()[0]
            if n:
                hits.append((schema, table, column))
    assert ("public", "dishes", "flavour_grammar_relabel") in hits, "the relabel grammar is not on public.dishes"
    # AC-11-55: the draft composition of the pending dishes must exist (it is what the exception below is for)
    assert ("intermediate", "int_composition_draft", "flavour_grammar_draft") in hits, \
        "int_composition_draft does not hold the relabel grammar of the pending dishes (AC-11-55)"
    bad = [h for h in hits if h[2] != "flavour_grammar_relabel"
           and not (h[0] not in ("public", "marts") and "relabel" in h[2])
           and h not in DRAFT_GRAMMAR_COLUMNS]
    assert bad == [], f"the relabel grammar reaches {bad}"
    # The draft exception does not leak: no catalog composition or dietary relation, no catalog grammar and no
    # public relation other than flavour_grammar_relabel carries the marker (AC-11-43).
    leaked = [h for h in hits if (h[0], h[1]) in CATALOG_COMPOSITION_RELATIONS
              or (h[:2] == ("marts", "dim_dish") and h[2] == "flavour_grammar")
              or (h[0] in ("public", "marts") and h[2] != "flavour_grammar_relabel")
              or (h[0] == "intermediate" and h[1] == "int_dietary_derived_draft")]
    assert leaked == [], f"the draft exception leaks the relabel grammar into {leaked}"
    for schema, table in [*CATALOG_COMPOSITION_RELATIONS, ("marts", "dim_dish"), ("public", "dishes")]:
        with psycopg.connect(url) as c:
            exists = c.execute("select to_regclass(%s) is not null", (f"{schema}.{table}",)).fetchone()[0]
        assert exists, f"{schema}.{table} is missing, so the leak check above checked nothing"


# ------------------------------------------------------------------------------- round 5 (reviews of feadb61)


def test_study_export_leaves_relabel_pending_dishes_out(before_after, tmp_path):
    """AC-11-49 [safety] (review-correctness 1): a `relabel_pending` dish is hidden from every ranking, and the model
    study scores what the app could rank. `export-study` on a database holding pending dishes must succeed, and its
    `dishes` (and their dietary statuses) hold every catalog dish and no pending one."""
    from flavor_pipeline import study_export as se

    url, ids, _, _, _ = before_after
    out = tmp_path / "study-export.json"
    summary = se.export_study(url, out)
    doc = json.loads(out.read_text(encoding="utf-8"))
    exported = {d["dish_id"] for d in doc["dishes"]}
    assert exported & NEW_IDS == set(), f"the study export holds relabel_pending dishes {sorted(exported & NEW_IDS)}"
    assert {d["source"] for d in doc["dishes"]} == {"catalog"}
    assert exported == set(ids), "every catalog dish stays in the export"
    assert summary["dishes"] == len(ids)
    text = out.read_text(encoding="utf-8")
    assert [d for d in sorted(NEW_IDS) if d in text] == [], "a pending dish id appears elsewhere in the export"


def test_llm_dietary_label_candidates_exclude_relabel_pending_dishes(before_after):
    """AC-11-49 [safety] (review-safety 1): a pending dish has no reviewed composition, so the LLM shellfish / egg /
    soy draft must not be offered it (a `compatible` label would have nothing behind it). Catalog dishes still
    unknown for those rules stay candidates (guard against an empty list)."""
    from flavor_pipeline.label import dietary as lb

    url, ids, _, _, _ = before_after
    got = lb.candidates_from_db(url)
    offered = {d.dish_id for dishes in got.values() for d in dishes}
    pending = sorted(offered & NEW_IDS)
    assert pending == [], f"LLM label candidates include relabel_pending dishes {pending}"
    assert offered & set(ids), "no catalog dish is a candidate: the test would pass vacuously"


def _version_fields(url: str) -> dict[str, tuple[str | None, str | None]]:
    with psycopg.connect(url) as c:
        cols = {r[0] for r in c.execute(
            "select column_name from information_schema.columns "
            "where table_schema = 'public' and table_name = 'dishes'").fetchall()}
        assert "version_note" in cols, "public.dishes has no version_note column"
        return {r[0]: (r[1], r[2]) for r in c.execute(
            "select dish_id, variant_label, version_note from public.dishes").fetchall()}


def test_version_note_from_the_delivery_reaches_public_dishes(before_after):
    """AC-11-44 (owner, 2026-12-24): the relabelled `version_note` is published. The version row T-7/egg and the
    catalog dish T-7/ref (both delivered with a note) carry the delivered note in public.dishes."""
    url, _, _, _, _ = before_after
    delivered = _delivered()
    got = _version_fields(url)
    for dish_id in ("T-7/egg", "T-7/ref", "T-N1/ref"):
        assert delivered[dish_id]["version_note"], f"fixture: {dish_id} must have a note"
        assert got[dish_id][1] == delivered[dish_id]["version_note"], dish_id


def test_a_catalog_dish_the_relabel_covers_takes_the_relabelled_variant_label(before_after):
    """AC-11-44 (owner, 2026-12-24): T-7/ref is a catalog dish (no variant label in the catalog) that the relabel
    delivers with variant label `classic`: public.dishes shows `classic`. The version row T-7/egg shows its own."""
    url, _, _, _, _ = before_after
    delivered = _delivered()
    got = _version_fields(url)
    assert delivered["T-7/ref"]["variant_label"] == "classic"
    assert got["T-7/ref"][0] == "classic", f"T-7/ref keeps the catalog variant label {got['T-7/ref'][0]!r}"
    assert got["T-7/egg"][0] == delivered["T-7/egg"]["variant_label"]


def test_a_row_without_a_version_note_publishes_null(before_after):
    """AC-11-44: T-3/ref is delivered with an empty version_note: public.dishes holds null (not '' and not a made-up
    note). Guard: the fixture row really has no note, and other delivered rows do have theirs."""
    url, _, _, _, _ = before_after
    assert _delivered()["T-3/ref"]["version_note"] == ""
    got = _version_fields(url)
    assert got["T-3/ref"][1] is None, f"T-3/ref version_note is {got['T-3/ref'][1]!r}, not null"
    assert got["T-1/ref"][1] is not None


def test_a_catalog_dish_the_relabel_does_not_deliver_has_no_version_note(without_t10):
    """AC-11-44: T-10/ref is not in this delivery: version_note is null and the catalog variant label is kept."""
    url = without_t10
    got = _version_fields(url)
    assert got["T-10/ref"][1] is None
    with psycopg.connect(url) as c:
        catalog = c.execute("select nullif(variant_label, '') from raw.catalog_dishes "
                            "where dish_id = 'T-10/ref'").fetchone()[0]
    assert got["T-10/ref"][0] == catalog


def test_an_empty_delivered_variant_label_keeps_the_catalog_label(without_t10):
    """AC-11-44 (owner decision 2026-12-24): an empty relabelled variant_label never erases a catalog label. T-1/ref
    is `anko` in the catalog and empty in this delivery: public.dishes keeps `anko`. A non-empty relabelled label
    still wins: T-7/ref (no catalog label) shows the delivered `classic`."""
    url = without_t10
    with psycopg.connect(url) as c:
        got = {r[0]: (r[1],) for r in c.execute("select dish_id, variant_label from public.dishes").fetchall()}
        catalog_t1 = c.execute("select variant_label from raw.catalog_dishes where dish_id = 'T-1/ref'").fetchone()[0]
        delivered_t1 = c.execute("select coalesce(variant_label, '') from raw.relabel_dishes "
                                 "where dish_id = 'T-1/ref'").fetchone()[0]
    assert (catalog_t1, delivered_t1) == ("anko", ""), "fixture: T-1/ref must be labelled in the catalog only"
    assert got["T-1/ref"][0] == "anko", f"the empty delivered label erased the catalog one: {got['T-1/ref'][0]!r}"
    assert got["T-7/ref"][0] == "classic"


# ------------------------------------------------------------------------------- round 6: blank labels and notes

VERSION_LAYERS = (("staging", "stg_catalog__dishes"), ("marts", "dim_dish"), ("public", "dishes"))


def _version_field_by_layer(url: str, column: str, dish_id: str) -> dict[str, str | None]:
    """The column's value for one dish in the staging model, the mart and the app table."""
    with psycopg.connect(url) as c:
        return {f"{s}.{t}": c.execute(sql.SQL("select {} from {} where dish_id = %s").format(
            sql.Identifier(column), sql.Identifier(s, t)), (dish_id,)).fetchone()[0] for s, t in VERSION_LAYERS}


def _delivered_raw(url: str, column: str, dish_id: str) -> str | None:
    with psycopg.connect(url) as c:
        return c.execute(sql.SQL("select {} from raw.relabel_dishes where dish_id = %s").format(
            sql.Identifier(column)), (dish_id,)).fetchone()[0]


def test_a_blank_delivered_variant_label_keeps_the_catalog_label(without_t10):
    """AC-11-44 (owner decision 2026-12-24): a delivered variant_label of spaces only counts as empty (trimmed), so
    it never replaces a catalog label. T-2/ref is `street style` in the catalog and `   ` in this delivery: the
    staging model, the mart and public.dishes all keep `street style`."""
    url = without_t10
    with psycopg.connect(url) as c:
        catalog = c.execute("select variant_label from raw.catalog_dishes where dish_id = 'T-2/ref'").fetchone()[0]
    assert (catalog, _delivered_raw(url, "variant_label", "T-2/ref")) == (T2_CATALOG_LABEL, BLANK), \
        "fixture: T-2/ref must be labelled in the catalog and delivered with a label of spaces only"
    got = _version_field_by_layer(url, "variant_label", "T-2/ref")
    assert got == dict.fromkeys(got, T2_CATALOG_LABEL), f"a blank delivered label replaced the catalog one: {got}"


def test_a_blank_delivered_version_note_is_published_as_null(without_t10):
    """AC-11-44 (owner decision 2026-12-24): a delivered version_note of spaces only counts as empty: it is null in
    the staging model, the mart and public.dishes, never a blank string. Guard: T-7/ref keeps its real note."""
    url = without_t10
    assert _delivered_raw(url, "version_note", "T-6/ref") == BLANK, "fixture: T-6/ref note must be spaces only"
    got = _version_field_by_layer(url, "version_note", "T-6/ref")
    assert got == dict.fromkeys(got), f"a blank delivered note was published: {got}"
    assert _version_field_by_layer(url, "version_note", "T-7/ref")["public.dishes"] == \
        _delivered()["T-7/ref"]["version_note"]


@pytest.mark.parametrize("note", ["", BLANK], ids=["empty", "spaces only"])
def test_public_dishes_refuses_a_blank_version_note(without_t10, note):
    """AC-11-44: the table itself refuses an empty or spaces-only version_note (`check (btrim(version_note) <> '')`),
    so no later writer can publish a blank note. The empty case passes today (guard); spaces only is new."""
    url = without_t10
    with psycopg.connect(url) as c, pytest.raises(psycopg.errors.CheckViolation):
        c.execute("update public.dishes set version_note = %s where dish_id = 'T-1/ref'", (note,))


# ------------------------------------------------------------- round 7: trim whitespace only, never the letter v


@pytest.mark.parametrize("dish_id", sorted(PADDED_V_VALUES))
@pytest.mark.parametrize("column", ["variant_label", "version_note"])
def test_a_padded_delivered_value_is_published_trimmed_of_whitespace_only(without_t10, dish_id, column):
    """AC-11-44: a non-blank delivered variant_label / version_note is published unchanged apart from trimming the
    whitespace around it, in the staging model, the mart and public.dishes. Values that start or end with the letter
    `v` (" vegan ", "  Kyiv style v  ", "\\tvariant ... v\\t ") keep every letter: on Postgres 15 (CI) E'\\v' is the
    letter v, so a trim set written with it would publish "egan", "Kyiv style" and "ariant ...". Expected values come
    from Python's str.strip (whitespace only)."""
    url = without_t10
    delivered = PADDED_V_VALUES[dish_id][0 if column == "variant_label" else 1]
    assert _delivered_raw(url, column, dish_id) == delivered, f"fixture: {dish_id} {column} not delivered padded"
    want = delivered.strip()
    assert want and want != delivered and "v" in (want[0], want[-1]), "fixture: value must be padded and edge on v"
    got = _version_field_by_layer(url, column, dish_id)
    assert got == dict.fromkeys(got, want), f"{dish_id} {column} not trimmed of whitespace only: {got}"


@pytest.mark.parametrize("note", ["v", "Kyiv style v", "vegetarian version"])
def test_public_dishes_accepts_a_version_note_that_starts_or_ends_with_v(without_t10, note):
    """AC-11-44: the table check refuses blank notes only; a note made of, starting with or ending with the letter
    `v` is accepted and stored as written (on Postgres 15 a trim set holding E'\\v' turns "v" into blank)."""
    url = without_t10
    with psycopg.connect(url) as c:
        c.execute("update public.dishes set version_note = %s where dish_id = 'T-1/ref'", (note,))
        assert c.execute("select version_note from public.dishes where dish_id = 'T-1/ref'").fetchone()[0] == note
        c.rollback()
