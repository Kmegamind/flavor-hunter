"""#264: the draft composition of the relabel_pending dishes (AC-11-55 [safety], AC-11-43, AC-11-49).

One throwaway database: the fixture catalog is loaded, built and published (the "before" state); then the synthetic
delivery of draft_scenario.py (134 relabel_pending dishes) is loaded, `dbt build` runs (the new checks run on their
own afterwards, so a failing check fails only its test) and the catalog is published again (the "after" state).

- AC-11-55: `intermediate.int_composition_draft` has exactly one row per relabel_pending dish and none for a catalog
  dish; `flavour_grammar_draft` is the delivered relabel grammar, unchanged; `rating_source = llm_draft`;
  `label_version = relabel-<rubric_version>`; `draft_sha256` is the sha256 of the draft grammar's canonical jsonb
  text; `is_structure_known` follows the dietary models' structure test plus a body item (AC-11-08). Null rate 0
  (CLAUDE.md spec rule 4).
- AC-11-55: `int_dish_ingredients_draft` has the columns of the `dish_ingredients` mart and the rows that derivation
  gives for the draft grammar; `int_dietary_derived_draft` has the columns of `int_dietary_derived` and 13 rows per
  draft dish; a draft naming shrimp paste is `not_compatible` for shellfish; no draft row is permissive [safety].
- AC-11-55: each derivation is one shared macro (no rule copied into a draft model).
- AC-11-55 / AC-11-49 [safety]: nothing draft is published while a dish is relabel_pending: the pending dishes keep
  an empty catalog grammar, no ingredient rows, 13 `unknown` dietary rows and the fixed note; no draft relation or
  draft column exists outside the `intermediate` schema.
- AC-11-43 [safety]: every dish that was `source = catalog` before keeps byte-identical composition, dietary and
  grammar rows (raw, mart and app tables).
- The error-severity dbt tests `assert_composition_draft_complete` and `assert_dietary_draft_never_permissive` exist,
  pass on the clean build and fail on broken copies.

Synthetic fixture data only.
"""

import json
import os
import re
import uuid
from pathlib import Path

import draft_scenario as sc
import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_relabel_catalog_safety import _admin_url, _relabel, _safety_snapshot

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt, target_dir
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

DBT_DIR = Path(__file__).resolve().parents[1] / "dbt"
COMPLETE = "assert_composition_draft_complete"
NEVER_PERMISSIVE = "assert_dietary_draft_never_permissive"
COUNTRY_CHECK = "assert_catalog_dish_has_country"
CHECKS = (COMPLETE, NEVER_PERMISSIVE)
# Run on their own after each build: the country check fails on the fixture's country-less T-6/ref until a side file
# is loaded (test_country_codes.py), which this module does not do.
RUN_ALONE = (*CHECKS, COUNTRY_CHECK)
DRAFT = ("intermediate", "int_composition_draft")
ING_DRAFT = ("intermediate", "int_dish_ingredients_draft")
DIET_DRAFT = ("intermediate", "int_dietary_derived_draft")


def _results() -> dict[str, str]:
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"].split(".")[2]: r["status"] for r in results["results"]}


def _test_nodes() -> dict[str, dict]:
    manifest = json.loads((target_dir() / "manifest.json").read_text(encoding="utf-8"))
    return {n["name"]: n for n in manifest["nodes"].values() if n["resource_type"] == "test"}


def _columns(url: str, schema: str, table: str) -> list[str]:
    with psycopg.connect(url) as c:
        return [r[0] for r in c.execute(
            "select column_name from information_schema.columns where table_schema = %s and table_name = %s "
            "order by ordinal_position", (schema, table)).fetchall()]


def _rows(url: str, query: str, params=()) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(query, params).fetchall()


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    from flavor_pipeline.database import with_dbname

    rl = _relabel()
    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_draft"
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
        assert run_dbt(["build", "--exclude", *RUN_ALONE], url) == 0, "dbt build failed before the relabel load"
        pub.publish(url, gates_exit_code=0)
        with psycopg.connect(url) as c:
            ids = [r[0] for r in c.execute("select dish_id from public.dishes order by dish_id").fetchall()]
        before = _safety_snapshot(url, ids)
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("draft"), edit_dishes=sc.edit_dishes,
                                                    edit_sources=sc.edit_sources))
        assert run_dbt(["build", "--exclude", *RUN_ALONE], url) == 0, "dbt build failed after the relabel load"
        run_dbt(["test", "--select", *CHECKS], url)
        results = _results()
        nodes = _test_nodes()
        pub.publish(url, gates_exit_code=0)
        with psycopg.connect(url) as c:
            pending = [r[0] for r in c.execute(
                "select dish_id from public.dishes where source = 'relabel_pending' order by dish_id").fetchall()]
        yield {"admin": admin, "name": name, "url": url, "ids": ids, "before": before,
               "after": _safety_snapshot(url, ids), "pending": pending, "results": results, "nodes": nodes}
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


