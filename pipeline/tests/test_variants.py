"""#175: generated search-name variants (Chinese script conversion and pinyin, Japanese kana and Korean Hangul
romanisation). Native text is written as Unicode escapes (English-only rule for committed files)."""

import pytest

from flavor_pipeline import variants

LU_ROU_FAN_HANT = "\u6ef7\u8089\u98ef"
LU_ROU_FAN_HANS = "\u5364\u8089\u996d"
CHA_SHAO_HANS = "\u53c9\u70e7"
CHA_SHAO_HANT = "\u53c9\u71d2"


def _by_method(name: str, tag: str | None) -> dict[str, set[str]]:
    out: dict[str, set[str]] = {}
    for v in variants.variants(name, tag):
        out.setdefault(v.method, set()).add(v.text)
    return out


# ---------------------------------------------------------------- Chinese
def test_traditional_name_gets_simplified_and_pinyin():
    got = _by_method(LU_ROU_FAN_HANT, "zh-Hant")
    assert LU_ROU_FAN_HANS in got["opencc_t2s"]
    assert got["pinyin"] == {"lu rou fan"}


def test_simplified_name_gets_traditional():
    got = _by_method(CHA_SHAO_HANS, "zh")
    assert CHA_SHAO_HANT in got["opencc_s2t"]
    assert got["pinyin"] == {"cha shao"}


def test_pinyin_writes_u_umlaut_as_u_with_diaeresis():
    v = {x.text for x in variants.variants("\u7eff\u8c46\u7cd5", "zh") if x.method == "pinyin"}  # mung bean cake
    assert v == {"l\u00fc dou gao"}


def test_chinese_variants_carry_their_own_language_tags():
    tags = {v.method: v.lang for v in variants.variants(LU_ROU_FAN_HANT, "yue")}
    assert tags["opencc_t2s"] == "yue-Hans"
    assert tags["pinyin"] == "zh-Latn-pinyin"


def test_a_variant_equal_to_the_name_is_not_returned():
    assert all(v.text != CHA_SHAO_HANS for v in variants.variants(CHA_SHAO_HANS, "zh-Hans"))


def test_han_text_without_a_chinese_tag_gets_no_chinese_variants():
    # Japanese kanji are not Chinese characters for conversion or pinyin
    assert variants.variants("\u5bff\u53f8", "ja") == []  # sushi
    # unknown language: Han-only text is treated as Chinese
    assert {v.method for v in variants.variants(LU_ROU_FAN_HANT, None)} >= {"opencc_t2s", "pinyin"}


# ---------------------------------------------------------------- Japanese kana (Hepburn)
@pytest.mark.parametrize(("kana", "romaji"), [
    ("\u30e9\u30fc\u30e1\u30f3", "ramen"),
    ("\u3068\u3093\u304b\u3064", "tonkatsu"),
    ("\u3061\u3083\u3093\u307d\u3093", "chanpon"),
    ("\u30ae\u30e7\u30fc\u30b6", "gyoza"),
    ("\u30c6\u30a3\u30e9\u30df\u30b9", "tiramisu"),
    ("\u304b\u3089\u3042\u3052", "karaage"),
    ("\u307e\u3063\u3061\u3083", "matcha"),
    ("\u30db\u30c3\u30c8\u30c9\u30c3\u30b0", "hottodoggu"),
    ("\u305c\u3093\u3056\u3044", "zenzai"),
    ("\u3061\u3089\u3057", "chirashi"),
])
def test_kana_hepburn(kana, romaji):
    assert variants.kana_to_hepburn(kana) == romaji
    assert [(v.text, v.lang, v.method) for v in variants.variants(kana, "ja")] == [
        (romaji, "ja-Latn-hepburn", "hepburn")]


def test_names_with_kanji_are_not_romanised():
    assert variants.kana_to_hepburn("\u3059\u304d\u713c\u304d") is None   # sukiyaki: needs a dictionary
    assert variants.variants("\u30ab\u30c4\u4e3c", "ja") == []            # katsudon


# ---------------------------------------------------------------- Korean (Revised Romanization)
@pytest.mark.parametrize(("hangul", "roman"), [
    ("\ube44\ube54\ubc25", "bibimbap"),
    ("\ubd88\uace0\uae30", "bulgogi"),
    ("\uae40\uce58", "gimchi"),
    ("\ub5a1\ubcf6\uc774", "tteokbokki"),
    ("\uc0bc\uacb9\uc0b4", "samgyeopsal"),
    ("\ub0c9\uba74", "naengmyeon"),
    ("\ub41c\uc7a5\ucc0c\uac1c", "doenjangjjigae"),
    ("\uc21c\ub450\ubd80 \ucc0c\uac1c", "sundubu jjigae"),
    ("\uc2e0\ub77c\uba74", "sillamyeon"),
])
def test_hangul_revised_romanization(hangul, roman):
    assert variants.hangul_to_rr(hangul) == roman
    assert [(v.text, v.lang, v.method) for v in variants.variants(hangul, "ko")] == [
        (roman, "ko-Latn", "revised_romanization")]


def test_a_variant_whose_script_does_not_match_its_tag_is_dropped():
    # pypinyin has no reading for this rare supplementary-plane character, so the "pinyin" would keep it
    rare = "\u997c" + chr(0x2973C)
    assert all(v.method != "pinyin" for v in variants.variants(rare, "zh"))


def test_latin_names_get_no_variants():
    assert variants.variants("Pot-au-feu", "fr") == []
