"""External dish matching (issue #15, AC-11-06, AC-11-07): tiers on fixture names, counted vs not counted,
best-match tie-breaks, and Wikidata native-name candidates."""

from typing import Any

import pytest

from flavor_pipeline import match as m
from flavor_pipeline.match import native


def dish(dish_id: str, name: str, cc: str | None = None, variant: str = "") -> dict[str, Any]:
    return {"dish_id": dish_id, "canonical_name": name, "variant_label": variant, "country_code": cc}


def ref(ext_id: str, name: str, ccs: tuple[str, ...] = (), aliases: tuple[str, ...] = (),
        is_global: bool = False, popularity: int = 0) -> m.Ref:
    return m.Ref(external_id=ext_id, name=name, aliases=list(aliases), country_codes=set(ccs),
                 is_global=is_global, popularity=popularity)


def tier_of(rows: list[dict[str, Any]], dish_id: str, ext_id: str) -> str | None:
    hits = [r for r in rows if r["dish_id"] == dish_id and r["external_id"] == ext_id]
    assert len(hits) <= 1, "one candidate row per dish x source x external id"
    return hits[0]["tier"] if hits else None


# ---------------------------------------------------------------- one test per tier
def test_exact_same_normalised_name_ignoring_case_spaces_diacritics():
    rows = m.match([dish("d1", "Hot pot", "CN"), dish("d2", "Phở bò", "VN")],
                   [ref("Q1", "Hotpot", ("CN",)), ref("Q2", "Pho bo", ("VN",))], source="wikidata")
    assert tier_of(rows, "d1", "Q1") == "exact"
    assert tier_of(rows, "d2", "Q2") == "exact"


def test_alias_via_external_alias():
    rows = m.match([dish("d1", "Big plate chicken", "CN")],
                   [ref("Q2", "Dapanji", ("CN",), aliases=("Big plate chicken",))], source="wikidata")
    assert tier_of(rows, "d1", "Q2") == "alias"
    assert next(r for r in rows if r["external_id"] == "Q2")["via"] == "alias:Big plate chicken"


def test_alias_via_our_alternative_spelling():
    """Paren-stripped and slash parts of our name count as alternative names."""
    rows = m.match([dish("d1", "Manti (Central Asian)", "UZ"), dish("d2", "Kokoreç / Kokoretsi", "TR")],
                   [ref("Q3", "Manti", ("UZ",)), ref("Q4", "Kokoretsi", ("GR",))], source="wikidata")
    assert tier_of(rows, "d1", "Q3") == "alias"
    assert tier_of(rows, "d2", "Q4") == "alias"


def test_fuzzy_high_needs_score_90_and_same_country():
    rows = m.match([dish("d1", "Shakshouka", "TN")], [ref("Q5", "Shakshuka", ("TN", "IL"))], source="wikidata")
    assert tier_of(rows, "d1", "Q5") == "fuzzy_high"


def test_fuzzy_high_accepts_a_global_external_row():
    rows = m.match([dish("d1", "Shakshouka", "TN")], [ref("5", "Shakshuka", is_global=True)],
                   source="worldcuisines")
    assert tier_of(rows, "d1", "5") == "fuzzy_high"


def test_greater_china_counts_as_one_country():
    rows = m.match([dish("d1", "Beef noodle soupp", "TW")], [ref("Q6", "Beef noodle soup", ("CN",))],
                   source="wikidata")
    assert tier_of(rows, "d1", "Q6") == "fuzzy_high"


def test_fuzzy_review_when_country_disagrees():
    rows = m.match([dish("d1", "Shakshouka", "TN")], [ref("Q5", "Shakshuka", ("IT",))], source="wikidata")
    assert tier_of(rows, "d1", "Q5") == "fuzzy_review"


def test_fuzzy_review_when_score_between_80_and_90():
    rows = m.match([dish("d1", "Bibimbap", "KR")], [ref("Q7", "Bibimbab", ("KR",))], source="wikidata")
    assert tier_of(rows, "d1", "Q7") == "fuzzy_review"


def test_vietnamese_names_never_fuzzy_high():
    """Research: bún names one letter apart are different dishes (Bún chay vs Bún chả)."""
    rows = m.match([dish("d1", "Bún chay", "VN")], [ref("Q8", "Bún chả", ("VN",))], source="wikidata")
    assert tier_of(rows, "d1", "Q8") == "fuzzy_review"


