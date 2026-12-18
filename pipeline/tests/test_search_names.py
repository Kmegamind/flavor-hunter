"""#175: search-name forms (each name as written + its generated variants, with norm() keys and BCP 47 tags).
Native text is written as Unicode escapes (English-only rule for committed files)."""

from flavor_pipeline import search_names as sn
from flavor_pipeline.normalize import norm

LU_ROU_FAN_HANT = "\u6ef7\u8089\u98ef"
LU_ROU_FAN_HANS = "\u5364\u8089\u996d"
BIBIMBAP = "\ube44\ube54\ubc25"


def _forms(rows, name):
    return {(r["form"], r["lang"], r["kind"], r["method"]) for r in rows if r["name"] == name}


def test_native_name_gives_itself_and_its_variants_with_norm_keys():
    rows, step = sn.build_forms([sn.NameIn(LU_ROU_FAN_HANT, "zh-hant", "wikimedia")])
    got = _forms(rows, LU_ROU_FAN_HANT)
    assert (LU_ROU_FAN_HANT, "zh-Hant", "as_written", "as_written") in got
    assert (LU_ROU_FAN_HANS, "zh-Hans", "variant", "opencc_t2s") in got
    assert ("lu rou fan", "zh-Latn-pinyin", "variant", "pinyin") in got
    assert all(r["form_norm"] == norm(r["form"]) and r["raw_lang"] == "zh-hant" for r in rows)
    assert list(rows[0]) == sn.FORM_COLUMNS
    assert step.notes["by_method"]["pinyin"] == 1


def test_forms_with_the_same_norm_key_are_kept_once():
    rows, _ = sn.build_forms([sn.NameIn(LU_ROU_FAN_HANT, "zh", "wikimedia")])
    keys = [(r["name"], r["raw_lang"], r["form_norm"]) for r in rows]
    assert len(keys) == len(set(keys))


def test_worldcuisines_language_names_become_tags_only_when_the_script_matches():
    rows, _ = sn.build_forms([
        sn.NameIn(BIBIMBAP, "Korean", "language_name"),
        sn.NameIn("Bibimbap", "Korean", "language_name"),   # romanised text labelled Korean: tag dropped
        sn.NameIn("fish supper", "", "language_name"),       # no language given
    ])
    assert (BIBIMBAP, "ko", "as_written", "as_written") in _forms(rows, BIBIMBAP)
    assert ("bibimbap", "ko-Latn", "variant", "revised_romanization") in _forms(rows, BIBIMBAP)
    assert _forms(rows, "Bibimbap") == {("Bibimbap", None, "as_written", "as_written")}
    assert _forms(rows, "fish supper") == {("fish supper", None, "as_written", "as_written")}


def test_untagged_han_text_still_gets_chinese_variants():
    rows, _ = sn.build_forms([sn.NameIn(LU_ROU_FAN_HANS, "", "language_name")])
    assert ("lu rou fan", "zh-Latn-pinyin", "variant", "pinyin") in _forms(rows, LU_ROU_FAN_HANS)


def test_names_with_an_empty_norm_key_are_dropped_and_inputs_deduplicated():
    rows, step = sn.build_forms([sn.NameIn("!!", "", "language_name"),
                                 sn.NameIn(BIBIMBAP, "ko", "bcp47"), sn.NameIn(BIBIMBAP, "ko", "bcp47")])
    assert {r["name"] for r in rows} == {BIBIMBAP}
    assert step.rows_in == 2 and step.dropped == {"empty_norm_key": 1}
