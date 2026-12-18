"""#39: `flavor-pipeline export-catalog` writes the published catalog (dim_dish + dish_dietary marts) as JSON
for the web app's 8,192 rule-set eligibility test (AC-07-22).

The export must never make a dish look safer than the marts say: statuses pass through unchanged, and an
incomplete catalog (a dish without all 13 rules, an unknown rule, a duplicate row) stops the export.
"""

import json

import psycopg
import pytest

from flavor_pipeline import cli
from flavor_pipeline.export_catalog import (
    DIETARY_RULES,
    EXPORT_FORMAT,
    FLAVOUR_DIMENSIONS,
    ExportError,
    build_export,
    export_catalog,
)


def _dish(dish_id: str, **over) -> dict:
    row = {"dish_id": dish_id, "concept_id": dish_id.split("/")[0], "source": "catalog",
           "canonical_name": f"Dish {dish_id}", "region": "Test", "meal_role": "main",
           "flavour_grammar": {"base": [], "body": [], "accent": []}, "hidden_ingredient_risks": None,
           "numbing_level": 0}
    row.update({d: 0.25 for d in FLAVOUR_DIMENSIONS})
    row.update(over)
    return row


def _dietary(dish_id: str, **statuses) -> list[tuple[str, str, str]]:
    return [(dish_id, r, statuses.get(r, "compatible")) for r in DIETARY_RULES]


def test_thirteen_rules_and_seventeen_dimensions():
    assert len(DIETARY_RULES) == 13 and len(set(DIETARY_RULES)) == 13
    assert len(FLAVOUR_DIMENSIONS) == 17


def test_build_export_groups_statuses_per_dish_unchanged():
    out = build_export([_dish("B/ref"), _dish("A/ref", chili_heat=0.9)],
                       _dietary("A/ref", peanut_free="unknown") + _dietary("B/ref", vegan="omit_on_request"))
    assert out["format"] == EXPORT_FORMAT
    assert out["n_dishes"] == 2
    assert out["rules"] == list(DIETARY_RULES)
    a, b = out["dishes"]  # sorted by dish_id
    assert (a["dish_id"], b["dish_id"]) == ("A/ref", "B/ref")
    assert a["dietary"]["peanut_free"] == "unknown"
    assert b["dietary"]["vegan"] == "omit_on_request"
    assert a["flavour"]["chili_heat"] == 0.9 and set(a["flavour"]) == set(FLAVOUR_DIMENSIONS)
    assert out["status_counts"]["unknown"] == 1 and out["status_counts"]["compatible"] == 24


def test_unrecognised_status_passes_through_for_the_app_to_hide():
    out = build_export([_dish("A/ref")], _dietary("A/ref", halal="probably_fine"))
    assert out["dishes"][0]["dietary"]["halal"] == "probably_fine"


@pytest.mark.parametrize("dietary, message", [
    (_dietary("A/ref")[:-1], "missing rules"),
    ([*_dietary("A/ref"), ("A/ref", "vegan", "compatible")], "duplicate"),
    ([*_dietary("A/ref"), ("A/ref", "keto", "compatible")], "unknown rule"),
    (_dietary("A/ref") + _dietary("Z/ref"), "not in dim_dish"),
])
def test_incomplete_or_inconsistent_catalog_stops_the_export(dietary, message):
    with pytest.raises(ExportError, match=message):
        build_export([_dish("A/ref")], dietary)


def test_empty_catalog_stops_the_export():
    with pytest.raises(ExportError, match="no dishes"):
        build_export([], [])


def test_parser_knows_export_catalog():
    a = cli.build_parser().parse_args(["export-catalog", "--out", "x.json", "--database-url", "postgresql://u@h/d"])
    assert (a.cmd, a.out, a.database_url) == ("export-catalog", "x.json", "postgresql://u@h/d")


def test_export_catalog_needs_out():
    with pytest.raises(SystemExit):
        cli.build_parser().parse_args(["export-catalog"])


# ---------------------------------------------------------------- database test: reads the two marts


_MARTS_DDL = f"""
create schema marts;
create table marts.dim_dish (
    dish_id text primary key, concept_id text, source text, canonical_name text, region text, meal_role text,
    {", ".join(f"{d} float8" for d in FLAVOUR_DIMENSIONS)},
    flavour_grammar jsonb, hidden_ingredient_risks text, numbing_level smallint, extra_column text);
create table marts.dish_dietary (dish_id text, rule text, status text, status_source text);
"""


def _seed_marts(url: str) -> None:
    with psycopg.connect(url) as c:
        c.execute(_MARTS_DDL)
        for d in (_dish("A/ref", chili_heat=0.5, hidden_ingredient_risks="Fish sauce"), _dish("B/v1")):
            cols = list(d)
            c.execute(f"insert into marts.dim_dish ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))})",
                      [psycopg.types.json.Jsonb(d[k]) if k == "flavour_grammar" else d[k] for k in cols])
        rows = _dietary("A/ref", fish_free="not_compatible") + _dietary("B/v1", sesame_free="unknown")
        c.cursor().executemany("insert into marts.dish_dietary (dish_id, rule, status, status_source) "
                               "values (%s, %s, %s, 'catalog')", rows)


def test_export_catalog_reads_the_marts_and_writes_json(test_db, tmp_path):
    _seed_marts(test_db)
    out = tmp_path / "nested" / "catalog.json"
    summary = export_catalog(test_db, out)
    assert summary["n_dishes"] == 2
    data = json.loads(out.read_text(encoding="utf-8"))
    assert data["format"] == EXPORT_FORMAT
    a, b = data["dishes"]
    assert a["dish_id"] == "A/ref" and a["dietary"]["fish_free"] == "not_compatible"
    assert a["flavour"]["chili_heat"] == 0.5 and a["hidden_ingredient_risks"] == "Fish sauce"
    assert a["flavour_grammar"] == {"base": [], "body": [], "accent": []}
    assert b["dietary"]["sesame_free"] == "unknown"
    assert "extra_column" not in a


def test_cli_export_catalog(test_db, tmp_path, capsys):
    _seed_marts(test_db)
    out = tmp_path / "catalog.json"
    assert cli.main(["export-catalog", "--out", str(out), "--database-url", test_db]) == 0
    printed = capsys.readouterr().out
    assert "2 dishes" in printed and str(out) in printed
    assert test_db not in printed  # the URL can hold a password: never printed
    assert json.loads(out.read_text(encoding="utf-8"))["n_dishes"] == 2


def test_cli_export_catalog_fails_clearly_without_marts(test_db, tmp_path, capsys):
    assert cli.main(["export-catalog", "--out", str(tmp_path / "c.json"), "--database-url", test_db]) == 1
    assert "dbt build" in capsys.readouterr().err
    assert not (tmp_path / "c.json").exists()
