"""#258: error-severity dbt tests on the loaded relabel catalog (AC-11-42, AC-11-44).

The staging fixtures and the relabel fixture are loaded into one throwaway database and `dbt build` runs once; that
build must pass, and every test in pipeline/dbt/tests/relabel/ must run and pass on it. Then each file in
fixtures/broken_relabel/ runs on its own copy of that database: the raw relabel tables are loosened first (their
constraints, `not null` and enum types are dropped, so the broken value can be written even where the migration
would refuse it: the dbt gate must hold on its own), the file breaks one thing, the relabel staging models are
rebuilt and the tests the file names are run (`-- fails:` must fail and stop the run, `-- passes:` must pass).

The dbt tests read the staging models `stg_relabel__dishes` and `stg_relabel__flavour_sources` (columns named as
in the delivered CSVs, typed). Until those models exist dbt skips the tests with a warning, so these tests fail on
"did not run" rather than breaking the rest of the dbt project.

Round 6 (AC-11-51, spec-r3 and its amendment 522ab2c): the label-composition check is a warn-severity singular dbt
test, `pipeline/dbt/tests/relabel_warn/assert_relabel_label_names_absent_term.sql` (its own folder: every test in
tests/relabel/ is error severity, and tests/warn/ holds one test per dq_summary warn check). One row per listed dish
and matched term, with at least a `dish_id` column, the label and the matched (normalised) lexicon term. It passes on
the clean fixture. On a scenario database (a copy of the clean build, see `label_check`) it lists exactly the
delivered `source = catalog` dishes whose delivered variant_label or `<variant>` id part names a lexicon term that
their catalog composition lacks, and `dbt build` still exits 0.
"""

import json
import os
import re
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import make_relabel_delivery
from psycopg import sql

from flavor_pipeline import cli
from flavor_pipeline.dbt import DBT_DIR, run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

HERE = Path(__file__).parent
STAGING_FIXTURES = HERE / "fixtures" / "staging"
BROKEN = HERE / "fixtures" / "broken_relabel"
CASES = sorted(BROKEN.glob("*.sql"))
RELABEL_TESTS_DIR = DBT_DIR / "tests" / "relabel"
RELABEL_TESTS = sorted(p.stem for p in RELABEL_TESTS_DIR.glob("*.sql"))
STAGING_MODELS = ["stg_relabel__dishes", "stg_relabel__flavour_sources"]
RAW_TABLES = ["relabel_dishes", "relabel_flavour_sources"]
# AC-11-51: the warn-severity label-composition check (round 6)
LABEL_CHECK = "assert_relabel_label_names_absent_term"
LABEL_CHECK_FILE = DBT_DIR / "tests" / "relabel_warn" / f"{LABEL_CHECK}.sql"
ROW_CHANGE = re.compile(r"^\s*(insert|update|delete)\b", re.IGNORECASE)


def _expectations(path: Path) -> dict[str, str]:
    status = {"fails": "fail", "errors": "error", "passes": "pass"}
    text = path.read_text(encoding="utf-8")
    return {t: status[k] for k, t in re.findall(r"^-- (fails|errors|passes): (\S+)$", text, re.M)}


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


