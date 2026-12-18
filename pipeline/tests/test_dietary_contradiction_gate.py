"""#128: a dietary label that contradicts the dish's own required ingredients fails `dbt build`.

The gate is the singular dbt test `pipeline/dbt/tests/dietary/assert_no_dietary_label_contradictions.sql` over
`intermediate.int_dietary_contradictions`. Here it runs on the small fixture catalog: first clean (the build
passes), then with one contradiction planted in `raw.catalog_dishes` (the build fails, and the gate is the test
that fails). That the real seed catalog has none is checked in test_dietary_derived.py.
"""

import json
from pathlib import Path

import psycopg
import pytest
from psycopg import sql

from flavor_pipeline import dbt as dbt_mod
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

GATE = "assert_no_dietary_label_contradictions"
# the gate, the models it reads and everything they depend on, with only the tests whose parents are all built
SELECT = ["--select", f"+{GATE}", "--indirect-selection", "cautious"]


def _gate_status() -> str | None:
    """Status of the gate test in the last dbt invocation (target/run_results.json)."""
    results = json.loads((Path(dbt_mod.DBT_DIR) / "target" / "run_results.json").read_text(encoding="utf-8"))
    return next((r["status"] for r in results["results"] if r["unique_id"].split(".")[-1] == GATE), None)


def _first_dish(url: str) -> str:
    with psycopg.connect(url) as c:
        return c.execute("select min(dish_id) from raw.catalog_dishes").fetchone()[0]


def _plant(url: str, dish_id: str, column: str, grammar: dict) -> None:
    with psycopg.connect(url) as c:
        c.execute(sql.SQL("update raw.catalog_dishes set {} = 'compatible', flavour_grammar = %s::jsonb "
                          "where dish_id = %s").format(sql.Identifier(column)), (json.dumps(grammar), dish_id))


@pytest.fixture
def fixture_db(test_db, staging_fixtures):
    migrate(test_db)
    load(test_db, staging_fixtures)
    return test_db


def test_gate_passes_on_a_catalog_without_contradictions(fixture_db):
    assert run_dbt(["build", *SELECT], fixture_db) == 0
    assert _gate_status() == "pass"


@pytest.mark.parametrize(("column", "grammar", "kind"), [
    # label_vs_ingredient: labelled dairy-free, but butter is a required ingredient
    ("dairy_status", {"base": [{"ingredient": "butter"}], "body": [{"ingredient": "rice"}], "accent": []},
     "label_vs_ingredient"),
    # labelled fish-free, but "mixed seafood" is required: a fish contradiction (lexicon 1.1.0) and the
    # shellfish compatibility it would imply is contradicted too
    ("fish_status", {"base": [], "body": [{"ingredient": "mixed seafood"}], "accent": []},
     "label_vs_ingredient"),
])
def test_planted_contradiction_fails_the_build(fixture_db, column, grammar, kind):
    dish = _first_dish(fixture_db)
    _plant(fixture_db, dish, column, grammar)
    assert run_dbt(["build", *SELECT], fixture_db) != 0
    assert _gate_status() == "fail"
    with psycopg.connect(fixture_db) as c:
        kinds = {k for (k,) in c.execute(
            "select kind from intermediate.int_dietary_contradictions where dish_id = %s", (dish,))}
    assert kind in kinds


def test_optional_ingredient_does_not_fail_the_build(fixture_db):
    """Only required ingredients are contradictions: an optional one is a variant, not a wrong label."""
    _plant(fixture_db, _first_dish(fixture_db), "dairy_status",
           {"base": [{"ingredient": "rice"}], "body": [], "accent": [{"ingredient": "butter", "optional": True}]})
    assert run_dbt(["build", *SELECT], fixture_db) == 0
    assert _gate_status() == "pass"
