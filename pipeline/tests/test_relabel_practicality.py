"""#281: meal_eligible and the practicality fields reach the app from the relabel (AC-02-05, AC-12-17, AC-11-42).

One throwaway database: the fixture catalog is loaded, built and published (the "before" state); then the relabel
fixture is loaded without `T-10/ref` (a catalog dish the relabel does not deliver), plus a later, older v2.3 row
for `T-6/ref` whose meal_eligible and practicality values differ from its v2.4 row; `dbt build` runs and the
catalog is published again (the "after" state). Then:

- AC-11-42 (field table), AC-02-05: `public.dishes` and `marts.dim_dish` have a boolean `meal_eligible` equal to the
  delivered value (newest rubric row, AC-11-50).
- AC-11-42, AC-11-16: `make_time_min`, `home_make_difficulty` and `eat_out_us` equal the delivered values, with
  `*_source = 'relabel'` and `*_version` = the row's rubric_version (v2.3 or v2.4).
- AC-11-16: a catalog dish with no relabel row keeps every one of them null with source `unlabelled` and no
  version, and meal_eligible null: never a guessed value.
- AC-11-43 [safety]: every dietary status, allergen, composition row and hidden-risk value of an existing dish is
  byte-identical before and after (the snapshot of test_relabel_catalog_safety.py).
- AC-12-17, AC-02-06: after the load, Cook at home has at least one dish for a profile without rules at every
  hunger level: a recommendable (`source = catalog`) dish that the level allows (AC-02-05: meal_eligible at Hungry
  and Starving, role main / snack / small plate at Peckish) and whose make_time_min is within the level's limit.
  The limits are read from the one place they are defined, apps/web/src/engine/config/taste-constants.ts.

Round 2 (coordinator ruling from the spec audit, 2026-12-25; AC-11-42 field table row "needs_advance_prep,
special_equipment | bool, enum list"): both fields are delivered but were dropped at stg_catalog__dishes. They are
`marts.dim_dish` and `public.dishes` columns (needs_advance_prep boolean, special_equipment an array or a jsonb list)
equal to the delivered values (newest rubric row: the older T-6/ref row has other values), null for a dish without a
relabel row, and in no dietary table. The field table gives them no source / version columns, so the provenance dbt
test does not cover them.

Why the Cook at home check is a pipeline test: the relabel fixture can only reach the app tables through the
pipeline (load -> dbt -> publish) on a throwaway database. A web DB test on the local Supabase stack would have to
seed its own make_time_min values, so it would prove nothing about the load.
"""

import csv
import json
import os
import re
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import RELABEL_DISHES, RELABEL_FIXTURE, STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_relabel_catalog_safety import _admin_url, _relabel, _safety_snapshot

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

REPO_ROOT = Path(__file__).resolve().parents[2]
TASTE_CONSTANTS = REPO_ROOT / "apps" / "web" / "src" / "engine" / "config" / "taste-constants.ts"
PRACTICALITY = ["make_time_min", "home_make_difficulty", "eat_out_us"]
NOT_DELIVERED = "T-10/ref"  # a catalog dish left out of this delivery
NEW_IDS = {"T-7/egg", "T-N1/ref", "T-N2/ref"}  # relabel_pending: never recommended (AC-11-49)
# T-6/ref in a later, older v2.3 delivery: every value differs from its v2.4 row, which must still win (AC-11-50)
OLD_T6 = {"meal_eligible": "False", "make_time_min": "5", "home_make_difficulty": "3", "eat_out_us": "5",
          "needs_advance_prep": "True", "special_equipment": '["oven"]'}
PREP = ["needs_advance_prep", "special_equipment"]  # round 2
PECKISH_ROLES = {"main", "snack", "small plate"}  # AC-02-05
LAYERS = (("marts", "dim_dish"), ("public", "dishes"))


def _delivered() -> dict[str, dict[str, str]]:
    with (RELABEL_FIXTURE / RELABEL_DISHES).open(newline="", encoding="utf-8") as f:
        return {r["dish_id"]: r for r in csv.DictReader(f) if r["dish_id"] != NOT_DELIVERED}


def _time_limits() -> dict[str, int]:
    """The Cook at home time limit per hunger level from the 12 constants (AC-02-06)."""
    text = TASTE_CONSTANTS.read_text(encoding="utf-8")
    found = dict(re.findall(r"COOK_TIME_LIMIT_(PECKISH|HUNGRY|STARVING)_MIN:\s*(\d+)", text))
    assert set(found) == {"PECKISH", "HUNGRY", "STARVING"}, f"time limits not found in {TASTE_CONSTANTS}"
    return {k.lower(): int(v) for k, v in found.items()}