def _relabel():
    try:
        from flavor_pipeline import relabel
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.relabel (the #258 load step) does not exist yet: {e}")
    return relabel


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    """(admin url, database with the fixture catalog + relabel fixture loaded and `dbt build` run, exit code,
    results, manifest nodes)."""
    from flavor_pipeline.database import with_dbname

    rl = _relabel()  # first, so a missing load step fails fast instead of after a dbt build
    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_relabel"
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
        code = run_dbt(["build"], url)
        manifest = json.loads((DBT_DIR / "target" / "manifest.json").read_text(encoding="utf-8"))
        yield admin, name, code, _results(), manifest["nodes"]
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _loosen(conn: psycopg.Connection) -> None:
    """Drop what would stop a broken value from being written to the raw relabel tables: views on them (dbt
    rebuilds the staging models), every constraint, `not null`, and user-defined (enum) column types."""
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
    assert code == 0, "the clean relabel fixture build must pass before broken rows can prove anything"
    name = f"fh_test_{uuid.uuid4().hex[:8]}_rlbroken"
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name), sql.Identifier(template)))
    try:
        yield with_dbname(admin, name)
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def test_relabel_tests_exist_for_every_check_in_the_issue():
    """The checks #258 names, one dbt test each (enum, range, consistency, salty confidence, common version)."""
    assert set(RELABEL_TESTS) >= {
        "assert_relabel_pattern_in_enum", "assert_relabel_carrier_in_enum", "assert_relabel_crisp_element_in_enum",
        "assert_relabel_main_ingredient_in_enum", "assert_relabel_eat_format_in_enum",
        "assert_relabel_funk_type_in_enum", "assert_relabel_dims_in_range_and_on_grid",
        "assert_relabel_scales_in_range", "assert_relabel_carrier_matches_sauce_scales",
        "assert_relabel_crisp_strength_matches_element", "assert_relabel_numbing_matches_source",
        "assert_relabel_funky_savoury_needs_funky_ferment", "assert_relabel_porridge_needs_thick_sauce",
        "assert_relabel_sweet_salty_needs_sweet", "assert_relabel_salty_conf_is_l",
        "assert_relabel_one_common_version_per_concept", "assert_relabel_rows_fully_labelled",
        "assert_relabel_rubric_version_accepted", "assert_relabel_dish_and_sources_same_rubric_version"}


def test_consistency_thresholds_match_the_frozen_field_table():
    """AC-11-42: the numbers in the dbt checks are the ones the field table records (rubric v2.4 C1-C4, C6, owner
    decision 2026-12-24), including the four dry carriers. A change to one side without the other fails here."""
    from flavor_pipeline.database import REPO_ROOT

    doc = (REPO_ROOT / "docs" / "features" / "11-data-model.md").read_text(encoding="utf-8")
    carrier_row = next(line for line in doc.splitlines() if line.startswith("| carrier |"))
    crisp_row = next(line for line in doc.splitlines() if line.startswith("| crisp_strength |"))
    numbing_row = next(line for line in doc.splitlines() if line.startswith("| numbing |"))
    for phrase in ("broth needs sauce_amount ≥ 0.85", "thick_sauce needs sauce_thickness ≥ 0.5",
                   "(dry_stirfry, rice_cooked_dry, dry_grill_roast, fried_dry) needs sauce_amount ≤ 0.35",
                   "porridge needs sauce_thickness ≥ 0.5"):
        assert phrase in carrier_row, phrase
    assert "crisp_element `none` exactly when crisp_strength is 0" in crisp_row
    assert "numbing > 0 needs the `numbing` flavour source > 0" in numbing_row
    assert "source ≥ 0.3 needs numbing > 0" in numbing_row

    def body(name):
        return " ".join((RELABEL_TESTS_DIR / f"{name}.sql").read_text(encoding="utf-8").split())

    carrier = body("assert_relabel_carrier_matches_sauce_scales")
    assert "carrier::text = 'broth' and sauce_amount::numeric < 0.85" in carrier
    assert "carrier::text = 'thick_sauce' and sauce_thickness::numeric < 0.5" in carrier
    assert ("carrier::text in ('dry_stirfry', 'rice_cooked_dry', 'dry_grill_roast', 'fried_dry') "
            "and sauce_amount::numeric > 0.35") in carrier
    assert "carrier::text = 'porridge' and sauce_thickness::numeric < 0.5" in body(
        "assert_relabel_porridge_needs_thick_sauce")
    assert "(crisp_element::text = 'none') <> (crisp_strength::numeric = 0)" in body(
        "assert_relabel_crisp_strength_matches_element")
    numbing = body("assert_relabel_numbing_matches_source")
    assert "d.numbing::numeric > 0 and coalesce(s.numbing::numeric, 0) = 0" in numbing
    assert "d.numbing::numeric = 0 and s.numbing::numeric >= 0.3" in numbing


def test_clean_relabel_fixture_builds_and_passes_every_relabel_test(built):
    """AC-11-42: the whole project builds on the fixture catalog plus the relabel fixture, and every relabel test
    ran and passed (the fixture sits exactly on the consistency limits, so no test is stricter than its rule)."""
    _, _, code, results, _ = built
    assert {t: results.get(t, "did not run") for t in RELABEL_TESTS} == {t: "pass" for t in RELABEL_TESTS}
    assert code == 0
    assert {m: results.get(m, "did not run") for m in STAGING_MODELS} == {m: "success" for m in STAGING_MODELS}


