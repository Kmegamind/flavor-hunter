"""#26: warn-severity checks, the `dq_summary` mart and the per-rule coverage report (AC-11-10, AC-11-12).

`dq_summary` (marts) has three sections:
  dietary_coverage  per rule, meal role and status: dishes, share of the rule x role; `unknown` for mains highlighted
  warn_check        one row per warn check (AC-11-10): how many items fail and which (never blocks the build)
  row_count         rows per pipeline model now and in the previous run; > 10 % change is the row_count_drift warning
The singular tests in dbt/tests/warn/ read the warn_check rows with severity warn, so `dbt build` still exits 0.
`flavor_pipeline.report` renders the section as Markdown ("Dietary coverage", "Warnings", "Row counts").
"""

import json

import psycopg
import pytest

from flavor_pipeline import dbt as dbt_mod
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate
from flavor_pipeline.report import (
    WARN_CHECKS,
    load_dq_summary,
    render_dq_markdown,
    write_dq_report,
)

RULES = ["vegetarian", "vegan", "gluten_free", "dairy_free", "peanut_free", "tree_nut_free", "sesame_free",
         "fish_free", "pork_free", "halal", "shellfish_free", "egg_free", "soy_free"]
STATUSES = ["not_compatible", "variant_only", "unknown", "omit_on_request", "compatible"]
# dq_summary, everything upstream, and every test whose parents are all selected (incl. tests/warn, tests/dq)
SELECT = ["--select", "+dq_summary", "--indirect-selection", "cautious"]


# ---------------------------------------------------------------- rendering (no database)

def _cov(rule: str, role: str, status: str, n: int, total: int) -> dict:
    return {"section": "dietary_coverage", "check_name": None, "rule": rule, "meal_role": role, "status": status,
            "n": n, "n_total": total, "share": n / total if total else 0.0,
            "is_highlight": status == "unknown" and role == "main", "previous_n": None, "failing_items": [],
            "description": None}


FIXTURE_ROWS = (
    [_cov("shellfish_free", "main", s, n, 10) for s, n in zip(STATUSES, [1, 0, 8, 0, 1], strict=True)]
    + [_cov("shellfish_free", "snack", s, n, 4) for s, n in zip(STATUSES, [0, 0, 1, 0, 3], strict=True)]
    + [_cov("vegetarian", "main", s, n, 10) for s, n in zip(STATUSES, [6, 0, 0, 1, 3], strict=True)]
    + [_cov("vegetarian", "snack", s, n, 4) for s, n in zip(STATUSES, [2, 0, 0, 0, 2], strict=True)]
    + [{"section": "warn_check", "check_name": "dish_without_country", "rule": None, "meal_role": None,
        "status": None, "n": 1, "n_total": 14, "share": 1 / 14, "is_highlight": False, "previous_n": None,
        "failing_items": ["T-6/ref | Plov | no country_code"], "description": "dishes without a country"},
       {"section": "warn_check", "check_name": "value_off_grid", "rule": None, "meal_role": None,
        "status": None, "n": 0, "n_total": 14, "share": 0.0, "is_highlight": False, "previous_n": None,
        "failing_items": [], "description": "value not a multiple of 0.05"},
       {"section": "row_count", "check_name": "dim_dish", "rule": None, "meal_role": None, "status": None,
        "n": 14, "n_total": None, "share": 0.4, "is_highlight": False, "previous_n": 10, "failing_items": [],
        "description": None}]
)


def test_report_renders_the_coverage_table_from_a_fixture():
    md = render_dq_markdown(FIXTURE_ROWS, run_label="fixture")
    assert "## Dietary coverage" in md
    # mains table: one row per rule, each status share; the unknown share for mains is bold
    assert "| shellfish_free | 10 | 10.0% | 0.0% | **80.0%** | 0.0% | 10.0% |" in md
    assert "| vegetarian | 10 | 60.0% | 0.0% | **0.0%** | 10.0% | 30.0% |" in md
    # unknown share per rule and meal role
    assert "| Rule | main | snack |" in md
    assert "| shellfish_free | **80.0%** (8 of 10) | 25.0% (1 of 4) |" in md


def test_report_lists_warnings_and_row_count_drift():
    md = render_dq_markdown(FIXTURE_ROWS, run_label="fixture")
    assert "## Warnings (do not block)" in md
    assert "| dish_without_country | 1 | dishes without a country | T-6/ref \\| Plov \\| no country_code |" in md
    assert "| value_off_grid | 0 | value not a multiple of 0.05 |  |" in md
    assert "## Row counts" in md
    assert "| dim_dish | 14 | 10 | +40.0% | over 10 % |" in md