def test_related_contains_word_subset_with_country_agreement():
    rows = m.match([dish("d1", "Paella valenciana", "ES")], [ref("Q9", "Paella", ("ES",))], source="wikidata")
    assert tier_of(rows, "d1", "Q9") == "related_contains"


def test_related_contains_needs_country_agreement_and_a_non_generic_word():
    rows = m.match([dish("d1", "Paella valenciana", "ES"), dish("d2", "Chicken soup", "US")],
                   [ref("Q9", "Paella", ("MX",)), ref("Q10", "Soup", ("US",))], source="wikidata")
    assert tier_of(rows, "d1", "Q9") is None
    assert tier_of(rows, "d2", "Q10") is None


def test_no_candidate_for_unrelated_names():
    rows = m.match([dish("d1", "Rawon", "ID")], [ref("Q11", "Lasagne", ("IT",))], source="wikidata")
    assert rows == []


# ---------------------------------------------------------------- counted vs not counted (AC-11-06)
@pytest.mark.parametrize("tier,counted", [("exact", True), ("alias", True), ("fuzzy_high", True),
                                          ("fuzzy_review", False), ("related_contains", False)])
def test_only_exact_alias_fuzzy_high_count(tier, counted):
    assert m.is_counted(tier) is counted


def test_rows_flag_fuzzy_review_and_related_contains_as_not_counted():
    rows = m.match([dish("d1", "Shakshouka", "TN"), dish("d2", "Paella valenciana", "ES"),
                    dish("d3", "Rawon", "ID")],
                   [ref("Q5", "Shakshuka", ("IT",)), ref("Q9", "Paella", ("ES",)), ref("Q1", "Rawon", ("ID",))],
                   source="wikidata")
    by = {r["dish_id"]: r for r in rows}
    assert (by["d1"]["tier"], by["d1"]["is_counted"]) == ("fuzzy_review", False)
    assert (by["d2"]["tier"], by["d2"]["is_counted"]) == ("related_contains", False)
    assert (by["d3"]["tier"], by["d3"]["is_counted"]) == ("exact", True)
    assert all(r["is_counted"] == (r["tier"] in m.COUNTED_TIERS) for r in rows)
    assert frozenset({"exact", "alias", "fuzzy_high"}) == m.COUNTED_TIERS


# ---------------------------------------------------------------- best match per dish / per external row
def test_best_for_dish_prefers_stronger_tier():
    rows = m.match([dish("d1", "Shakshuka", "TN")],
                   [ref("Q5", "Shakshuka", ("TN",)), ref("Q50", "Shakshouka", ("TN",))], source="wikidata")
    best = [r for r in rows if r["is_best_for_dish"]]
    assert [(r["external_id"], r["tier"]) for r in best] == [("Q5", "exact")]


def test_duplicate_external_labels_tie_break_on_country_then_popularity():
    rows = m.match([dish("d1", "Manti", "TR")],
                   [ref("Qa", "Manti", ("UZ",), popularity=40), ref("Qb", "Manti", ("TR",), popularity=5),
                    ref("Qc", "Manti", ("TR",), popularity=9)], source="wikidata")
    assert [r["external_id"] for r in rows if r["is_best_for_dish"]] == ["Qc"]
    assert sum(r["is_best_for_external"] for r in rows) == 3


def test_rows_have_the_raw_table_columns():
    rows = m.match([dish("d1", "Rawon", "ID")], [ref("Q1", "Rawon", ("ID",))], source="wikidata")
    assert list(rows[0]) == m.CANDIDATE_COLUMNS
    assert rows[0]["source"] == "wikidata" and rows[0]["matcher_version"] == m.MATCHER_VERSION
    assert not any("description" in c for c in m.CANDIDATE_COLUMNS)


