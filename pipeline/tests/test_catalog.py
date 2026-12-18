import json

import pytest

from flavor_pipeline import countries
from flavor_pipeline.staging import catalog


@pytest.fixture
def staged(fixtures):
    raw = catalog.load_csv(fixtures / "catalog" / "dishes.csv")
    co = catalog.load_country_codes(fixtures / "catalog" / "fh-data.json")
    return raw, co, catalog.stage(raw, co)


def test_thirteen_dietary_rules():
    assert len(catalog.STATUSES) == 13
    assert set(catalog.NEW_STATUSES) == {"shellfish_status", "egg_status", "soy_status"}


def test_clean_rows_and_rejects(staged):
    raw, _, (clean, rejects, _) = staged
    assert len(raw) == 13
    assert [r["dish_id"] for r in clean] == ["T-1/ref", "T-2/ref", "T-3/ref", "T-6/ref", "T-7/ref", "T-8/ref",
                                             "T-9/ref", "T-10/ref", "T-11/ref", "T-12/ref"]
    by_id = {r["canonical_name"]: r["errors"] for r in rejects}
    assert by_id == {"Bad heat": ["dim_out_of_range:chili_heat"], "Bad status": ["invalid_status:pork_status"],
                     "Daifuku again": ["duplicate:dish_id"]}


def test_new_statuses_are_unknown_for_every_dish(staged):
    _, _, (clean, _, _) = staged
    for r in clean:
        assert (r["shellfish_status"], r["egg_status"], r["soy_status"]) == ("unknown",) * 3


def test_types(staged):
    _, _, (clean, _, _) = staged
    d = clean[0]
    assert d["sweet"] == 0.5 and isinstance(d["sweet"], float)
    assert d["gated"] is False and d["eligible_after_consensus"] is True
    assert d["variant_label"] == "anko"
    assert clean[1]["variant_label"] is None
    assert d["name_key"] == "daifuku"
    assert d["source"] == "flavor_hunter_catalog"
    # every fixture dish has one body item (#25: the grammar gate needs >= 1 body item); "rice" matches no rule
    assert json.loads(d["flavour_grammar"]) == {
        "base": [], "body": [{"ingredient": "rice", "prominence": 0.5, "drives": []}], "accent": []}
    assert list(catalog.COLUMNS).count("dish_id") == 1


def test_country_resolution(staged):
    _, _, (clean, _, items) = staged
    c = {r["canonical_name"]: (r["country_code"], r["country_name"], r["country_source"]) for r in clean}
    assert c["Daifuku"] == ("JP", "Japan", "prototype")
    # every resolved country shows the places name for its code (AC-06-12)
    assert all(name == countries.display_name(code) for code, name, _ in c.values() if code)
    assert c["Pide"] == ("TR", "Türkiye", "region")  # region name is itself a country
    assert c["Plov"] == (None, None, None)  # a multi-country region is never guessed
    step = next(i for i in items if getattr(i, "step", "") == "country_codes")
    assert step.notes["no_country"] == 1
    assert step.notes["prototype_codes_for_unknown_dishes"] == 1


def test_quality_step_counts_add_up(staged):
    raw, _, (clean, rejects, items) = staged
    step = items[0]
    assert (step.rows_in, step.rows_out, step.n_dropped) == (len(raw), len(clean), len(rejects))


def _row(**kw):
    r = {"dish_id": "X-1/ref", "concept_id": "X-1", "canonical_name": "Test", "region": "Japan",
         "meal_role": "main", "gated": "False", "eligible_after_consensus": "False", "flavour_grammar": ""}
    r.update({d: "0.0" for d in catalog.DIMS})
    r.update({s: "unknown" for s in catalog.EXISTING_STATUSES})
    r.update(kw)
    return r


@pytest.mark.parametrize(("override", "error"), [
    ({"sweet": "-0.01"}, "dim_out_of_range:sweet"),
    ({"bitter": "1.0001"}, "dim_out_of_range:bitter"),
    ({"umami": "nan"}, "dim_out_of_range:umami"),
    ({"umami": ""}, "dim_not_number:umami"),
    ({"halal_status": "Compatible"}, "invalid_status:halal_status"),
    ({"veg_status": ""}, "invalid_status:veg_status"),
    ({"shellfish_status": "safe"}, "invalid_status:shellfish_status"),
    ({"meal_role": "drink"}, "invalid:meal_role"),
    ({"gated": "yes"}, "invalid_bool:gated"),
    ({"flavour_grammar": "{not json"}, "invalid_json:flavour_grammar"),
    ({"dish_id": " "}, "missing:dish_id"),
])
def test_validate_rejects(override, error):
    row, errs = catalog.validate_row(_row(**override), {})
    assert row is None
    assert error in errs


def test_validate_accepts_bounds_and_every_enum_value():
    for v in catalog.DIETARY_ENUM:
        row, errs = catalog.validate_row(_row(sweet="0", bitter="1", pork_status=v, egg_status=v), {})
        assert errs == [] and row is not None
        assert row["pork_status"] == v and row["egg_status"] == v
    assert row["flavour_grammar"] is None


def test_invalid_prototype_code_is_rejected():
    _, errs = catalog.validate_row(_row(), {"X-1/ref": "ZZ"})
    assert errs == ["invalid:prototype_country_code"]