def _columns(url: str, schema: str, table: str) -> dict[str, str]:
    with psycopg.connect(url) as c:
        return dict(c.execute(
            "select column_name, data_type from information_schema.columns where table_schema = %s "
            "and table_name = %s", (schema, table)).fetchall())


def _drop_t10(header, rows):
    return header, [r for r in rows if r["dish_id"] != NOT_DELIVERED]


def _only_t6_as_v23(header, rows):
    rows = [r for r in rows if r["dish_id"] == "T-6/ref"]
    rows[0].update(rubric_version="v2.3", run_id="fixture-run-v2.3", **OLD_T6)
    return header, rows


def _only_t6_sources_as_v23(header, rows):
    rows = [r for r in rows if r["dish_id"] == "T-6/ref"]
    rows[0].update(rubric_version="v2.3", run_id="fixture-run-v2.3")
    return header, rows


@pytest.fixture(scope="module")
def loaded(tmp_path_factory):
    """(url, ids before, safety snapshot before, safety snapshot after) on one throwaway database."""
    from flavor_pipeline.database import with_dbname

    rl = _relabel()
    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_practical"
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
        assert NOT_DELIVERED in ids
        before = _safety_snapshot(url, ids)

        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel"),
                                                    edit_dishes=_drop_t10, edit_sources=_drop_t10))
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel_old"),
                                                    edit_dishes=_only_t6_as_v23,
                                                    edit_sources=_only_t6_sources_as_v23))
        assert run_dbt(["build"], url) == 0, "dbt build failed after the relabel load"
        pub.publish(url, gates_exit_code=0)
        yield url, ids, before, _safety_snapshot(url, ids)
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _rows(url: str, schema: str, table: str, cols: list[str], dish_ids: list[str]) -> dict[str, dict]:
    with psycopg.connect(url) as c:
        rows = c.execute(sql.SQL("select dish_id, {} from {} where dish_id = any(%s)").format(
            sql.SQL(", ").join(sql.Identifier(x) for x in cols), sql.Identifier(schema, table)),
            (dish_ids,)).fetchall()
    return {r[0]: dict(zip(cols, r[1:], strict=True)) for r in rows}


# ------------------------------------------------------------------------------- fixture guards


def test_fixture_delivers_values_that_cannot_pass_by_accident():
    """Guard: the delivery has both rubric versions, a difficulty of 0 (falsy, must not become null), both
    meal_eligible values, and the older T-6/ref row differs from the v2.4 one in every compared field."""
    delivered = _delivered()
    assert {r["rubric_version"] for r in delivered.values()} == {"v2.3", "v2.4"}
    assert "0" in {r["home_make_difficulty"] for r in delivered.values()}
    assert {r["meal_eligible"] for r in delivered.values()} == {"True", "False"}
    assert all(delivered["T-6/ref"][k] != v for k, v in OLD_T6.items())
    assert delivered["T-6/ref"]["rubric_version"] == "v2.4"


# ------------------------------------------------------------------------------- AC-11-42, AC-02-05: meal_eligible


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_meal_eligible_is_a_boolean_column(loaded, schema, table):
    """AC-11-42 (field table: meal_eligible bool), AC-02-05: the mart and the app table carry meal_eligible."""
    url, _, _, _ = loaded
    cols = _columns(url, schema, table)
    assert "meal_eligible" in cols, f"{schema}.{table} has no meal_eligible column"
    assert cols["meal_eligible"] == "boolean"


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_meal_eligible_equals_the_delivered_value(loaded, schema, table):
    """AC-11-42, AC-02-05: every delivered dish's meal_eligible is the delivered (newest rubric) row's; T-6/ref keeps
    its v2.4 value although an older v2.3 row with the opposite value was loaded later (AC-11-50)."""
    url, _, _, _ = loaded
    delivered = _delivered()
    assert "meal_eligible" in _columns(url, schema, table), f"{schema}.{table} has no meal_eligible column"
    got = _rows(url, schema, table, ["meal_eligible"], sorted(delivered))
    assert {d: r["meal_eligible"] for d, r in got.items()} == \
        {d: r["meal_eligible"] == "True" for d, r in delivered.items()}


# ------------------------------------------------------------------------------- AC-11-42, AC-11-16: practicality


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_practicality_values_equal_the_delivered_values(loaded, schema, table):
    """AC-11-42, AC-12-17: make_time_min, home_make_difficulty and eat_out_us on every delivered dish (catalog dishes,
    the version row and new dishes) are the delivered (newest rubric) row's values."""
    url, _, _, _ = loaded
    delivered = _delivered()
    got = _rows(url, schema, table, PRACTICALITY, sorted(delivered))
    assert got == {d: {k: int(r[k]) for k in PRACTICALITY} for d, r in delivered.items()}


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_practicality_source_is_relabel_and_version_is_the_rows_rubric_version(loaded, schema, table):
    """AC-11-16: each practicality value carries its provenance: source `relabel`, version = the delivered row's
    rubric_version (v2.3 rows keep v2.3; T-6/ref is v2.4 although a v2.3 row was loaded later)."""
    url, _, _, _ = loaded
    delivered = _delivered()
    cols = [f"{f}_{p}" for f in PRACTICALITY for p in ("source", "version")]
    got = _rows(url, schema, table, cols, sorted(delivered))
    want = {d: {c: ("relabel" if c.endswith("_source") else r["rubric_version"]) for c in cols}
            for d, r in delivered.items()}
    assert got == want