# ---------------------------------------------------------------- from staging rows
def test_build_candidates_matches_both_sources_from_staging_rows():
    cat = [{"dish_id": "T-1/ref", "canonical_name": "Rawon", "variant_label": "", "country_code": "ID"}]
    wd = [{"qid": "Q1", "label": "Rawon", "aliases": ["Nasi rawon"], "country_codes": ["ID"], "sitelinks": 12}]
    wc = [{"row_idx": 0, "name": "Rawon", "aliases": ["ꦫꦮꦺꦴꦤ꧀"], "country_codes": ["ID"], "is_global": False}]
    rows, step = m.build_candidates(cat, wd, wc)
    assert {(r["source"], r["external_id"], r["tier"]) for r in rows} == {
        ("wikidata", "Q1", "exact"), ("worldcuisines", "0", "exact")}
    assert step.notes["best_tier_per_dish"]["wikidata"] == {"exact": 1}
    assert step.notes["counted_dishes"] == {"wikidata": 1, "worldcuisines": 1, "either": 1}


# ---------------------------------------------------------------- native names (AC-11-07)
def test_native_labels_keep_non_english_labels_that_differ_from_the_english_name():
    wd = [{"qid": "Q1", "label": "Rawon"}, {"qid": "Q2", "label": "Dapanji"}]
    raw = [
        {"item": "Q2", "lang": "zh", "label": "\u5927\u76d8\u9e21"},
        {"item": "Q2", "lang": "zh", "label": "\u5927\u76d8\u9e21"},       # duplicate row
        {"item": "Q1", "lang": "id", "label": "Rawon"},        # same as English: adds nothing
        {"item": "Q1", "lang": "jv", "label": "ꦫꦮꦺꦴꦤ꧀"},
        {"item": "Q1", "lang": "en", "label": "Rawon soup"},   # English is never a native name
        {"item": "Q99", "lang": "ja", "label": "\u5bff\u53f8"},         # not a dish we kept
        {"item": "Q2", "lang": "", "label": "x"},              # no language tag
        {"item": "Q2", "lang": "not a tag", "label": "y"},     # not a language code
    ]
    rows, step = native.native_labels(raw, wd)
    assert [(r["qid"], r["lang"], r["native_name"]) for r in rows] == [("Q1", "jv", "ꦫꦮꦺꦴꦤ꧀"),
                                                                       ("Q2", "zh", "\u5927\u76d8\u9e21")]
    assert all(r["source"] == "wikidata" and r["licence"] == "CC0 1.0" for r in rows)
    assert list(rows[0]) == native.COLUMNS
    assert step.rows_in == 8 and step.rows_out == 2


def test_native_labels_keep_only_names_whose_script_matches_the_language_tag():
    """#175, AC-08-22: a romanised or foreign-script label under a native tag is not a native name."""
    wd = [{"qid": "Q2", "label": "Dapanji"}, {"qid": "Q7", "label": "Lu rou fan"}]
    raw = [
        {"item": "Q2", "lang": "zh", "label": "Big plate chicken"},           # Latin under zh
        {"item": "Q2", "lang": "zh-hant", "label": "\u5927\u76e4\u96de"},
        {"item": "Q7", "lang": "ko", "label": "\u6ef7\u8089\u98ef"},          # Han is allowed for Korean
        {"item": "Q7", "lang": "th", "label": "\u30eb\u30fc\u30ed\u30fc"},    # kana under Thai
        {"item": "Q7", "lang": "sr-el", "label": "Lu ro fan"},                # sr-el: Serbian in Latin
    ]
    rows, step = native.native_labels(raw, wd)
    assert [(r["qid"], r["lang"]) for r in rows] == [("Q2", "zh-hant"), ("Q7", "ko"), ("Q7", "sr-el")]
    assert step.dropped == {"script_does_not_match_language": 2}


def test_native_alt_labels_use_the_same_rules_and_their_own_step():
    wd = [{"qid": "Q2", "label": "Dapanji"}]
    raw = [{"item": "Q2", "lang": "zh-hans", "label": "\u5927\u76d8\u9e21"},
           {"item": "Q2", "lang": "zh", "label": "Dapanji"}]
    rows, step = native.native_labels(raw, wd, query_name="native_altlabels")
    assert [(r["lang"], r["native_name"]) for r in rows] == [("zh-hans", "\u5927\u76d8\u9e21")]
    assert step.step == "native_altlabels" and step.dropped == {"same_as_english_label": 1}


def test_native_labels_query_is_fetched_with_the_other_wikidata_queries():
    from flavor_pipeline.fetch import wikidata as fwd

    q = fwd.QUERIES[native.QUERY_NAME]
    assert "wdt:P424" in q and "rdfs:label" in q
