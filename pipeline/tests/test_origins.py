"""#210: dish origin kind, inspired-by places and origin stories (AC-11-35 to AC-11-38).

Neutral places only (PLACE DATA RULE): JP, NL, KR, MX and made-up dish ids. No place is special-cased.
"""

import csv

import pytest

from flavor_pipeline import origins


def _cat(dish_id, code, subregion="National"):
    return {"dish_id": dish_id, "country_code": code, "country_name": None if code is None else "x",
            "country_source": None if code is None else "prototype", "subregion": subregion}


CATALOG = [_cat("D-1/ref", "JP"), _cat("D-2/ref", None, "Somewhere"), _cat("D-3/ref", "NL")]


@pytest.mark.parametrize(("kind", "inspired", "place", "why"), [
    ("traditional", [], "JP", None),
    ("fusion", ["KR", "MX"], "JP", None),
    ("diaspora", [], "NL", None),                  # a diaspora with no single homeland place is allowed
    ("modern", ["KR"], "JP", None),
    ("shared", ["JP", "NL"], "JP", None),
    ("shared", ["JP", "NL"], None, None),
    ("fried", [], "JP", "invalid_kind"),
    ("traditional", ["KR"], "JP", "traditional_with_inspired_by"),
    ("shared", ["JP"], "JP", "shared_needs_two_places"),
    ("shared", ["KR", "NL"], "JP", "shared_without_own_place"),
    ("fusion", ["JP", "KR"], "JP", "own_place_in_inspired_by"),
    ("fusion", ["KR", "KR"], "JP", "duplicate_place"),
    ("fusion", ["XX"], "JP", "unknown_place_code"),
])
def test_check_kind_follows_the_origin_rules(kind, inspired, place, why):
    assert origins.check_kind(kind, inspired, place, {"JP", "NL", "KR", "MX"}) == why


GOOD_STORY = "Cooks in the port city put noodles and pickles together in the 1960s. It is now a lunch staple."
GOOD_BLURB = "A port-city lunch of noodles and pickles from the 1960s."


@pytest.mark.parametrize(("kind", "story", "blurb", "why"), [
    ("fusion", GOOD_STORY, GOOD_BLURB, None),
    ("traditional", GOOD_STORY, None, None),
    (None, None, None, None),
    ("traditional", GOOD_STORY, GOOD_BLURB, "traditional_with_blurb"),
    (None, GOOD_STORY, None, "text_without_kind"),
    ("fusion", "One. Two. Three. Four.", GOOD_BLURB, "story_too_long"),
    ("fusion", "x" * 451, GOOD_BLURB, "story_too_long"),
    ("fusion", GOOD_STORY, "A line.\nAnother line.", "blurb_not_one_line"),
    ("fusion", GOOD_STORY, "y" * 161, "blurb_too_long"),
    ("fusion", "An exotic dish of noodles.", GOOD_BLURB, "banned_term"),
    ("fusion", GOOD_STORY, "Its origin is disputed between two towns.", "contested_or_political"),
    ("fusion", "Your new favourite noodles.", GOOD_BLURB, "not_neutral"),
])
def test_check_text_keeps_the_story_short_neutral_and_uncontested(kind, story, blurb, why):
    assert origins.check_text(kind, story, blurb) == why


def _write_seed(path, rows):
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=origins.SEED_COLUMNS)
        w.writeheader()
        w.writerows(rows)


def _seed(dish_id, place="", kind="fusion", inspired="KR;MX", subregion=""):
    return {"dish_id": dish_id, "place_code": place, "subregion": subregion, "origin_kind": kind,
            "inspired_by": inspired, "source": "curated", "version": "seed-v1", "note": ""}


def test_load_seed_reads_the_csv_and_a_missing_file_is_no_seed(tmp_path):
    assert origins.load_seed(tmp_path / "missing.csv") == []
    _write_seed(tmp_path / "s.csv", [_seed("D-1/ref")])
    assert origins.load_seed(tmp_path / "s.csv")[0]["inspired_by"] == "KR;MX"


def test_apply_seed_moves_a_dish_to_the_place_it_was_created_without_changing_its_id():
    rows, step = origins.apply_seed(CATALOG, [_seed("D-2/ref", place="NL", subregion="Port town"),
                                              _seed("D-3/ref", place="", kind="diaspora", inspired="")])
    by_id = {r["dish_id"]: r for r in rows}
    assert [r["dish_id"] for r in rows] == ["D-1/ref", "D-2/ref", "D-3/ref"]
    moved = by_id["D-2/ref"]
    assert (moved["country_code"], moved["country_source"], moved["subregion"]) == ("NL", "dish_origins", "Port town")
    assert moved["country_name"] == "Netherlands"
    assert by_id["D-3/ref"] == CATALOG[2]  # no place_code: the catalog place stays
    assert CATALOG[1]["country_code"] is None  # input not mutated
    assert step.notes["moved"] == 1


def test_apply_seed_drops_unknown_dishes_and_invalid_codes():
    rows, step = origins.apply_seed(CATALOG, [_seed("D-9/ref", place="NL"), _seed("D-1/ref", place="ZZ")])
    assert rows == CATALOG
    assert step.dropped == {"invalid_place_code": 1, "unknown_dish_id": 1}


def _draft(dish_id, kind="fusion", inspired=("KR",), story=GOOD_STORY, blurb=GOOD_BLURB):
    return {"dish_id": dish_id, "source": "llm_draft", "origin_kind": kind, "inspired_by": list(inspired),
            "origin_story": story, "origin_blurb": blurb, "model": "m", "prompt_version": "p1"}


def test_stage_origins_keeps_valid_seed_and_draft_rows_with_their_source():
    seed = [_seed("D-2/ref", kind="shared", inspired="JP;NL")]
    drafts = [_draft("D-1/ref"), _draft("D-2/ref", kind="shared", inspired=("JP", "NL"))]
    rows, step = origins.stage_origins(CATALOG, seed, drafts)
    assert [(r["dish_id"], r["source"]) for r in rows] == [
        ("D-1/ref", "llm_draft"), ("D-2/ref", "curated"), ("D-2/ref", "llm_draft")]
    curated = rows[1]
    assert list(curated) == origins.STAGING_COLUMNS
    assert curated["inspired_by"] == ["JP", "NL"] and curated["origin_story"] is None
    assert curated["version"] == "seed-v1" and curated["model"] is None
    assert rows[0]["version"] == "p1" and rows[0]["model"] == "m"
    assert step.rows_out == 3 and step.dropped == {}


def test_stage_origins_checks_rows_against_the_final_place_and_drops_bad_ones():
    drafts = [
        _draft("D-1/ref", inspired=("JP",)),                           # own place listed as inspiration
        _draft("D-3/ref", kind="traditional", inspired=(), blurb=GOOD_BLURB),
        _draft("D-9/ref"),                                              # not in the catalog
        _draft("D-2/ref", kind="fusion", inspired=("KR",), story="A weird stew."),
    ]
    rows, step = origins.stage_origins(CATALOG, [], drafts)
    assert rows == []
    assert step.dropped == {"banned_term": 1, "own_place_in_inspired_by": 1, "traditional_with_blurb": 1,
                            "unknown_dish_id": 1}


def test_inspired_by_codes_lists_every_code_used():
    rows, _ = origins.stage_origins(CATALOG, [], [_draft("D-1/ref", inspired=("MX", "KR"))])
    assert origins.inspired_by_codes(rows) == {"KR", "MX"}