def test_newer_rubric_row_wins_for_meal_eligible_and_practicality(loaded):
    """AC-11-50: raw holds T-6/ref as v2.4 and, loaded later, as v2.3 with other values; the app has the v2.4 ones."""
    url, _, _, _ = loaded
    v24 = _delivered()["T-6/ref"]
    with psycopg.connect(url) as c:
        raw = sorted(r[0] for r in c.execute(
            "select rubric_version from raw.relabel_dishes where dish_id = 'T-6/ref'").fetchall())
    assert raw == ["v2.3", "v2.4"], "the test needs both rubric versions in raw"
    assert "meal_eligible" in _columns(url, "public", "dishes"), "public.dishes has no meal_eligible column"
    got = _rows(url, "public", "dishes", ["meal_eligible", *PRACTICALITY, "make_time_min_version"],
                ["T-6/ref"])["T-6/ref"]
    assert got == {"meal_eligible": v24["meal_eligible"] == "True", **{k: int(v24[k]) for k in PRACTICALITY},
                   "make_time_min_version": "v2.4"}


# ------------------------------------------------------------------------------- AC-11-16: no relabel row


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_a_dish_without_a_relabel_row_keeps_null_and_unlabelled(loaded, schema, table):
    """AC-11-16 (never guess): T-10/ref is a catalog dish this delivery leaves out: the three practicality fields are
    null with source `unlabelled` and no version, and meal_eligible is null. T-9/ref (delivered) is filled, so the
    test is not vacuous."""
    url, _, _, _ = loaded
    assert "meal_eligible" in _columns(url, schema, table), f"{schema}.{table} has no meal_eligible column"
    cols = ["source", "meal_eligible", *[f"{f}{s}" for f in PRACTICALITY for s in ("", "_source", "_version")]]
    got = _rows(url, schema, table, cols, [NOT_DELIVERED, "T-9/ref"])
    want_t10 = {"source": "catalog", "meal_eligible": None}
    for f in PRACTICALITY:
        want_t10.update({f: None, f"{f}_source": "unlabelled", f"{f}_version": None})
    assert got[NOT_DELIVERED] == want_t10
    assert got["T-9/ref"]["make_time_min_source"] == "relabel"
    assert got["T-9/ref"]["home_make_difficulty"] == 0, "a difficulty of 0 is a value, not null"


# ------------------------------------------------------------------------------- AC-11-43 [safety]


def test_dietary_data_is_byte_identical_before_and_after_the_load(loaded):
    """AC-11-43 [safety]: carrying meal_eligible and the practicality fields into the app changes no dietary status,
    allergen status, composition row or hidden-risk value of any existing dish, in the raw, mart and app tables."""
    _, ids, before, after = loaded
    assert all(before[t] for t in ("public.dish_dietary", "public.dish_ingredients", "marts.dish_dietary")), \
        "nothing to compare: the fixture catalog has no dietary rows"
    assert len(before["public.dish_dietary"]) == 13 * len(ids)
    for table in before:
        assert after[table] == before[table], f"{table}: dietary data changed by the load"


def test_practicality_and_meal_eligible_reach_no_dietary_table(loaded):
    """AC-11-43 [safety]: the new fields are ranking and split inputs only: no dietary or ingredient table or view
    has a meal_eligible or practicality column."""
    url, _, _, _ = loaded
    with psycopg.connect(url) as c:
        hits = c.execute(
            "select table_schema || '.' || table_name || '.' || column_name from information_schema.columns "
            "where table_schema not in ('pg_catalog', 'information_schema') "
            "and (table_name like '%%dietary%%' or table_name like '%%ingredient%%') "
            "and (column_name = 'meal_eligible' or column_name like 'make\\_time%%' "
            "or column_name like 'home\\_make%%' or column_name like 'eat\\_out%%' "
            "or column_name in ('needs_advance_prep', 'special_equipment'))").fetchall()
    assert hits == []


# ------------------------------------------------------------------------------- round 2: AC-11-42