# ---------------------------------------------------------------- database: dq_summary on the fixture catalog

@pytest.fixture
def fixture_db(test_db, staging_fixtures):
    migrate(test_db)
    load(test_db, staging_fixtures)
    return test_db


def _exec(url: str, q: str, params: tuple = ()) -> None:
    with psycopg.connect(url) as c:
        c.execute(q, params)


def _rows(url: str, q: str, params: tuple = ()) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(q, params).fetchall()


def _build(url: str) -> dict[str, str]:
    assert run_dbt(["build", *SELECT], url) == 0, "dbt build failed (warn checks never block: an error test did)"
    results = json.loads((dbt_mod.target_dir() / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"].split(".")[2]: r["status"] for r in results["results"]}


def _warn(url: str) -> dict[str, tuple[int, list[str]]]:
    return {name: (n, items) for name, n, items in _rows(
        url, "select check_name, n, failing_items from marts.dq_summary where section = 'warn_check'")}


def test_coverage_counts_every_rule_role_and_status_from_dish_dietary(fixture_db):
    """[safety] AC-11-12: per rule and meal role, the count and share of each status equal dish_dietary's."""
    statuses = _build(fixture_db)
    assert statuses["assert_dq_summary_coverage_matches_dish_dietary"] == "pass"
    got = {(r, m, s): (n, t, sh, hl) for r, m, s, n, t, sh, hl in _rows(
        fixture_db, "select rule, meal_role, status, n, n_total, share, is_highlight from marts.dq_summary "
                    "where section = 'dietary_coverage'")}
    expected = {(r, m, s): n for r, m, s, n in _rows(
        fixture_db, "select dd.rule, d.meal_role, dd.status, count(*) from marts.dish_dietary dd "
                    "join marts.dim_dish d using (dish_id) group by 1, 2, 3")}
    roles = {m for _, m in _rows(fixture_db, "select dish_id, meal_role from marts.dim_dish")}
    assert roles == {"main", "dessert", "snack"}
    assert len(got) == len(RULES) * len(roles) * len(STATUSES)  # zero counts are listed too
    for rule in RULES:
        for role in roles:
            total = sum(expected.get((rule, role, s), 0) for s in STATUSES)
            assert total > 0
            for s in STATUSES:
                n, t, share, hl = got[(rule, role, s)]
                assert (n, t) == (expected.get((rule, role, s), 0), total), (rule, role, s)
                assert share == pytest.approx(n / total)
                assert hl == (s == "unknown" and role == "main")
    # shellfish, egg and soy are not labelled yet: every main is unknown for them, and that share is highlighted
    mains = sum(1 for _, m in _rows(fixture_db, "select dish_id, meal_role from marts.dim_dish") if m == "main")
    for rule in ("shellfish_free", "egg_free", "soy_free"):
        n, total, share, hl = got[(rule, "main", "unknown")]
        assert total == mains and hl
        assert n == expected.get((rule, "main", "unknown"), 0)


def test_clean_fixture_lists_every_warn_check_and_only_plov_warns(fixture_db):
    statuses = _build(fixture_db)
    warn = _warn(fixture_db)
    assert set(warn) == set(WARN_CHECKS)
    assert warn["dish_without_country"] == (1, ["T-6/ref | Plov | no country_code"])
    assert {k: v[0] for k, v in warn.items() if k != "dish_without_country"} == dict.fromkeys(
        set(WARN_CHECKS) - {"dish_without_country"}, 0)
    assert statuses["assert_warn_dish_without_country"] == "warn"
    assert statuses["assert_warn_value_off_grid"] == "pass"


def test_planted_problems_warn_but_do_not_block(fixture_db):
    grammar = json.dumps({
        "base": [{"ingredient": "sichuan peppercorns", "prominence": 0.5, "drives": ["chili_heat"]}],
        "body": [{"ingredient": "dried red chilies", "prominence": 0.6, "drives": ["chili_heat"]},
                 {"ingredient": "pickled mustard greens", "prominence": 0.4, "drives": ["sour_ferment"]},
                 {"ingredient": "lime", "prominence": 0.2, "drives": ["sour_citrus"]}],
        "accent": [{"ingredient": "fried shallots", "prominence": 0.5, "drives": ["fracturability"],
                    "optional": True}]})
    # Big plate chicken: chili in the grammar but heat 0, Sichuan pepper drives heat, a sour_ferment driver at
    # 0.4 with value 0 (the sour_citrus driver is below 0.3 and the fracturability one optional: not counted),
    # and one value off the 0.05 grid.
    _exec(fixture_db, "update raw.catalog_dishes set flavour_grammar = %s::jsonb, chili_heat = 0, "
                      "sour_ferment = 0, sour_citrus = 0, fracturability = 0, umami = 0.33 "
                      "where dish_id = 'T-9/ref'", (grammar,))
    statuses = _build(fixture_db)
    warn = _warn(fixture_db)
    assert warn["chili_ingredient_heat_0"] == (1, ["T-9/ref | Big plate chicken | dried red chilies"])
    assert warn["sichuan_pepper_drives_chili_heat"] == (1, ["T-9/ref | Big plate chicken | sichuan peppercorns"])
    assert warn["grammar_driver_value_0"] == (
        1, ["T-9/ref | Big plate chicken | sour_ferment: pickled mustard greens (0.4)"])
    assert warn["value_off_grid"] == (1, ["T-9/ref | Big plate chicken | umami = 0.33"])
    for check in ("chili_ingredient_heat_0", "sichuan_pepper_drives_chili_heat", "grammar_driver_value_0",
                  "value_off_grid"):
        assert statuses[f"assert_warn_{check}"] == "warn", check


def test_conflicts_and_near_duplicates_are_listed(fixture_db):
    # Rawon (T-8) now says Turkey: its exact Wikidata and WorldCuisines matches say Indonesia (as in #23's tests)
    _exec(fixture_db, "update raw.catalog_dishes set country_code = 'TR' where dish_id = 'T-8/ref'")
    _exec(fixture_db, "update raw.external_match_candidates set country_agree = 'different' "
                      "where dish_id = 'T-8/ref' and external_id in ('Q1', '0')")
    # Pide gets the same name key as Daifuku: a candidate duplicate pair
    _exec(fixture_db, "update raw.catalog_dishes set name_key = (select name_key from raw.catalog_dishes "
                      "where dish_id = 'T-1/ref') where dish_id = 'T-3/ref'")
    statuses = _build(fixture_db)
    warn = _warn(fixture_db)
    assert warn["country_conflict"][0] == 2
    assert warn["country_conflict"][1][0].startswith("T-8/ref | Rawon | wikidata")
    assert warn["near_duplicate"][0] == 1
    assert statuses["assert_warn_country_conflict"] == "warn"
    assert statuses["assert_warn_near_duplicate"] == "warn"


def test_row_count_drift_compares_with_the_previous_run(fixture_db):
    _build(fixture_db)
    first = dict(_rows(fixture_db, "select check_name, n from marts.dq_summary where section = 'row_count'"))
    assert first["dim_dish"] == 10
    assert _warn(fixture_db)["row_count_drift"] == (0, [])  # no previous run: nothing to compare
    # second run on the same data: no drift
    _build(fixture_db)
    assert _warn(fixture_db)["row_count_drift"] == (0, [])
    # third run with 2 of 10 dishes gone: -20 % on the dish marts
    _exec(fixture_db, "delete from raw.catalog_dishes where dish_id in ('T-11/ref', 'T-12/ref')")
    _exec(fixture_db, "delete from raw.external_match_candidates where dish_id in ('T-11/ref', 'T-12/ref')")
    statuses = _build(fixture_db)
    n, items = _warn(fixture_db)["row_count_drift"]
    assert "dim_dish | 10 -> 8 | -20.0%" in items
    assert n == len(items) >= 1
    assert statuses["assert_warn_row_count_drift"] == "warn"
    row = _rows(fixture_db, "select n, previous_n, share from marts.dq_summary "
                            "where section = 'row_count' and check_name = 'dim_dish'")
    assert row == [(8, 10, pytest.approx(-0.2))]


def test_report_is_written_from_the_database(fixture_db, tmp_path):
    _build(fixture_db)
    rows = load_dq_summary(fixture_db)
    # #259: popularity coverage is reported too (zero counts included, so the section exists without a load);
    # #365 (AC-11-62): native-name counts
    assert {r["section"] for r in rows} == {"dietary_coverage", "warn_check", "row_count", "popularity_coverage",
                                            "native_names"}
    md_path = write_dq_report(fixture_db, tmp_path)
    md = md_path.read_text(encoding="utf-8")
    assert md_path.name == "dq_summary.md"
    assert "## Dietary coverage" in md and "## Warnings (do not block)" in md
    assert json.loads((tmp_path / "dq_summary.json").read_text(encoding="utf-8"))["rows"]
