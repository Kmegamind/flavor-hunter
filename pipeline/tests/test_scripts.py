"""#175: writing-system checks for native names (AC-08-22) and BCP 47 language tags.

Native-script text is written as Unicode escapes (English-only rule for committed files).
"""

import re
from pathlib import Path

import pytest

from flavor_pipeline import scripts

SQL_TEST = Path(__file__).parents[1] / "dbt" / "tests" / "marts" / "assert_search_names_script_matches_lang.sql"

LU_ROU_FAN_HANT = "\u6ef7\u8089\u98ef"
LU_ROU_FAN_HANS = "\u5364\u8089\u996d"
RAMEN_KATA = "\u30e9\u30fc\u30e1\u30f3"
BIBIMBAP = "\ube44\ube54\ubc25"
PAD_THAI = "\u0e1c\u0e31\u0e14\u0e44\u0e17\u0e22"
BORSCHT = "\u0431\u043e\u0440\u0449"
RAWON_JAVANESE = "\ua9ab\ua9ae\ua9ba\ua9b4\ua9a4\ua9c0"


@pytest.mark.parametrize(("text", "expected"), [
    (LU_ROU_FAN_HANT, {"Han"}),
    (RAMEN_KATA, {"Kana"}),
    ("\u304a\u597d\u307f\u713c\u304d", {"Han", "Kana"}),      # okonomiyaki: kana + kanji
    (BIBIMBAP, {"Hangul"}),
    (PAD_THAI, {"Thai"}),
    (BORSCHT, {"Cyrillic"}),
    ("Pot-au-feu 2", {"Latin"}),                               # digits and punctuation carry no script
    ("Ph\u1edf b\u00f2", {"Latin"}),
    (RAWON_JAVANESE, {"Javanese"}),
    ("123 - !", set()),
])
def test_scripts_of(text, expected):
    assert scripts.scripts_of(text) == expected


@pytest.mark.parametrize(("code", "tag"), [
    ("zh", "zh"), ("zh-hant", "zh-Hant"), ("zh-tw", "zh-TW"), ("zh-hk", "zh-HK"), ("sr-el", "sr-Latn"),
    ("sr-ec", "sr-Cyrl"), ("nan-latn-tailo", "nan-Latn-tailo"), ("pt-br", "pt-BR"), ("JA", "ja"),
    ("be-tarask", "be-tarask"), ("zh-min-nan", "nan"),
])
def test_bcp47_from_wikimedia_codes(code, tag):
    assert scripts.bcp47(code) == tag


@pytest.mark.parametrize("code", ["", "not a tag", "simple", "x"])
def test_bcp47_rejects_what_is_not_a_language_tag(code):
    assert scripts.bcp47(code) is None


@pytest.mark.parametrize(("name", "tag"), [
    ("Japanese", "ja"), ("Chinese", "zh"), ("traditional Chinese", "zh-Hant"), ("simplified Chinese", "zh-Hans"),
    ("pinyin", "zh-Latn-pinyin"), ("Pinyin", "zh-Latn-pinyin"), ("Korean", "ko"), ("Greek", "el"),
    ("Persian", "fa"), ("Burmese", "my"), ("Filipino", "fil"), ("Malay", "ms"), ("English", "en"),
    ("", None), ("Klingonish", None),
])
def test_language_names_to_bcp47(name, tag):
    assert scripts.tag_from_language_name(name) == tag


@pytest.mark.parametrize(("text", "tag", "ok"), [
    (LU_ROU_FAN_HANT, "zh-Hant", True),
    (LU_ROU_FAN_HANS, "zh", True),
    (LU_ROU_FAN_HANT, "yue", True),
    ("Lu rou fan", "zh", False),                    # romanised text under a Chinese tag: wrong script
    ("lu rou fan", "zh-Latn-pinyin", True),         # the script subtag says Latin
    (RAMEN_KATA, "ja", True),
    ("\u304a\u597d\u307f\u713c\u304d", "ja", True),
    (BIBIMBAP, "ko", True),
    (BIBIMBAP, "ja", False),
    (PAD_THAI, "th", True),
    ("Pad thai", "th", False),
    (BORSCHT, "uk", True),
    (BORSCHT, "fr", False),                         # a language not in the table is written in Latin
    ("Pot-au-feu", "fr", True),
    ("Djuve\u010d", "sr-Latn", True),
    ("\u040f\u0443\u0432\u0435\u0447", "sr", True),  # Serbian: Cyrillic or Latin
    (RAWON_JAVANESE, "jv", True),
    ("Rawon", "jv", True),
    ("123", "fr", False),                           # no letters: nothing to check, so not kept
    (LU_ROU_FAN_HANT + " Lu", "zh", False),         # mixed scripts
])
def test_script_matches_language(text, tag, ok):
    assert scripts.script_matches(text, tag) is ok


def test_the_dbt_script_test_uses_the_same_language_table():
    """The SQL check of AC-08-22 on the mart must not drift from the Python one used before the load."""
    sql = SQL_TEST.read_text(encoding="utf-8")
    pairs = re.findall(r"\('([a-z]{2,3})', array\[([^\]]*)\]\)", sql)
    table = {lang: frozenset(re.findall(r"'([A-Za-z_]+)'", arr)) for lang, arr in pairs}
    assert table == scripts.LANGUAGE_SCRIPTS
    letters = set(re.findall(r"\('([A-Za-z_]+)', '\[", sql))
    assert {s for v in scripts.LANGUAGE_SCRIPTS.values() for s in v} <= letters