def test_every_relabel_test_is_error_severity_and_has_a_broken_fixture(built):
    """AC-11-42: a check that only warns would not stop the run, and a check no fixture breaks is unproven."""
    _, _, _, _, nodes = built
    tests = {n["name"]: n for n in nodes.values()
             if n["resource_type"] == "test" and n["original_file_path"].startswith("tests/relabel/")}
    assert sorted(tests) == RELABEL_TESTS
    assert {t: n["config"]["severity"].lower() for t, n in tests.items()} == {t: "error" for t in tests}
    assert {t: n["config"]["enabled"] for t, n in tests.items()} == {t: True for t in tests}
    broken = {t for p in CASES for t, s in _expectations(p).items() if s != "pass"}
    assert set(RELABEL_TESTS) <= broken


@pytest.mark.parametrize("case", CASES, ids=[p.stem for p in CASES])
def test_broken_relabel_fixture(clone, case):
    expected = _expectations(case)
    assert expected, f"{case.name} names no test"
    assert set(expected) <= set(RELABEL_TESTS), f"{case.name} names a test that is not in tests/relabel/"
    with psycopg.connect(clone, autocommit=True) as c:
        _loosen(c)
        for stmt in _statements(case):
            cur = c.execute(stmt)
            if ROW_CHANGE.match(stmt):
                assert cur.rowcount > 0, f"{case.name}: statement changed no row: {stmt[:80]}"
    code = cli.main(["dbt", "--database-url", clone, "build", "--select", *STAGING_MODELS, *expected,
                     "--indirect-selection", "cautious"])
    results = _results()
    assert {t: results.get(t) for t in expected} == expected
    assert (code != 0) == any(s != "pass" for s in expected.values())


def test_a_later_dishes_file_without_its_sources_row_stops_the_run(clone, tmp_path):
    """AC-11-50 (review-correctness 2): the fixture has T-1/ref as v2.3 in both files. A later delivery holds T-1/ref
    as v2.4 in the dishes file, and its sources file lacks T-1/ref. The catalog would combine v2.4 dims with v2.3
    flavour sources; the error-severity check stops the run instead."""
    import csv

    from conftest import RELABEL_DISHES, RELABEL_FIXTURE

    rl = _relabel()
    with (RELABEL_FIXTURE / RELABEL_DISHES).open(newline="", encoding="utf-8") as f:
        assert {r["dish_id"]: r["rubric_version"] for r in csv.DictReader(f)}["T-1/ref"] == "v2.3"

    def t1_as_v24(header, rows):
        rows = [r for r in rows if r["dish_id"] == "T-1/ref"]
        rows[0].update(rubric_version="v2.4", run_id="fixture-run-later")
        return header, rows

    def t2_only(header, rows):
        return header, [r for r in rows if r["dish_id"] == "T-2/ref"]

    rl.load_relabel(clone, *make_relabel_delivery(tmp_path, edit_dishes=t1_as_v24, edit_sources=t2_only))
    test = "assert_relabel_dish_and_sources_same_rubric_version"
    code = cli.main(["dbt", "--database-url", clone, "build", "--select", *STAGING_MODELS, test,
                     "--indirect-selection", "cautious"])
    assert _results().get(test) == "fail"
    assert code != 0


# ------------------------------------------------------------------------------- round 6: AC-11-51 label check

