import pytest

from flavor_pipeline.fetch import wikidata as fetch_wd
from flavor_pipeline.staging import wikidata as wd


@pytest.fixture
def staged(fixtures):
    return wd.stage(wd.folder_loader(fixtures / "wikidata"))


def test_items_and_noise(staged):
    items, _aliases, dropped, steps = staged
    assert [i["qid"] for i in items] == ["Q1", "Q2", "Q4", "Q5", "Q6"]
    assert dropped == [{"qid": "Q3", "source": "wikidata", "label": "Papa Pizza Supreme",
                        "reasons": ["Papa Louie special recipe (video game)", "food brand"]}]
    s_items, s_noise = steps[0], steps[1]
    assert (s_items.rows_in, s_items.rows_out) == (7, 6)  # two label rows for Q1 collapse into one item
    assert s_items.notes["dish_set_items_without_english_label"] == 1  # Q7
    assert (s_noise.rows_in, s_noise.rows_out, s_noise.n_dropped) == (6, 5, 1)


def test_item_fields(staged):
    items = {i["qid"]: i for i in staged[0]}
    q1 = items["Q1"]
    assert q1["label"] == "Rawon" and q1["sitelinks"] == 12 and q1["well_known"] is True
    assert q1["aliases"] == ["Nasi rawon", "Rawon soup"] and q1["alias_count"] == 2
    assert q1["materials"] == ["beef", "keluak"]
    assert q1["categories"] == ["soup"] and q1["course_group"] == "main_like"
    assert items["Q2"]["well_known"] is False


def test_historic_countries_map_to_modern(staged):
    items = {i["qid"]: i for i in staged[0]}
    q2 = items["Q2"]
    assert q2["countries_raw"] == ["People's Republic of China", "Qing dynasty"]
    assert q2["country_codes"] == ["CN"] and q2["country_names"] == ["China"]
    assert items["Q6"]["country_codes"] == [] and items["Q6"]["country_region_hints"] == ["Western Asia"]
    assert items["Q5"]["countries_unmapped"] == ["Kosovo"]


def test_course_groups_first_match_wins(staged):
    items = {i["qid"]: i for i in staged[0]}
    assert items["Q4"]["categories"] == ["dessert", "meat_dish"]
    assert items["Q4"]["course_group"] == "sweet"  # sweet is checked before main_like
    assert items["Q2"]["course_group"] == "main_like"
    assert items["Q6"]["course_group"] == "unclassified"


@pytest.mark.parametrize(("cats", "group"), [
    ({"soup"}, "main_like"), ({"drink", "soup"}, "drink_sauce"), ({"pasta"}, "maybe_main"),
    ({"bread", "snack"}, "bread_pastry"), ({"salad"}, "side_snack"), (set(), "unclassified"),
])
def test_course_group(cats, group):
    assert wd.course_group(cats) == group


def test_category_query_rows_outside_dish_set_are_ignored(staged):
    assert "Q999" not in {i["qid"] for i in staged[0]}


def test_alias_rows_and_duplicates(staged):
    _, aliases, _, steps = staged
    assert [(a["qid"], a["alias_key"]) for a in aliases] == [
        ("Q1", "nasirawon"), ("Q1", "rawonsoup"), ("Q2", "bigplatechicken")]
    dup = next(s for s in steps if getattr(s, "kind", "") == "same label key")
    assert (dup.groups, dup.rows) == (1, 2)  # "Rawon" (Q1) and "rawon" (Q5)


def test_missing_query_files_are_reported(staged):
    s_items = staged[3][0]
    assert "cat_bread" in s_items.notes["missing_query_files"]
    assert "labels" not in s_items.notes["missing_query_files"]


def test_groups_cover_all_fetched_categories():
    assert {c for _, cs in wd.GROUPS for c in cs} == set(fetch_wd.CATEGORIES)
