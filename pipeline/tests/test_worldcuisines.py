import pytest

from flavor_pipeline.countries import display_name
from flavor_pipeline.staging import worldcuisines as wc


@pytest.mark.parametrize(("raw", "aliases", "status"), [
    ("[{'guleh': 'Javanese-Surinamese'}]", [("guleh", "Javanese-Surinamese")], "ok"),
    ("[{'fish supper': 'not_stated'}, {'chippy': []}]", [("fish supper", None), ("chippy", None)], "ok"),
    ("[{'no_alias': True}]", [], "none"),
    ("[{'no_alias': 'not_stated'}]", [], "none"),
    ("[{'name': 'no_alias'}]", [], "none"),
    ("[{'name': 'John Doe'}]", [], "none"),  # made-up value under a 'name' key
    ("[{'not_stated': 'not_stated'}]", [], "none"),
    ("[{'[no_alias]': 'x'}]", [], "none"),
    ("[{'kulao': 'no_alias'}]", [], "none"),
    ('[{"no_alias": true}]', [], "none"),  # JSON form, not a Python literal
    ("[{'a b c': 'X'}, {'a b c': 'Y'}]", [("a b c", "X")], "ok"),
    ("[{'name': 'John', 'age': 30, 'city': 'New York'}, {'pozole': 'Spanish'}]", [("pozole", "Spanish")], "ok"),
    ("[{'section': 'not_stated'}]", [], "none"),
    ("[{'age': 30}, {'City': 'Paris'}]", [], "none"),
    ("{'pozole': 'Spanish'}", [("pozole", "Spanish")], "ok"),  # bare dict
    ("nan", [], "none"),
    ("", [], "none"),
    (None, [], "none"),
    ("correct", [], "unparseable"),
    ("[{'kilawing tokwa't baboy': 'not_stated'}]", [], "unparseable"),
    ([{"already": "English"}], [("already", "English")], "ok"),
])
def test_parse_alias(raw, aliases, status):
    out, st, _ = wc.parse_alias(raw)
    assert [(a["alias"], a["language"]) for a in out] == aliases
    assert st == status


def test_parse_alias_never_evaluates_code():
    out, st, _ = wc.parse_alias("__import__('os').system('echo pwned')")
    assert (out, st) == ([], "unparseable")


def test_parse_alias_counts_junk():
    _, _, junk = wc.parse_alias("[{'name': 'John', 'age': 30}, {'section': 'x'}, {'no_alias': True}, {'ok': 'Thai'}]")
    assert junk == 2  # placeholders are not junk; the record and the 'section' key are


@pytest.mark.parametrize(("coarse", "course"), [
    (["soup"], "main_like"), (["dessert", "rice"], "sweet"), (["bread"], "other"), ([], "other"), (None, "other"),
    (["stir fry", "snack"], "main_like"),
])
def test_course_guess(coarse, course):
    assert wc.course_guess(coarse) == course


@pytest.fixture
def staged(fixtures):
    return wc.stage(wc.load_json(fixtures / "worldcuisines" / "food_kb_text.json"))


def test_stage_rows(staged):
    rows, _aliases, items = staged
    assert [r["row_idx"] for r in rows] == [0, 1, 2, 3, 4, 6]
    step = items[0]
    assert (step.rows_in, step.rows_out, step.dropped) == (7, 6, {"missing:name": 1})
    r = {r["name"]: r for r in rows}
    assert r["Rawon"]["country_codes"] == ["ID"] and r["Rawon"]["course_guess"] == "main_like"
    assert r["Egg tart"]["country_codes"] == ["HK", "MO", "TW"]
    assert r["Egg tart"]["country_names"] == [display_name(c) for c in r["Egg tart"]["country_codes"]]
    assert r["Fish and chips"]["country_codes"] == ["GB"]
    assert r["Bread"]["is_global"] is True and r["Bread"]["country_codes"] == []
    assert r["Ra-won"]["countries_unmapped"] == ["Atlantis"]
    assert r["Rawon"]["regions"] == ["South Eastern Asia"]
    assert "text_description" not in r["Rawon"]
    assert all(x["source"] == "worldcuisines" for x in rows)


def test_alias_table(staged):
    _, aliases, items = staged
    assert [(a["row_idx"], a["alias"], a["language"]) for a in aliases] == [
        (0, "ꦫꦮꦺꦴꦤ꧀", "Javanese"), (3, "fish supper", None), (3, "chippy tea", "English")]
    assert aliases[1]["alias_key"] == "fishsupper"
    step = next(i for i in items if getattr(i, "step", "") == "aliases")
    assert step.notes["alias_field_status"] == {"ok": 2, "none": 3, "unparseable": 1}


def test_duplicate_name_keys(staged):
    *_, items = staged
    dup = next(i for i in items if getattr(i, "kind", "") == "same name key")
    assert (dup.groups, dup.rows) == (1, 2)  # Rawon / Ra-won
    assert dup.examples == [["Rawon", "Ra-won"]]