# The scenario (synthetic, on a copy of the clean build). Every catalog dish of the staging fixture has the catalog
# grammar body `rice` only, so a label naming a lexicon term names a term its composition lacks, unless the scenario
# adds that term to the catalog grammar (T-12/ref: cilantro, a skip synonym with no dietary rule, so the dietary
# gates stay green on the scenario).
T13 = "T-13/prawn"  # a catalog dish (added to raw.catalog_dishes) whose <variant> id part is a lexicon term
T13_NAME = "Test noodle plate"
SCENARIO_LABELS = {
    "T-2/ref": "with shrimps",  # listed: shrimp (plural form); its RELABEL grammar names shrimp, which never counts
    "T-3/ref": "Sichuan pepper",  # listed: sichuan pepper (a numbing term)
    "T-8/ref": "cilantro",  # listed: cilantro (a skip synonym)
    "T-6/ref": "oyster mushroom",  # not listed: an exception of the shellfish rule, so `oyster` does not count
    "T-12/ref": "fresh cilantro",  # not listed: cilantro is in its catalog grammar
    "T-N1/ref": "shrimp",  # not listed: relabel_pending (checked in #264, amendment 522ab2c)
}
EXPECTED_LISTED = {"T-2/ref": "shrimp", "T-3/ref": "sichuan pepper", "T-8/ref": "cilantro", T13: "prawn"}
T12_GRAMMAR = {"base": [], "body": [{"ingredient": "rice", "prominence": 0.5, "drives": []},
                                    {"ingredient": "cilantro", "prominence": 0.4, "drives": []}], "accent": []}


def _scenario_dishes(header, rows):
    by_id = {r["dish_id"]: r for r in rows}
    for dish_id, label in SCENARIO_LABELS.items():
        by_id[dish_id]["variant_label"] = label
    grammar = json.loads(by_id["T-2/ref"]["flavour_grammar"])
    grammar.setdefault("body", []).append({"ingredient": "shrimp", "prominence": 0.3, "drives": ["umami"]})
    by_id["T-2/ref"]["flavour_grammar"] = json.dumps(grammar)
    rows.append(dict(by_id["T-9/ref"], dish_id=T13, concept_id="T-13", canonical_name=T13_NAME, variant_label="",
                     version_note=""))
    return header, rows


def _scenario_sources(header, rows):
    rows.append(dict(next(r for r in rows if r["dish_id"] == "T-9/ref"), dish_id=T13))
    return header, rows


def _result_entries() -> dict[str, dict]:
    results = json.loads((DBT_DIR / "target" / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"].split(".")[2]: r for r in results["results"]}


@pytest.fixture(scope="module")
def label_check(built, tmp_path_factory):
    """A copy of the clean build with the scenario: T-12/ref's catalog grammar names cilantro, a catalog dish
    T-13/prawn (a copy of T-9/ref), the scenario labels delivered, then a full `dbt build`.
    Returns (exit code, the label check's run result, rows the check's compiled SQL returns as dicts)."""
    from flavor_pipeline.database import with_dbname
    from flavor_pipeline.normalize import key, norm

    admin, template, code, _, _ = built
    assert code == 0, "the clean relabel fixture build must pass before the scenario can prove anything"
    rl = _relabel()
    name = f"fh_test_{uuid.uuid4().hex[:8]}_rllabel"
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name), sql.Identifier(template)))
    try:
        url = with_dbname(admin, name)
        from psycopg.types.json import Jsonb

        with psycopg.connect(url) as c:
            assert c.execute("update raw.catalog_dishes set flavour_grammar = %s where dish_id = 'T-12/ref'",
                             (json.dumps(T12_GRAMMAR),)).rowcount == 1
            assert c.execute(
                "insert into raw.catalog_dishes select (jsonb_populate_record(null::raw.catalog_dishes, "
                "to_jsonb(c) || %s)).* from raw.catalog_dishes c where dish_id = 'T-9/ref'",
                (Jsonb({"dish_id": T13, "concept_id": "T-13", "canonical_name": T13_NAME, "name_norm": norm(T13_NAME),
                        "name_key": key(T13_NAME), "variant_label": ""}),)).rowcount == 1
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel_label"),
                                                    edit_dishes=_scenario_dishes, edit_sources=_scenario_sources))
        scenario_code = run_dbt(["build"], url)
        result = _result_entries().get(LABEL_CHECK)
        rows: list[dict] = []
        if result is not None and result.get("compiled_code"):
            with psycopg.connect(url) as c:
                cur = c.execute(result["compiled_code"])
                cols = [d.name for d in cur.description]
                rows = [dict(zip(cols, r, strict=True)) for r in cur.fetchall()]
        yield scenario_code, result, rows
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def test_label_check_file_reads_the_lexicon_and_no_relabel_grammar():
    """AC-11-51: the check exists where the implementer was told to put it, takes its terms from
    raw.ingredient_lexicon matched with the lexicon_norm macro (like int_dietary_ingredient_hits), never reads the
    relabel grammar (display only, AC-11-43) and only selects (it writes nothing)."""
    assert LABEL_CHECK_FILE.is_file(), f"the AC-11-51 warn check {LABEL_CHECK_FILE.relative_to(DBT_DIR)} is missing"
    text = LABEL_CHECK_FILE.read_text(encoding="utf-8")
    code = "\n".join(line.split("--")[0] for line in text.splitlines())
    assert re.search(r"source\(\s*'raw'\s*,\s*'ingredient_lexicon'\s*\)", code), "terms must come from the lexicon"
    assert "lexicon_norm(" in code, "labels must be matched with the lexicon_norm macro"
    assert "flavour_grammar_relabel" not in code, "the relabel grammar is display only (AC-11-43)"
    assert not re.search(r"\b(insert|update|delete|truncate|alter|drop|create)\b", code, re.I), \
        "the check must only select"