def _prep_rows(url: str, schema: str, table: str, dish_ids: list[str]) -> dict[str, dict]:
    """needs_advance_prep and special_equipment (as a JSON list, whether the column is an array or jsonb)."""
    with psycopg.connect(url) as c:
        rows = c.execute(sql.SQL(
            "select dish_id, needs_advance_prep, to_jsonb(special_equipment) from {} where dish_id = any(%s)").format(
                sql.Identifier(schema, table)), (dish_ids,)).fetchall()
    return {r[0]: {"needs_advance_prep": r[1], "special_equipment": r[2]} for r in rows}


def _assert_prep_columns(url: str, schema: str, table: str) -> None:
    cols = _columns(url, schema, table)
    missing = [c for c in PREP if c not in cols]
    assert missing == [], f"{schema}.{table} lacks the columns {missing}"


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_needs_advance_prep_and_special_equipment_columns_exist(loaded, schema, table):
    """AC-11-42 (field table: bool, enum list): the mart and the app table carry both fields, needs_advance_prep as a
    boolean and special_equipment as a list (an array or a jsonb array)."""
    url, _, _, _ = loaded
    _assert_prep_columns(url, schema, table)
    cols = _columns(url, schema, table)
    assert cols["needs_advance_prep"] == "boolean"
    assert cols["special_equipment"] in {"ARRAY", "jsonb"}


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_needs_advance_prep_and_special_equipment_equal_the_delivered_values(loaded, schema, table):
    """AC-11-42, AC-11-50: every delivered dish's needs_advance_prep and special_equipment are the delivered (newest
    rubric) row's values, lists as delivered (["none"] included); T-6/ref keeps its v2.4 values although an older
    v2.3 row with other values was loaded later."""
    url, _, _, _ = loaded
    _assert_prep_columns(url, schema, table)
    delivered = _delivered()
    got = _prep_rows(url, schema, table, sorted(delivered))
    want = {d: {"needs_advance_prep": r["needs_advance_prep"] == "True",
                "special_equipment": json.loads(r["special_equipment"])} for d, r in delivered.items()}
    assert got == want
    assert got["T-6/ref"]["special_equipment"] != json.loads(OLD_T6["special_equipment"])


@pytest.mark.parametrize(("schema", "table"), LAYERS)
def test_a_dish_without_a_relabel_row_has_null_advance_prep_and_equipment(loaded, schema, table):
    """AC-11-16 (never guess): T-10/ref, which this delivery leaves out, has both fields null (not false, not an
    empty list); T-1/ref (delivered, needs_advance_prep true) is filled, so the test is not vacuous."""
    url, _, _, _ = loaded
    _assert_prep_columns(url, schema, table)
    got = _prep_rows(url, schema, table, [NOT_DELIVERED, "T-1/ref"])
    assert got[NOT_DELIVERED] == {"needs_advance_prep": None, "special_equipment": None}
    assert got["T-1/ref"] == {"needs_advance_prep": True, "special_equipment": ["steamer"]}


# ------------------------------------------------------------------------------- AC-12-17: Cook at home non-empty


def _cookable(url: str, hunger: str, limit: int) -> set[str]:
    """Recommendable dishes a profile without rules can be shown at this hunger level (AC-02-05) that can be cooked
    within the level's time limit (AC-12-17)."""
    allowed = "d.meal_eligible" if hunger in ("hungry", "starving") else "d.meal_role = any(%(roles)s)"
    with psycopg.connect(url) as c:
        return {r[0] for r in c.execute(
            f"select d.dish_id from public.dishes d where d.source = 'catalog' and {allowed} "
            "and d.make_time_min <= %(limit)s",
            {"roles": sorted(PECKISH_ROLES), "limit": limit}).fetchall()}


@pytest.mark.parametrize("hunger", ["peckish", "hungry", "starving"])
def test_cook_at_home_is_non_empty_after_the_load(loaded, hunger):
    """AC-12-17 (owner, 2026-12-25; #266 depends on it): after the load, Cook at home is non-empty for a profile with
    cookable dishes. With no rules every `catalog` dish is eligible; at each hunger level the published rows hold
    exactly the dishes the delivered values make cookable (meal_eligible / role and make_time_min within the limit),
    and that set is not empty. relabel_pending dishes never count (AC-11-49)."""
    url, _, _, _ = loaded
    assert "meal_eligible" in _columns(url, "public", "dishes"), "public.dishes has no meal_eligible column"
    limit = _time_limits()[hunger]
    delivered = _delivered()
    want = {d for d, r in delivered.items() if d not in NEW_IDS and int(r["make_time_min"]) <= limit
            and (r["meal_eligible"] == "True" if hunger != "peckish" else r["meal_role"] in PECKISH_ROLES)}
    assert want, f"fixture: no delivered dish is cookable at {hunger} ({limit} min)"
    got = _cookable(url, hunger, limit)
    assert got == want, f"Cook at home at {hunger} ({limit} min) holds {sorted(got)}"