@pytest.fixture
def clone(built):
    from flavor_pipeline.database import with_dbname

    name = f"fh_test_{uuid.uuid4().hex[:8]}_draftbroken"
    with psycopg.connect(built["admin"], autocommit=True) as c:
        c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name), sql.Identifier(built["name"])))
    try:
        yield with_dbname(built["admin"], name)
    finally:
        with psycopg.connect(built["admin"], autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


# ------------------------------------------------------------------------------- fixture guard


def test_scenario_has_more_than_100_pending_dishes_and_keeps_the_catalog(built):
    """Guard: the scenario publishes 134 relabel_pending dishes (3 of the fixture, 131 added) and every catalog dish."""
    assert len(built["pending"]) == 3 + len(sc.NEW_ROWS) == 134
    assert not set(built["pending"]) & set(built["ids"])


# ------------------------------------------------------------------------------- AC-11-55: int_composition_draft


def test_composition_draft_columns(built):
    """AC-11-55: the draft model lives in `intermediate` with the named columns."""
    cols = _columns(built["url"], *DRAFT)
    assert cols, "intermediate.int_composition_draft does not exist (AC-11-55)"
    assert {"dish_id", "flavour_grammar_draft", "rating_source", "label_version", "draft_sha256",
            "is_structure_known"} <= set(cols)


def test_one_draft_row_per_pending_dish_and_none_for_catalog_dishes(built):
    """AC-11-55: exactly one row for each relabel_pending dish; a `source = catalog` dish never has a row."""
    got = [r[0] for r in _rows(built["url"], "select dish_id from intermediate.int_composition_draft order by 1")]
    assert sorted(got) == sorted(built["pending"])
    assert len(got) == len(set(got))
    assert not set(got) & set(built["ids"])


# drafts an expansion rule changes (AC-11-55): T-L1/shrimp names "wheat noodles"; T-9/alt names "hand-pulled noodles",
# which the 1.1.0 `noodle` rule expands (#355)
EXPANDED = {sc.LABEL_HIT, "T-9/alt"}


def test_draft_grammar_is_the_delivered_relabel_grammar_unchanged(built):
    """AC-11-55, AC-11-43: when no expansion rule matches, `flavour_grammar_draft` is the dish's relabel grammar,
    copied unchanged (no LLM, no guess), and equals `flavour_grammar_relabel` in dim_dish. (Rewritten 2026-12-27:
    T-L1/shrimp names wheat noodles and is expanded; test_composition_draft_review.py covers the expansion.)"""
    rows = dict(_rows(built["url"], "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft"))
    for dish_id in (sc.SHRIMP_PASTE, sc.FISH_SAUCE, "T-7/egg", sc.NO_BODY, sc.OYSTER_SAUCE):
        assert rows[dish_id] == sc.delivered_grammar(dish_id), dish_id
    relabel = dict(_rows(built["url"], "select dish_id, flavour_grammar_relabel from marts.dim_dish "
                                       "where source = 'relabel_pending'"))
    assert {d: rows[d] for d in relabel if d not in EXPANDED} == {d: g for d, g in relabel.items()
                                                                   if d not in EXPANDED}
    expanded_body = [i["ingredient"] for i in rows[sc.LABEL_HIT]["body"]]
    assert "wheat noodles" in expanded_body and "wheat" in expanded_body, expanded_body
    noodle_body = [i["ingredient"] for i in rows["T-9/alt"]["body"]]
    assert "chicken and hand-pulled noodles" in noodle_body and "wheat" in noodle_body, noodle_body  # #355


def test_draft_provenance_columns(built):
    """AC-11-55: rating_source = llm_draft (the relabel was written by LLM labellers, AC-11-47) and label_version =
    relabel-<rubric_version> (every scenario pending row is v2.4)."""
    rows = _rows(built["url"], "select dish_id, rating_source, label_version from intermediate.int_composition_draft")
    assert rows
    assert {(r[1], r[2]) for r in rows} == {("llm_draft", "relabel-v2.4")}


def test_draft_sha256_is_the_sha256_of_the_canonical_jsonb_text(built):
    """AC-11-55: draft_sha256 = sha256 of the draft grammar's canonical jsonb text (Postgres jsonb::text)."""
    bad = _rows(built["url"], """
        select dish_id from intermediate.int_composition_draft
        where draft_sha256 is distinct from
              encode(sha256(convert_to(flavour_grammar_draft::jsonb::text, 'UTF8')), 'hex')
    """)
    assert bad == []


def test_is_structure_known(built):
    """AC-11-55: the dietary models' structure test plus at least one body item (AC-11-08): false for the draft with
    no body item, true for a normal draft."""
    rows = dict(_rows(built["url"], "select dish_id, is_structure_known from intermediate.int_composition_draft"))
    assert rows[sc.NO_BODY] is False
    assert rows[sc.PLAIN] is True and rows[sc.SHRIMP_PASTE] is True


def test_composition_draft_null_rate_is_zero(built):
    """AC-11-55, CLAUDE.md spec rule 4: no column of int_composition_draft is null on any row."""
    cols = _columns(built["url"], *DRAFT)
    assert cols
    with psycopg.connect(built["url"]) as c:
        for col in cols:
            n = c.execute(sql.SQL("select count(*) from intermediate.int_composition_draft where {} is null").format(
                sql.Identifier(col))).fetchone()[0]
            assert n == 0, f"{col}: {n} null values"


# ------------------------------------------------------------------------------- AC-11-55: draft ingredients


def test_draft_ingredients_have_the_columns_of_the_dish_ingredients_mart(built):
    """AC-11-55: int_dish_ingredients_draft has the same columns as the dish_ingredients mart."""
    draft_cols = _columns(built["url"], *ING_DRAFT)
    assert draft_cols, "intermediate.int_dish_ingredients_draft does not exist (AC-11-55)"
    assert set(draft_cols) == set(_columns(built["url"], "marts", "dish_ingredients"))


def test_draft_ingredient_rows_equal_the_dish_ingredients_derivation(built):
    """AC-11-55: the draft ingredient rows are what the dish_ingredients derivation gives for the draft grammar."""
    got = set(_rows(built["url"], "select dish_id, tier, position::int, ingredient, is_optional "
                                  "from intermediate.int_dish_ingredients_draft"))
    for dish_id in (sc.SHRIMP_PASTE, sc.FISH_SAUCE, sc.NO_BODY, sc.PLAIN):
        assert {r for r in got if r[0] == dish_id} == sc.expected_ingredient_rows(dish_id), dish_id
    assert not {r[0] for r in got} & set(built["ids"]), "a catalog dish has draft ingredient rows"


# ------------------------------------------------------------------------------- AC-11-55: draft dietary [safety]


def test_draft_dietary_has_the_columns_of_int_dietary_derived(built):
    cols = _columns(built["url"], *DIET_DRAFT)
    assert cols, "intermediate.int_dietary_derived_draft does not exist (AC-11-55)"
    assert set(cols) == set(_columns(built["url"], "intermediate", "int_dietary_derived"))


def test_draft_dietary_has_13_rows_per_draft_dish(built):
    """AC-11-55: 13 rows per draft dish, one per rule, each with a status."""
    rows = _rows(built["url"], "select dish_id, rule, status from intermediate.int_dietary_derived_draft")
    by_dish: dict[str, set[str]] = {}
    for d, rule, status in rows:
        assert status is not None
        by_dish.setdefault(d, set()).add(rule)
    assert sorted(by_dish) == sorted(built["pending"])
    assert {d: r for d, r in by_dish.items() if r != set(sc.RULES)} == {}
    assert len(rows) == 13 * len(built["pending"])


def test_draft_dietary_is_never_permissive(built):
    """AC-11-55 [safety] (coordinator default Q1): a draft dish has no catalog label and no LLM label, so its draft
    statuses are only unknown or not_compatible."""
    rows = _rows(built["url"], "select dish_id, rule, status::text from intermediate.int_dietary_derived_draft")
    assert rows
    assert {r[2] for r in rows} <= {"unknown", "not_compatible"}


def test_shrimp_paste_draft_is_not_compatible_for_shellfish(built):
    """AC-11-55, AC-11-13: a required draft ingredient matching shellfish (shrimp paste, a hidden form) sets shellfish
    not_compatible in the draft; oyster sauce does too."""
    rows = dict(((r[0], r[1]), r[2]) for r in _rows(
        built["url"], "select dish_id, rule, status::text from intermediate.int_dietary_derived_draft"))
    assert rows[(sc.SHRIMP_PASTE, "shellfish_free")] == "not_compatible"
    assert rows[(sc.OYSTER_SAUCE, "shellfish_free")] == "not_compatible"
    assert rows[("T-7/egg", "egg_free")] == "not_compatible"
    assert rows[(sc.PLAIN, "shellfish_free")] == "unknown"


def test_draft_dietary_does_not_touch_catalog_dishes(built):
    rows = _rows(built["url"], "select distinct dish_id from intermediate.int_dietary_derived_draft")
    assert not {r[0] for r in rows} & set(built["ids"])


# ------------------------------------------------------------------------------- AC-11-55: one derivation, shared


MACRO_CALL = re.compile(r"\{\{-?\s*([a-z_][a-z0-9_]*)\s*\(")


def _macros_defined() -> set[str]:
    names = set()
    for p in (DBT_DIR / "macros").rglob("*.sql"):
        names |= set(re.findall(r"\{%-?\s*macro\s+([a-z_][a-z0-9_]*)", p.read_text(encoding="utf-8")))
    return names


def _model(name: str) -> str:
    found = list((DBT_DIR / "models").rglob(f"{name}.sql"))
    assert found, f"model {name}.sql not found"
    return found[0].read_text(encoding="utf-8")


@pytest.mark.parametrize(("catalog_model", "draft_model"), [
    ("dish_ingredients", "int_dish_ingredients_draft"),
    ("int_dietary_derived", "int_dietary_derived_draft"),
])
def test_draft_model_and_catalog_model_share_one_macro(catalog_model, draft_model):
    """AC-11-55: each derivation exists once, as a shared dbt macro used by both the catalog model and its draft model
    (the formatting macros lexicon_norm and blank_to_null do not count)."""
    defined = _macros_defined() - {"lexicon_norm", "blank_to_null"}
    shared = set(MACRO_CALL.findall(_model(catalog_model))) & set(MACRO_CALL.findall(_model(draft_model))) & defined
    assert shared, f"{catalog_model} and {draft_model} call no shared derivation macro"


@pytest.mark.parametrize("draft_model", ["int_dish_ingredients_draft", "int_dietary_derived_draft"])
def test_draft_model_copies_no_rule(draft_model):
    """AC-11-55: no rule is copied into a draft model: it does not walk the grammar itself and sets no status."""
    text = _model(draft_model)
    assert "jsonb_array_elements" not in text
    assert "'not_compatible'" not in text and "'compatible'" not in text


# ------------------------------------------------------------------------------- AC-11-55 / AC-11-49 [safety]


def test_nothing_draft_is_published_while_pending(built):
    """AC-11-55, AC-11-49 [safety]: every pending dish keeps an empty catalog grammar, no ingredient row and 13 rules,
    all `unknown`, in the marts and the app tables, and its fixed note."""
    url, pending = built["url"], built["pending"]
    for schema in ("marts", "public"):
        assert _rows(url, sql.SQL("select dish_id from {} where dish_id = any(%s)").format(
            sql.Identifier(schema, "dish_ingredients")).as_string(), (pending,)) == [], schema
        statuses = _rows(url, sql.SQL(
            "select status::text, count(*) from {} where dish_id = any(%s) group by 1").format(
            sql.Identifier(schema, "dish_dietary")).as_string(), (pending,))
        assert dict(statuses) == {"unknown": 13 * len(pending)}, schema
    for schema, table in (("marts", "dim_dish"), ("public", "dishes")):
        rows = _rows(url, sql.SQL("select dish_id, flavour_grammar, hidden_ingredient_risks, source from {} "
                                  "where dish_id = any(%s)").format(sql.Identifier(schema, table)).as_string(),
                     (pending,))
        assert len(rows) == len(pending)
        for dish_id, grammar, note, source in rows:
            assert grammar == {"base": [], "body": [], "accent": []}, (schema, dish_id)
            assert note == sc.PENDING_NOTE, (schema, dish_id)
            assert source == "relabel_pending", (schema, dish_id)


def test_draft_relations_and_columns_live_only_in_intermediate(built):
    """AC-11-55: no relation named *_draft and no draft column outside the `intermediate` schema. The only raw
    exception is `raw.composition_draft_approvals`, the owner's passed spot check that AC-11-56 requires; draft
    columns are excepted in raw (the relabel input lives there)."""
    rels = _rows(built["url"], """
        select table_schema || '.' || table_name from information_schema.tables
        where table_name like '%%composition_draft%%' or table_name like '%%ingredients_draft%%'
           or table_name like '%%dietary_derived_draft%%'""")
    outside = [r[0] for r in rels
               if r[0].split(".")[0] != "intermediate" and r[0] != "raw.composition_draft_approvals"]
    assert outside == [], rels
    assert any(r[0] == "intermediate.int_composition_draft" for r in rels)
    cols = _rows(built["url"], """
        select table_schema || '.' || table_name || '.' || column_name from information_schema.columns
        where column_name in ('flavour_grammar_draft', 'draft_sha256')
          and table_schema not in ('intermediate', 'raw')""")
    assert cols == []


def test_catalog_dishes_are_byte_identical_with_the_draft_models(built):
    """AC-11-43, AC-11-55 [safety]: every dish that was `source = catalog` keeps byte-identical composition, dietary
    and grammar rows in raw, mart and app tables after the draft models are built."""
    before, after = built["before"], built["after"]
    assert before["public.dish_dietary"] and before["public.dish_ingredients"]
    for table in before:
        assert after[table] == before[table], f"{table}: catalog rows changed by the draft build"


# ------------------------------------------------------------------------------- the two error checks


def test_both_checks_are_error_severity_dbt_tests(built):
    nodes = built["nodes"]
    assert [t for t in CHECKS if t not in nodes] == [], "dbt tests not found"
    assert {t: nodes[t]["config"]["severity"].lower() for t in CHECKS} == {t: "error" for t in CHECKS}


def test_both_checks_pass_on_the_clean_build(built):
    assert {t: built["results"].get(t, "did not run") for t in CHECKS} == {t: "pass" for t in CHECKS}


BROKEN = {
    "draft_row_missing": (COMPLETE, [f"delete from intermediate.int_composition_draft where dish_id = '{sc.PLAIN}'"]),
    "draft_sha_null": (COMPLETE, [
        f"update intermediate.int_composition_draft set draft_sha256 = null where dish_id = '{sc.PLAIN}'"]),
    "draft_grammar_null": (COMPLETE, [
        f"update intermediate.int_composition_draft set flavour_grammar_draft = null where dish_id = '{sc.PLAIN}'"]),
    "draft_row_for_catalog_dish": (COMPLETE, [
        "insert into intermediate.int_composition_draft select (jsonb_populate_record("
        "null::intermediate.int_composition_draft, to_jsonb(t) || '{\"dish_id\": \"T-1/ref\"}'::jsonb)).* "
        f"from intermediate.int_composition_draft as t where t.dish_id = '{sc.PLAIN}'"]),
    "draft_compatible": (NEVER_PERMISSIVE, [
        "update intermediate.int_dietary_derived_draft set status = 'compatible' "
        f"where dish_id = '{sc.PLAIN}' and rule = 'vegan'"]),
    "draft_omit_on_request": (NEVER_PERMISSIVE, [
        "update intermediate.int_dietary_derived_draft set status = 'omit_on_request' "
        f"where dish_id = '{sc.PLAIN}' and rule = 'dairy_free'"]),
    "draft_variant_only": (NEVER_PERMISSIVE, [
        "update intermediate.int_dietary_derived_draft set status = 'variant_only' "
        f"where dish_id = '{sc.PLAIN}' and rule = 'gluten_free'"]),
    "draft_rule_missing": (NEVER_PERMISSIVE, [
        f"delete from intermediate.int_dietary_derived_draft where dish_id = '{sc.PLAIN}' and rule = 'egg_free'"]),
    "draft_status_null": (NEVER_PERMISSIVE, [
        "update intermediate.int_dietary_derived_draft set status = null "
        f"where dish_id = '{sc.PLAIN}' and rule = 'soy_free'"]),
}


@pytest.mark.parametrize("case", sorted(BROKEN))
def test_check_fails_on_a_broken_copy(clone, case):
    """AC-11-55: each error check fails (dbt test exits non-zero) on a copy of the clean build that breaks its rule."""
    check, statements = BROKEN[case]
    with psycopg.connect(clone, autocommit=True) as c:
        for stmt in statements:
            assert c.execute(stmt).rowcount > 0, f"{case}: statement changed no row: {stmt}"
    code = run_dbt(["test", "--select", check], clone)
    assert _results().get(check, "did not run") == "fail"
    assert code != 0