def test_label_check_is_warn_severity(built):
    """AC-11-51: the check warns and never stops the dbt build."""
    _, _, _, _, nodes = built
    tests = {n["name"]: n for n in nodes.values() if n["resource_type"] == "test"}
    assert LABEL_CHECK in tests, f"dbt has no test {LABEL_CHECK}"
    assert tests[LABEL_CHECK]["config"]["severity"].lower() == "warn"
    assert tests[LABEL_CHECK]["config"]["enabled"] is True


def test_label_check_lists_nothing_on_the_clean_fixture(built):
    """AC-11-51: on the clean fixture no delivered catalog label names a term (`anko`, `classic`; `with braised egg`
    is on the relabel_pending version row T-7/egg, which the check skips), so the check runs and passes."""
    _, _, code, results, _ = built
    assert results.get(LABEL_CHECK, "did not run") == "pass"
    assert code == 0


def test_label_check_warns_and_the_build_still_succeeds(label_check):
    """AC-11-51: when the check finds rows its status is `warn` and `dbt build` exits 0."""
    code, result, _ = label_check
    assert result is not None, f"{LABEL_CHECK} did not run in the scenario build"
    assert result["status"] == "warn", result["status"]
    assert (result.get("failures") or 0) > 0
    assert code == 0, "a warn-severity check must never stop the dbt build"


def test_label_check_lists_exactly_the_catalog_dishes_whose_version_name_names_an_absent_term(label_check):
    """AC-11-51: listed are T-2/ref (`with shrimps`; shrimp only in its relabel grammar, which is not composition),
    T-3/ref (`Sichuan pepper`, a numbing term), T-8/ref (`cilantro`, a skip synonym) and T-13/prawn (the `<variant>`
    part of its id). Not listed: T-12/ref (`fresh cilantro`: cilantro is in its catalog grammar), T-6/ref
    (`oyster mushroom` is an exception), T-N1/ref and T-7/egg (relabel_pending), T-9/ref and the other unchanged
    dishes."""
    _, result, rows = label_check
    assert result is not None, f"{LABEL_CHECK} did not run in the scenario build"
    assert rows and "dish_id" in rows[0], f"the check must return a dish_id column: {rows[:1]}"
    listed = {r["dish_id"] for r in rows}
    assert listed == set(EXPECTED_LISTED), f"listed {sorted(listed)}, expected {sorted(EXPECTED_LISTED)}"
    for dish_id, term in EXPECTED_LISTED.items():
        values = {str(v).strip().lower() for r in rows if r["dish_id"] == dish_id for v in r.values()}
        assert term in values, f"{dish_id}: no row names the matched term {term!r}: {values}"


def test_label_check_shows_the_delivered_label(label_check):
    """AC-11-51: each row carries the label it read, so the owner can review the list (dish id, label, term)."""
    _, _, rows = label_check
    assert rows, f"{LABEL_CHECK} returned no row in the scenario"
    for dish_id in ("T-2/ref", "T-3/ref", "T-8/ref"):
        values = {str(v) for r in rows if r["dish_id"] == dish_id for v in r.values()}
        assert SCENARIO_LABELS[dish_id] in values, f"{dish_id}: the label {SCENARIO_LABELS[dish_id]!r} is not shown"
