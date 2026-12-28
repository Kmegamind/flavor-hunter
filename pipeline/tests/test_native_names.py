"""#365 (AC-11-62, AC-11-63, AC-11-64 pre-check counts): which native names count, hand corrections, published order.

A native name counts only when its language is an allowed language of the dish: the languages of its `country_code`
(seed `data/seed/places/country_languages.csv`, from CLDR), of every `region_countries` country of its region, and
`zh` for a Chinese-diaspora dish. Names that fail stay searchable as kind `alias` and generate no variants. Hand
corrections (`data/seed/native_name_corrections.json` -> `raw.native_name_corrections`) beat every Wikidata label,
and the pipeline publishes the display order `native_rank` and `native_name_none`.

Interfaces these tests fix (the implementer may ask for a change in tests.md):

- seeds: dbt seeds `country_languages` and `region_countries` in schema `seeds` (like `region_hues`);
- `flavor_pipeline.load.load(url, staging_dir, ..., native_name_corrections_path=Path)`; the default path is the
  committed file; a format error raises `LoadError` and writes nothing;
- `raw.native_name_corrections` has at least `dish_id`, `native_name`, `lang`;
- a correction's search-name forms are joined like a draft's: `raw.search_name_forms` rows with `raw_lang` = the
  correction's `lang` (built with `search_names.NameIn(name, lang, "bcp47")`);
- `marts.dish_search_names.native_rank` (smallint), `marts.dim_dish.native_name_none` (boolean), both published;
- dbt tests named `assert_search_names_native_language` (error) and `assert_native_name_corrections_known_dish`
  (warn);
- `marts.dq_summary` section `native_names` with check names `label:passed`, `label:alias`, `altlabel:passed`,
  `altlabel:alias`, `draft:passed`, `draft:alias`, `failed_pair:<country or blank>:<lang>`, `dishes_lost_native`,
  `dishes_with_native`, `native_name_none`, `corrections:applied`, `corrections:skipped`.

Every dish here is synthetic (ids `T-N*`, area prefix `T` like the other fixture dishes, English names starting
"Test"); native text is written as Unicode escapes (English-only rule, CLAUDE.md). The fixture is the staging
fixture copied outside the repo with rows appended.
"""

import csv
import json
import os
import re
import shutil
import uuid
from pathlib import Path

import psycopg
import pytest
from psycopg import sql

from flavor_pipeline import publish as pub
from flavor_pipeline import scripts
from flavor_pipeline import search_names as sn
from flavor_pipeline.dbt import run_dbt, target_dir
from flavor_pipeline.load import LoadError, load
from flavor_pipeline.migrate import migrate
from flavor_pipeline.normalize import key, norm

HERE = Path(__file__).parent
REPO = HERE.parents[1]
STAGING_FIXTURES = HERE / "fixtures" / "staging"
PLACES = REPO / "data" / "seed" / "places"
COUNTRY_LANGUAGES = PLACES / "country_languages.csv"
REGION_COUNTRIES = PLACES / "region_countries.csv"
REGION_HUES = PLACES / "region_hues.csv"
CORRECTIONS = REPO / "data" / "seed" / "native_name_corrections.json"
SEED_CATALOG = REPO / "data" / "seed" / "catalog"

MSI = "Malaysia, Singapore, Indonesia"
FIVE_REGIONS = {
    MSI: {"MY", "SG", "ID"},
    "Myanmar, Cambodia, Laos": {"MM", "KH", "LA"},
    "Greece & Cyprus": {"GR", "CY"},
    "Gulf, Iraq, Yemen": {"SA", "AE", "KW", "QA", "BH", "OM", "IQ", "YE"},
    "UK & Ireland": {"GB", "IE"},
}

# ------------------------------------------------------------------------------------------- native text (escaped)
RAMEN_KATA = "\u30e9\u30fc\u30e1\u30f3"                    # ja
LAMIAN_HANS = "\u62c9\u9762"                               # zh, pinyin "la mian"
HUMMUS_AR = "\u062d\u0645\u0635"                           # ar
HUMMUS_HE = "\u05d7\u05d5\u05de\u05d5\u05e1"               # he
KHAO_MAN_KAI = "\u0e02\u0e49\u0e32\u0e27\u0e21\u0e31\u0e19\u0e44\u0e01\u0e48"  # th
CHENPI_JI_HANS = "\u9648\u76ae\u9e21"                      # zh-hans
YIDALI_MIAN_BING = "\u610f\u5927\u5229\u9762\u997c"        # zh, pinyin "yi da li mian bing"
BABA_GHANOUJ = "\u0628\u0627\u0628\u0627 \u063a\u0646\u0648\u062c"  # ar, pinned on a dish with no country
YISHI_MIAN_BING = "\u610f\u5f0f\u9762\u997c"              # zh-Hans, the pinned correction on the IT-inspired dish
BORSCHT = "\u0431\u043e\u0440\u0449"                       # uk label, ru alt label (same key)
BORSCHT_RU = "\u0443\u043a\u0440\u0430\u0438\u043d\u0441\u043a\u0438\u0439 \u0431\u043e\u0440\u0449"  # ru label
MANDU_KO = "\ub9cc\ub450"                                  # ko
JIAOZI = "\u997a\u5b50"                                    # zh, pinyin "jiao zi"
HAINAN_HANS = "\u6d77\u5357\u9e21\u996d"                   # zh label and the zh-Hans correction, "hai nan ji fan"
LAKSA_FA = "\u0644\u0627\u06a9\u0633\u0627"                # fa
DAL_BN = "\u09a1\u09be\u09b2"                              # bn (the correction)
DAL_MAKHANI_HI = "\u0926\u093e\u0932 \u092e\u0916\u0928\u0940"  # hi alt label (main language of IN)
MASUR_DAL_BN = "\u09ae\u09b8\u09c1\u09b0 \u09a1\u09be\u09b2"    # bn label
PARUPPU_TA = "\u0baa\u0bb0\u0bc1\u0baa\u0bcd\u0baa\u0bc1"       # ta label
DAL_KA_BN = "\u09a1\u09be\u09b2 \u0995"                    # bn alt label (sorts before the next)
DAL_KHA_BN = "\u09a1\u09be\u09b2 \u0996"                   # bn alt label
KOOTU_TA = "\u0b95\u0bc2\u0b9f\u0bcd\u0b9f\u0bc1"          # ta approved draft

# ------------------------------------------------------------------------------------------------ fixture dishes
# dish -> (English name, region, country code or "", qid or None)
DISHES = {
    "T-NJP/ref": ("Test noodle soup", "Japan", "JP", "Q901"),
    "T-NLB/ref": ("Test chickpea dip", "Levant", "LB", "Q902"),
    "T-NSG/ref": ("Test chicken rice", MSI, "SG", "Q903"),
    "T-NSG2/ref": ("Test hainan rice", MSI, "SG", "Q904"),
    "T-NMY/ref": ("Test curry laksa", MSI, "MY", "Q905"),
    "T-NUS1/ref": ("Test orange chicken", "Diaspora & fusion", "US", "Q906"),
    "T-NUS2/ref": ("Test spaghetti pie", "Diaspora & fusion", "US", "Q907"),
    "T-NUA/ref": ("Test beet soup", "Central/Eastern Europe & Balkans", "UA", "Q908"),
    "T-NKR/ref": ("Test dumplings", "Korea", "KR", None),
    "T-NNOC/ref": ("Test pilaf", "Central Asia & Caucasus", "", "Q910"),
    "T-NIN/ref": ("Test lentil stew", "India", "IN", "Q911"),
    "T-NBG/ref": ("Test eggplant dip", "Levant", "", None),
}
NEW_COUNTRIES = {"SG": "Singapore", "MY": "Malaysia", "UA": "Ukraine", "IN": "India", "IT": "Italy"}
# qid -> [(lang as Wikidata gives it, name)]
LABELS = {
    "Q901": [("ja", RAMEN_KATA), ("zh", LAMIAN_HANS)],
    "Q902": [("ar", HUMMUS_AR), ("he", HUMMUS_HE)],
    "Q903": [("ms", "nasi ayam"), ("th", KHAO_MAN_KAI)],
    "Q904": [("zh", HAINAN_HANS), ("ms", "nasi ayam hainan")],
    "Q905": [("ms", "laksa kari"), ("fa", LAKSA_FA)],
    "Q906": [("zh-hans", CHENPI_JI_HANS)],
    "Q907": [("zh", YIDALI_MIAN_BING)],
    "Q908": [("uk", BORSCHT), ("ru", BORSCHT_RU)],
    "Q910": [("uz", "palov sinov")],
    "Q911": [("bn", MASUR_DAL_BN), ("ta", PARUPPU_TA), ("es", "lentejas de prueba")],
}
ALTLABELS = {
    "Q908": [("ru", BORSCHT)],
    "Q911": [("hi", DAL_MAKHANI_HI), ("bn", DAL_KHA_BN), ("bn", DAL_KA_BN)],
}
# approved LLM drafts (one per dish): (dish, BCP 47 lang, name)
DRAFTS = [("T-NKR/ref", "zh", JIAOZI), ("T-NIN/ref", "ta", KOOTU_TA)]
# Chinese-diaspora (inspired by CN) and a diaspora dish inspired by IT; a no-country dish shared by two places
ORIGINS = [
    ("T-NUS1/ref", "llm_draft", "diaspora", ["CN"]),
    ("T-NUS2/ref", "llm_draft", "diaspora", ["IT"]),
    ("T-NNOC/ref", "curated", "shared", ["CN", "TR"]),
    ("T-NBG/ref", "curated", "shared", ["LB", "TR"]),
]
UNKNOWN_DISH = "T-NNOPE/ref"
FIXTURE_CORRECTIONS = [
    {"dish_id": "T-NSG2/ref", "native_name": HAINAN_HANS, "lang": "zh-Hans",
     "reason": "synthetic: Chinese label pinned as simplified Chinese", "issue": "#365"},
    {"dish_id": "T-NMY/ref", "native_name": None, "lang": None,
     "reason": "synthetic: the native name is the English name", "issue": "#365"},
    {"dish_id": "T-NIN/ref", "native_name": DAL_BN, "lang": "bn",
     "reason": "synthetic: correction outranks every label", "issue": "#365"},
    {"dish_id": UNKNOWN_DISH, "native_name": RAMEN_KATA, "lang": "ja",
     "reason": "synthetic: dish id not in the catalog", "issue": "#365"},
    # pinned (spec 5b6deb6): kept although zh fails AC-11-62 for a US dish inspired by IT
    {"dish_id": "T-NUS2/ref", "native_name": YISHI_MIAN_BING, "lang": "zh-Hans", "pinned": True,
     "reason": "synthetic: hand-reviewed name kept outside the language rule", "issue": "#365"},
    # pinned on a dish with no country (no allowed language at all): Baba ghanoush case
    {"dish_id": "T-NBG/ref", "native_name": BABA_GHANOUJ, "lang": "ar", "pinned": True,
     "reason": "synthetic: pinned name on a dish without a country", "issue": "#365"},
]
PINNED_V1 = {"OD-DI-011/ref", "OD-DI-012/ref", "OD-DI-013/ref", "ME-LEV-045/ref"}
# T-NIN/ref: the published order (AC-11-63) -> rank
IN_RANKS = {
    DAL_BN: 1,           # the correction
    DAL_MAKHANI_HI: 2,   # main language of IN (hi), an alt label
    MASUR_DAL_BN: 3,     # other allowed languages: labels, then by language tag (bn < ta)
    PARUPPU_TA: 4,
    DAL_KA_BN: 5,        # then alt labels, by name code point
    DAL_KHA_BN: 6,
    KOOTU_TA: 7,         # then approved drafts
}

# ------------------------------------------------------------------------------- AC-11-63 content (issue #365)
# dish_id -> (English name, native name or None, lang or None): the 59 rows of the #365 handoff list (version 1.0.0)
# plus 3 entries approved by the coordinator 2026-12-28 (Baba ghanoush pinned, Kapama, Kokoretsi); escaped
CONTENT_V1 = {
    'EA-JP-001/tonkotsu': ('Ramen', '\u30e9\u30fc\u30e1\u30f3', 'ja'),
    'EA-JP-004/ref': ('Soba', '\u854e\u9ea6', 'ja'),
    'EA-JP-028/ref': ('Miso soup', '\u5473\u564c\u6c41', 'ja'),
    'EA-JP-039/ref': ('Hamburg steak', '\u30cf\u30f3\u30d0\u30fc\u30b0', 'ja'),
    'EA-JP-065/ref': ('Takikomi gohan', '\u708a\u304d\u8fbc\u307f\u3054\u98ef', 'ja'),
    'EA-KR-029/ref': ('Mandu', '\ub9cc\ub450', 'ko'),
    'EA-KR-035/ref': ('Sundae', '\uc21c\ub300', 'ko'),
    'ME-CA-001/ref': ('Plov', 'palov', 'uz'),
    'ME-CA-002/ref': ('Kabuli pulao', '\u06a9\u0627\u0628\u0644\u06cc \u067e\u0644\u0648', 'fa'),
    'ME-CA-004/ref': ('Beshbarmak', '\u0431\u0435\u0448\u0431\u0430\u0440\u043c\u0430\u049b', 'kk'),
    'ME-CA-009/ref': ('Mastava', None, None),
    'ME-CA-021/ref': ('Khash', '\u056d\u0561\u0577', 'hy'),
    'ME-CA-023/ref': ('Dushbara', 'd\xfc\u015fb\u0259r\u0259', 'az'),
    'ME-CA-032/ref': ('Baursak', '\u0431\u0430\u0443\u044b\u0440\u0441\u0430\u049b', 'kk'),
    'ME-CA-033/ref': ('Bolani', '\u0628\u0648\u0644\u0627\u0646\u06cc', 'fa'),
    'ME-GULF-022/ref': ('Luqaimat', '\u0644\u0642\u064a\u0645\u0627\u062a', 'ar'),
    'ME-GULF-027/ref': ('Malawah', None, None),
    'ME-LEV-007/ref': ('Mujaddara', '\u0645\u062c\u062f\u0631\u0629', 'ar'),
    'ME-LEV-013/ref': ('Shish barak', '\u0634\u064a\u0634 \u0628\u0631\u0643', 'ar'),
    'ME-LEV-017/ref': ('Kousa mahshi', '\u0643\u0648\u0633\u0627 \u0645\u062d\u0634\u064a', 'ar'),
    'ME-LEV-039/ref': ('Sumagiyyeh', '\u0627\u0644\u0633\u0645\u0627\u0642\u064a\u0629', 'ar'),
    'ME-LEV-042/ref': ('Hummus', '\u062d\u0645\u0635', 'ar'),
    'ME-TR-008/ref': ('\u0130mam bay\u0131ld\u0131', None, None),
    'ME-TR-016/ref': ('K\xf6fte', None, None),
    'ME-TR-050/ref': ('Simit', None, None),
    'NEU-CEE-004/ref': ('Cabbage rolls', 'go\u0142\u0105bki', 'pl'),
    'NEU-CEE-017/ref': ('Borscht', '\u0431\u043e\u0440\u0449', 'uk'),
    'NEU-CEE-018/ref': ('Chicken Kyiv', '\u043a\u043e\u0442\u043b\u0435\u0442\u0430 \u043f\u043e-\u043a\u0438\u0457\u0432\u0441\u044c\u043a\u0438', 'uk'),  # noqa: E501
    'NEU-CEE-019/ref': ('Beef Stroganoff', '\u0431\u0435\u0444\u0441\u0442\u0440\u043e\u0433\u0430\u043d\u043e\u0432', 'ru'),  # noqa: E501
    'NEU-CEE-020/ref': ('Pelmeni', '\u043f\u0435\u043b\u044c\u043c\u0435\u043d\u0438', 'ru'),
    'NEU-CEE-021/ref': ('Shchi', '\u0449\u0438', 'ru'),
    'NEU-CEE-022/ref': ('Solyanka', '\u0441\u043e\u043b\u044f\u043d\u043a\u0430', 'ru'),
    'NEU-CEE-027/ref': ('\u0160altibar\u0161\u010diai', None, None),
    'NEU-CEE-053/ref': ('Rakott krumpli', None, None),
    'NEU-CEE-063/ref': ('Pirozhki', '\u043f\u0438\u0440\u043e\u0436\u043a\u0438', 'ru'),
    'NEU-CEE-064/ref': ('Blini', '\u0431\u043b\u0438\u043d\u044b', 'ru'),
    'NEU-CEE-065/ref': ('Syrniki', '\u0441\u044b\u0440\u043d\u0438\u043a\u0438', 'ru'),
    'NEU-CEE-066/ref': ('Kholodets', '\u0445\u043e\u043b\u043e\u0434\u0435\u0446', 'ru'),
    'NEU-CEE-070/ref': ('Tarator', '\u0442\u0430\u0440\u0430\u0442\u043e\u0440', 'bg'),
    'NEU-CEE-075/ref': ('Olivier salad', '\u0441\u0430\u043b\u0430\u0442 \u041e\u043b\u0438\u0432\u044c\u0435', 'ru'),
    'NEU-CEE-076/ref': ('Vinegret', '\u0432\u0438\u043d\u0435\u0433\u0440\u0435\u0442', 'ru'),
    'NEU-UK-001/ref': ('Fish and chips', None, None),
    'OD-DI-002/ref': ('Chicken tikka masala', None, None),
    'OD-DI-006/ref': ("General Tso's chicken", '\u5de6\u5b97\u68e0\u9e21', 'zh-Hans'),
    'OD-DI-011/ref': ('Egg foo young', '\u8299\u84c9\u86cb', 'zh-Hans'),
    'OD-DI-012/ref': ('Mongolian beef', '\u8499\u53e4\u725b\u8089', 'zh-Hans'),
    'OD-DI-013/ref': ('Lemon chicken', '\u897f\u67e0\u9e21', 'zh-Hans'),
    'SA-IN-014/ref': ('Rogan josh', '\u0930\u094b\u0917\u0928 \u091c\u094b\u0936', 'hi'),
    'SA-IN-092/ref': ('Akuri', None, None),
    'SA-IN-146/ref': ('Jalebi', '\u091c\u0932\u0947\u092c\u0940', 'hi'),
    'SA-IN-151/ref': ('Kulfi', '\u0915\u0941\u0932\u094d\u092b\u093c\u0940', 'hi'),
    'SEA-MSI-002/ref': ('Laksa', None, None),
    'SEA-MSI-006/ref': ('Hainanese chicken rice', '\u6d77\u5357\u9e21\u996d', 'zh-Hans'),
    'SEA-MSI-009/ref': ('Nasi kandar', None, None),
    'SEA-MSI-010/ref': ('Roti canai', None, None),
    'SEA-MSI-014/ref': ('Nasi kerabu', None, None),
    'SEA-TH-044/ref': ('Yen ta fo', '\u0e40\u0e22\u0e47\u0e19\u0e15\u0e32\u0e42\u0e1f', 'th'),
    'SEU-FR-031/ref': ('Steak tartare', None, None),
    'SEU-GR-038/ref': ('Galaktoboureko', '\u03b3\u03b1\u03bb\u03b1\u03ba\u03c4\u03bf\u03bc\u03c0\u03bf\u03cd\u03c1\u03b5\u03ba\u03bf', 'el'),  # noqa: E501
    'ME-LEV-045/ref': ('Baba ghanoush', '\u0628\u0627\u0628\u0627 \u063a\u0646\u0648\u062c', 'ar'),
    'NEU-CEE-046/ref': ('Kapama', '\u043a\u0430\u043f\u0430\u043c\u0430', 'bg'),
    'SEU-GR-040/ref': ('Kokoretsi', '\u03ba\u03bf\u03ba\u03bf\u03c1\u03ad\u03c4\u03c3\u03b9', 'el'),
}


def _admin_url() -> str | None:
    from flavor_pipeline.database import resolve_database_url

    if os.environ.get("FH_TEST_DATABASE_URL"):
        return os.environ["FH_TEST_DATABASE_URL"]
    try:
        return resolve_database_url()
    except LookupError:
        return None


def _results() -> dict[str, dict]:
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"]: r for r in results["results"]}


def _status_of(results: dict[str, dict], test_name: str) -> list[str]:
    """Statuses of the singular dbt test `test_name` (unique id `test.flavor_hunter.<name>`)."""
    return [r["status"] for uid, r in results.items() if uid.split(".")[0] == "test" and uid.split(".")[2] == test_name]


def _read_csv(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    with path.open(newline="", encoding="utf-8") as f:
        r = csv.DictReader(f)
        return list(r.fieldnames or []), list(r)


def _append_csv(path: Path, rows: list[dict]) -> None:
    header, _ = _read_csv(path)
    text = path.read_bytes().decode("utf-8")
    eol = "\r\n" if "\r\n" in text else "\n"   # keep the file's own line ending (the staging CSVs use CRLF)
    if text and not text.endswith("\n"):
        path.write_bytes((text + eol).encode("utf-8"))
    with path.open("a", newline="", encoding="utf-8") as f:
        w = csv.writer(f, lineterminator=eol)
        for r in rows:
            w.writerow(["" if r.get(h) is None else r.get(h) for h in header])


def _bool(b: bool) -> str:
    return "true" if b else "false"


def make_staging(dest: Path) -> Path:
    """The staging fixture copied to `dest` with the synthetic #365 dishes appended to every file they need."""
    shutil.copytree(STAGING_FIXTURES, dest)
    _, cat = _read_csv(dest / "catalog_dishes.csv")
    base = next(r for r in cat if r["dish_id"] == "T-1/ref")
    _, items = _read_csv(dest / "wikidata_items.csv")
    item_base = next(r for r in items if r["qid"] == "Q1")
    names = dict(NEW_COUNTRIES)
    dishes, wd, matches = [], [], []
    for dish_id, (name, region, cc, qid) in DISHES.items():
        dishes.append({**base, "dish_id": dish_id, "concept_id": dish_id.split("/")[0], "canonical_name": name,
                       "variant_label": "", "name_norm": norm(name), "name_key": key(name), "region": region,
                       "subregion": "National", "country_code": cc,
                       "country_name": names.get(cc, {"JP": "Japan", "LB": "Lebanon", "US": "United States",
                                                      "KR": "South Korea"}.get(cc, "")),
                       # a dish without a country is `shared` (AC-11-61, the widened assert_catalog_dish_has_country);
                       # country_source plays no part in the allowed languages (AC-11-62: country_code,
                       # region_countries, diaspora origin), so T-NNOC still has none and T-NBG stays the exemption case
                       "country_source": "prototype" if cc else "shared"})
        if qid:
            codes = [cc] if cc else []
            wd.append({**item_base, "qid": qid, "label": name, "name_norm": norm(name), "name_key": key(name),
                       "sitelinks": "3", "enwiki": "", "aliases": "[]", "alias_count": "0",
                       "countries_raw": json.dumps(codes), "country_codes": json.dumps(codes),
                       "country_names": json.dumps([names.get(c, c) for c in codes]),
                       "country_region_hints": "[]", "countries_unmapped": "[]", "cuisines": "[]",
                       "materials": "[]", "categories": "[]", "course_group": "main_like"})
            matches.append({"matcher_version": "match-v1", "source": "wikidata", "dish_id": dish_id,
                            "external_id": qid, "external_name": name, "tier": "exact", "tier_rank": "1",
                            "is_counted": "true", "score": "100.0", "via": "name=name",
                            "country_agree": "same_country" if cc else "unknown", "is_best_for_dish": "true",
                            "is_best_for_external": "true"})
    _append_csv(dest / "catalog_dishes.csv", dishes)
    _append_csv(dest / "wikidata_items.csv", wd)
    _append_csv(dest / "external_match_candidates.csv", matches)
    _append_csv(dest / "countries.csv", [{"iso2": c, "display_name": n, "n_catalog": "1", "n_worldcuisines": "0",
                                          "n_wikidata": "0"} for c, n in NEW_COUNTRIES.items()])
    lab = [{"qid": q, "source": "wikidata", "lang": lg, "native_name": n, "licence": "CC0 1.0"}
           for q, ls in LABELS.items() for lg, n in ls]
    alt = [{"qid": q, "source": "wikidata", "lang": lg, "native_name": n, "licence": "CC0 1.0"}
           for q, ls in ALTLABELS.items() for lg, n in ls]
    _append_csv(dest / "wikidata_native_labels.csv", lab)
    _append_csv(dest / "wikidata_native_altlabels.csv", alt)
    _append_csv(dest / "native_name_drafts.csv", [
        {"dish_id": d, "source": "llm_draft", "lang": lg, "native_name": n, "model": "test-model",
         "prompt_version": "native-v1"} for d, lg, n in DRAFTS])
    _append_csv(dest / "dish_origins.csv", [
        {"dish_id": d, "source": src, "origin_kind": kind, "inspired_by": json.dumps(insp),
         "origin_story": "" if src == "curated" else "A dish first cooked by migrants for local diners.",
         "origin_blurb": "" if src == "curated" else "Migrant cooking adapted for local diners.",
         "version": "fixture-v1" if src == "curated" else "origin-v1",
         "model": "" if src == "curated" else "deepseek-flash",
         "prompt_version": "" if src == "curated" else "origin-v1"} for d, src, kind, insp in ORIGINS])
    _, existing = _read_csv(dest / "search_name_forms.csv")
    have = {(r["name"], r["raw_lang"]) for r in existing}
    forms, _ = sn.build_forms([
        *(sn.NameIn(r["native_name"], r["lang"], "wikimedia") for r in lab + alt),
        *(sn.NameIn(n, lg, "bcp47") for _, lg, n in DRAFTS),
        *(sn.NameIn(c["native_name"], c["lang"], "bcp47") for c in FIXTURE_CORRECTIONS if c["native_name"]),
    ])
    _append_csv(dest / "search_name_forms.csv", [f for f in forms if (f["name"], f["raw_lang"]) not in have])
    return dest


def write_corrections(path: Path, corrections: list[dict], version: str = "1.0.0") -> Path:
    path.write_text(json.dumps({"version": version, "source": "flavor_hunter_native_name_corrections",
                                "description": "synthetic test corrections", "corrections": corrections},
                               ensure_ascii=False, indent=2), encoding="utf-8")
    return path


# =============================================================================================== seed files (no DB)


def _country_languages() -> dict[str, list[str]]:
    assert COUNTRY_LANGUAGES.exists(), f"{COUNTRY_LANGUAGES.relative_to(REPO)} does not exist yet"
    header, rows = _read_csv(COUNTRY_LANGUAGES)
    assert header == ["country_code", "languages", "source", "note"]
    return {r["country_code"]: r["languages"].split(";") for r in rows}


def test_country_languages_seed_shape():
    """AC-11-62: one row per upper-case ISO alpha-2 code; languages are lower-case primary subtags separated by `;`;
    the source names CLDR and its version; a hand-added language says why in `note` (Cantonese for HK and MO)."""
    _country_languages()
    _, rows = _read_csv(COUNTRY_LANGUAGES)
    codes = [r["country_code"] for r in rows]
    assert len(codes) == len(set(codes)), "a country appears more than once"
    for r in rows:
        assert len(r["country_code"]) == 2 and r["country_code"].isupper() and r["country_code"].isalpha(), r
        langs = r["languages"].split(";")
        assert langs and all(lg and lg == lg.lower() and lg.isalpha() and 2 <= len(lg) <= 3 for lg in langs), r
        assert len(langs) == len(set(langs)), r
        assert "cldr" in r["source"].lower() and any(ch.isdigit() for ch in r["source"]), r
    by = {r["country_code"]: r for r in rows}
    for c in ("HK", "MO"):
        assert "yue" in by[c]["languages"].split(";"), f"{c}: Cantonese (yue) is a hand addition"
        assert by[c]["note"].strip(), f"{c}: the hand-added yue needs a note"


@pytest.mark.parametrize(("country", "main", "includes", "excludes"), [
    ("JP", "ja", [], ["zh"]),
    ("KR", "ko", [], ["zh"]),
    ("CN", "zh", [], []),
    ("UA", "uk", [], ["ru"]),        # Borscht: the Ukrainian name, never the Russian label
    ("LB", "ar", [], ["he"]),        # Hummus
    ("IN", "hi", ["bn", "ta"], ["fa"]),  # Rogan josh, Jalebi: Hindi, not Persian or Arabic
    ("TH", "th", [], ["zh"]),        # Yen ta fo
    ("MY", "ms", [], ["fa", "th"]),  # Laksa, Hainanese chicken rice
    ("SG", None, ["zh", "ms"], ["th"]),
    ("US", "en", [], ["es"]),        # Spanish is not official in the US in CLDR: those labels become aliases
    ("TR", "tr", [], ["ar"]),
])
def test_country_languages_seed_values(country, main, includes, excludes):
    """AC-11-62: CLDR official / de facto official / official regional languages, the main one first."""
    langs = _country_languages()
    assert country in langs, f"{country} has no country_languages row"
    if main:
        assert langs[country][0] == main, f"{country}: main language {langs[country][0]!r}, expected {main!r}"
    for lg in includes:
        assert lg in langs[country], f"{country}: {lg} missing"
    for lg in excludes:
        assert lg not in langs[country], f"{country}: {lg} must not be listed"


def test_region_countries_seed_is_exactly_the_five_regions():
    """AC-11-62: the five multi-country regions with exactly their countries; each region is a catalog region."""
    assert REGION_COUNTRIES.exists(), f"{REGION_COUNTRIES.relative_to(REPO)} does not exist yet"
    header, rows = _read_csv(REGION_COUNTRIES)
    assert header == ["region", "country_code", "source"]
    got: dict[str, set[str]] = {}
    for r in rows:
        got.setdefault(r["region"], set()).add(r["country_code"])
    assert got == FIVE_REGIONS
    assert len(rows) == sum(len(v) for v in FIVE_REGIONS.values()), "a region_countries row is repeated"
    _, hues = _read_csv(REGION_HUES)
    assert set(got) <= {h["region"] for h in hues}, "a region_countries region is not a catalog region"


@pytest.fixture(scope="module")
def seed_catalog_countries() -> dict[str, str]:
    """dish_id -> country code of every seed-catalog dish that has one (the staged code, else the reviewed
    dish_origins.csv place code)."""
    from flavor_pipeline.staging import catalog as st_catalog

    raw = st_catalog.load_csv(SEED_CATALOG / "dishes.csv")
    rows, _, _ = st_catalog.stage(raw, st_catalog.load_country_codes(SEED_CATALOG / "catalog-meta.json"))
    out = {r["dish_id"]: r["country_code"] for r in rows if r["country_code"]}
    _, origins = _read_csv(SEED_CATALOG / "dish_origins.csv")
    for o in origins:
        if o["place_code"].strip() and o["dish_id"] not in out:
            out[o["dish_id"]] = o["place_code"].strip()
    return out


def test_country_languages_covers_every_catalog_and_region_country(seed_catalog_countries):
    """AC-11-62: every catalog dish's country and every region_countries code has a row (else the build stops)."""
    langs = _country_languages()
    _, rows = _read_csv(REGION_COUNTRIES)
    needed = set(seed_catalog_countries.values()) | {r["country_code"] for r in rows}
    missing = sorted(needed - set(langs))
    assert missing == [], f"no country_languages row for {missing}"


def test_cldr_attribution_is_recorded():
    """Implementation note (#365 brief): CLDR data is under the Unicode License v3; the seed folder says so."""
    texts = [p.read_text(encoding="utf-8") for p in (REPO / "data" / "seed").glob("**/*")
             if p.is_file() and (p.name in ("LICENSE", "README.md") or p.suffix == ".md")]
    assert any("CLDR" in t and "Unicode" in t for t in texts), "no CLDR / Unicode License attribution in data/seed"


# ====================================================================================== committed corrections file


def _committed() -> dict:
    assert CORRECTIONS.exists(), f"{CORRECTIONS.relative_to(REPO)} does not exist yet"
    return json.loads(CORRECTIONS.read_bytes().decode("utf-8"))


def test_committed_corrections_header():
    """AC-11-63: a semver version, bumped from 1.0.0 since the 3 entries were added (the version changes on every
    change), the fixed source name, a description and a list of corrections."""
    doc = _committed()
    assert re.fullmatch(r"\d+\.\d+\.\d+", doc["version"]), doc["version"]
    assert tuple(map(int, doc["version"].split("."))) > (1, 0, 0)
    assert doc["source"] == "flavor_hunter_native_name_corrections"
    assert isinstance(doc["description"], str) and doc["description"].strip()
    assert isinstance(doc["corrections"], list)


def test_committed_corrections_are_the_62_dishes_with_47_names_and_15_nulls():
    """AC-11-63 content: exactly the 59 dish ids of the native-name scan plus the 3 approved additions (62), 47
    names, 15 `null`, issue #365 each,
    one entry per dish, a reason on every entry, `lang` set exactly when there is a name."""
    entries = _committed()["corrections"]
    ids = [e["dish_id"] for e in entries]
    assert len(ids) == len(set(ids)), "a dish_id appears twice"
    assert set(ids) == set(CONTENT_V1)
    assert len(entries) == 62
    assert sum(1 for e in entries if e["native_name"] is None) == 15
    assert sum(1 for e in entries if isinstance(e["native_name"], str)) == 47
    for e in entries:
        assert e["issue"] == "#365", e["dish_id"]
        assert isinstance(e["reason"], str) and e["reason"].strip(), e["dish_id"]
        assert (e["lang"] is None) == (e["native_name"] is None), e["dish_id"]
        assert set(e) >= {"dish_id", "native_name", "lang", "reason", "issue"}, e["dish_id"]


def test_committed_corrections_match_the_handoff_list():
    """AC-11-63: each name and language tag is the #365 handoff list's (decoded)."""
    got = {e["dish_id"]: (e["native_name"], e["lang"]) for e in _committed()["corrections"]}
    want = {d: (n, lg) for d, (_, n, lg) in CONTENT_V1.items()}
    diff = {d: (got.get(d), want[d]) for d in want if got.get(d) != want[d]}
    assert diff == {}


def test_committed_corrections_pin_exactly_the_four_reviewed_entries():
    """AC-11-63 (spec 5b6deb6): `pinned: true` on exactly OD-DI-011, OD-DI-012, OD-DI-013 (Lemon chicken keeps its
    reviewed `shared` origin) and ME-LEV-045 Baba ghanoush (no country yet; coordinator 2026-12-28); every other entry
    has no `pinned` or `pinned: false`; pinned is a boolean."""
    entries = _committed()["corrections"]
    assert all(isinstance(e.get("pinned", False), bool) for e in entries)
    assert {e["dish_id"] for e in entries if e.get("pinned", False)} == PINNED_V1
    assert all(e["native_name"] is not None for e in entries if e.get("pinned", False))


def test_committed_corrections_are_plain_utf8_not_escapes():
    """Coordinator answer 4 (2026-12-28, binding; overrides the ASCII sentence of AC-11-63): the file is plain UTF-8
    with the names in their own script, not `\\u` escapes."""
    _committed()
    raw = CORRECTIONS.read_bytes()
    assert b"\\u" not in raw, "names are written as \\u escapes; the coordinator asked for plain UTF-8"
    assert RAMEN_KATA.encode("utf-8") in raw


def test_committed_corrections_pass_the_format_rules():
    """AC-11-63 + AC-08-22: every name's script matches its tag, and no name has the English name's search key
    (that case is written as null)."""
    for e in _committed()["corrections"]:
        if e["native_name"] is None:
            continue
        assert e["native_name"].strip() == e["native_name"] and e["native_name"], e["dish_id"]
        assert scripts.script_matches(e["native_name"], e["lang"]), (e["dish_id"], e["lang"])
        english = CONTENT_V1[e["dish_id"]][0]
        assert key(e["native_name"]) != key(english), e["dish_id"]


def test_committed_corrections_languages_are_allowed_for_their_dish(seed_catalog_countries):
    """AC-11-62 for corrections (the build stops otherwise): each correction's language is a language of the dish's
    country or of its region's countries, plus zh for a Chinese-diaspora dish by its reviewed row in
    data/seed/catalog/dish_origins.csv (origin_kind diaspora or fusion, inspired_by with CN, TW, HK or MO); no
    blanket allowance by dish id. Only a pinned entry is exempt (spec 5b6deb6)."""
    langs = _country_languages()
    _, rc = _read_csv(REGION_COUNTRIES)
    _, origins = _read_csv(SEED_CATALOG / "dish_origins.csv")
    reviewed = {o["dish_id"]: o["origin_kind"] in ("diaspora", "fusion")
                and bool({"CN", "TW", "HK", "MO"} & set(o["inspired_by"].split(";"))) for o in origins}
    from flavor_pipeline.staging import catalog as st_catalog

    regions = {r["dish_id"]: r["region"] for r in st_catalog.load_csv(SEED_CATALOG / "dishes.csv")}
    bad = []
    for e in _committed()["corrections"]:
        if e["lang"] is None:
            continue
        d = e["dish_id"]
        allowed = set(langs.get(seed_catalog_countries.get(d, ""), []))
        for r in rc:
            if r["region"] == regions.get(d):
                allowed |= set(langs.get(r["country_code"], []))
        if reviewed.get(d, False):
            allowed.add("zh")
        if e.get("pinned", False):
            continue
        if e["lang"].split("-")[0].lower() not in allowed:
            bad.append((d, e["lang"], sorted(allowed)))
    assert bad == []


# ================================================================================================= database tests


def _require_admin() -> str:
    from flavor_pipeline.database import with_dbname

    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    return with_dbname(admin, "postgres")


def _create_db(admin: str, suffix: str, template: str | None = None) -> str:
    name = f"fh_test_{uuid.uuid4().hex[:8]}_{suffix}"
    try:
        with psycopg.connect(admin, autocommit=True) as c:
            if template:
                c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name),
                                                                         sql.Identifier(template)))
            else:
                c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    return name


def _drop_db(admin: str, name: str) -> None:
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


# --------------------------------------------------------------------------------- load: AC-11-63 file -> raw


@pytest.fixture(scope="module")
def migrated():
    """(admin url, url) of a migrated database (no load yet)."""
    from flavor_pipeline.database import with_dbname

    admin = _require_admin()
    name = _create_db(admin, "nnload")
    try:
        url = with_dbname(admin, name)
        migrate(url)
        yield admin, url
    finally:
        _drop_db(admin, name)


def _raw_corrections(url: str) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute("select dish_id, native_name, lang from raw.native_name_corrections "
                         "order by dish_id collate \"C\"").fetchall()


def test_load_refills_raw_corrections_from_the_committed_file_by_default(migrated):
    """AC-11-63: `load` fills raw.native_name_corrections from data/seed/native_name_corrections.json: 62 rows,
    15 with no name."""
    _, url = migrated
    load(url, STAGING_FIXTURES)
    rows = _raw_corrections(url)
    assert len(rows) == 62
    assert sum(1 for r in rows if r[1] is None) == 15
    assert {r[0] for r in rows} == set(CONTENT_V1)


def test_an_entry_removed_from_the_file_leaves_raw_on_the_next_load(migrated, tmp_path):
    """AC-11-63: the file is the only source: the table is refilled, not appended to."""
    _, url = migrated
    two = write_corrections(tmp_path / "two.json", FIXTURE_CORRECTIONS[:2])
    load(url, STAGING_FIXTURES, native_name_corrections_path=two)
    assert [r[0] for r in _raw_corrections(url)] == sorted(c["dish_id"] for c in FIXTURE_CORRECTIONS[:2])
    one = write_corrections(tmp_path / "one.json", FIXTURE_CORRECTIONS[1:2])
    load(url, STAGING_FIXTURES, native_name_corrections_path=one)
    assert [r[0] for r in _raw_corrections(url)] == [FIXTURE_CORRECTIONS[1]["dish_id"]]


GOOD = {"dish_id": "T-NJP/ref", "native_name": RAMEN_KATA, "lang": "ja", "reason": "synthetic", "issue": "#365"}
FORMAT_ERRORS = {
    "repeated_dish_id": [GOOD, {**GOOD, "native_name": "\u3089\u30fc\u3081\u3093"}],
    "blank_name": [{**GOOD, "native_name": "  "}],
    "script_does_not_match_lang": [{**GOOD, "lang": "ko"}],
    "lang_without_name": [{**GOOD, "native_name": None}],
    "name_without_lang": [{**GOOD, "lang": None}],
    "blank_reason": [{**GOOD, "reason": " "}],
    "blank_issue": [{**GOOD, "issue": ""}],
    "missing_reason": [{k: v for k, v in GOOD.items() if k != "reason"}],
    # spec 5b6deb6: `pinned: true` only on a string entry
    "pinned_null_entry": [{**GOOD, "native_name": None, "lang": None, "pinned": True}],
}


@pytest.mark.parametrize("case", list(FORMAT_ERRORS))
def test_a_format_error_stops_the_load_before_writing(migrated, tmp_path, case):
    """AC-11-63: a repeated dish_id, a blank name, a script that does not match the tag, lang without a name or a
    name without lang, a blank reason or issue: `load` raises and raw keeps the previous load."""
    _, url = migrated
    good = write_corrections(tmp_path / "good.json", FIXTURE_CORRECTIONS[:1])
    load(url, STAGING_FIXTURES, native_name_corrections_path=good)
    before = _raw_corrections(url)
    bad = write_corrections(tmp_path / f"{case}.json", FORMAT_ERRORS[case])
    with pytest.raises(LoadError):
        load(url, STAGING_FIXTURES, native_name_corrections_path=bad)
    assert _raw_corrections(url) == before


# ------------------------------------------------------------------------- the fixture build (AC-11-62, AC-11-63)


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    """(admin, name, staging dir, dbt exit code, results): the staging fixture + the synthetic dishes + the fixture
    corrections after one `dbt build`, then the publish (only when the build passed)."""
    from flavor_pipeline.database import with_dbname

    admin = _require_admin()
    tmp = tmp_path_factory.mktemp("native")
    staging = make_staging(tmp / "staging")
    corrections = write_corrections(tmp / "corrections.json", FIXTURE_CORRECTIONS)
    name = _create_db(admin, "native")
    try:
        url = with_dbname(admin, name)
        migrate(url)
        load(url, staging, native_name_corrections_path=corrections)
        code = run_dbt(["build"], url)
        results = _results()
        if code == 0:
            pub.publish(url, gates_exit_code=0)
        yield admin, name, staging, code, results
    finally:
        _drop_db(admin, name)


@pytest.fixture
def url(built):
    from flavor_pipeline.database import with_dbname

    admin, name, _, code, results = built
    failed = sorted(uid for uid, r in results.items() if r["status"] in ("fail", "error"))
    assert code == 0, f"dbt build failed on the #365 fixture: {failed[:10]}"
    return with_dbname(admin, name)


@pytest.fixture
def clone(built):
    from flavor_pipeline.database import with_dbname

    admin, template, _, code, _ = built
    assert code == 0, "the clean fixture build must pass before broken rows can prove anything"
    name = _create_db(admin, "nnbroken", template=template)
    try:
        yield with_dbname(admin, name)
    finally:
        _drop_db(admin, name)


def _names(url: str, dish_id: str, table: str = "marts.dish_search_names") -> dict[str, tuple]:
    """name -> (kind, lang, source, native_rank) of one dish."""
    with psycopg.connect(url) as c:
        rows = c.execute(sql.SQL("select name, kind, lang, source, native_rank from {} where dish_id = %s").format(
            sql.SQL(table)), (dish_id,)).fetchall()
    return {r[0]: tuple(r[1:]) for r in rows}


def _keys(url: str, dish_id: str) -> set[str]:
    with psycopg.connect(url) as c:
        return {r[0] for r in c.execute("select name_norm from marts.dish_search_names where dish_id = %s",
                                        (dish_id,)).fetchall()}


def test_clean_build_passes_with_the_language_test_and_only_warns_for_the_unknown_dish(built):
    """AC-11-62 + AC-11-63: the fixture builds; `assert_search_names_native_language` runs and passes; the
    correction for a dish id not in the catalog is skipped and listed by the warn-only
    `assert_native_name_corrections_known_dish`, which never stops the build."""
    _, _, _, code, results = built
    assert _status_of(results, "assert_search_names_native_language") == ["pass"]
    assert _status_of(results, "assert_native_name_corrections_known_dish") == ["warn"]
    assert code == 0


def test_seeds_are_loaded_by_the_build(url):
    """AC-11-62: both seed files are part of the build (dbt seeds in schema `seeds`)."""
    _, cl = _read_csv(COUNTRY_LANGUAGES)
    _, rc = _read_csv(REGION_COUNTRIES)
    with psycopg.connect(url) as c:
        assert c.execute("select count(*) from seeds.country_languages").fetchone()[0] == len(cl)
        assert c.execute("select count(*) from seeds.region_countries").fetchone()[0] == len(rc)


def test_jp_dish_keeps_only_the_japanese_label(url):
    """AC-11-62: a JP dish with `ja` and `zh` labels: only `ja` is native; the `zh` label is an alias (source kept,
    still a search key) and no variant (pinyin, traditional) is generated from it."""
    n = _names(url, "T-NJP/ref")
    assert n[RAMEN_KATA][0] == "native"
    assert n[LAMIAN_HANS][:1] == ("alias",) and n[LAMIAN_HANS][2] == "wikidata"
    assert norm(LAMIAN_HANS) in _keys(url, "T-NJP/ref")
    assert "la mian" not in _keys(url, "T-NJP/ref"), "a variant was generated from a failing name"
    assert not any(v[0] == "variant" and v[1] and v[1].startswith("zh") for v in n.values())


def test_lb_dish_hebrew_label_is_an_alias(url):
    """AC-11-62: Hummus case: the `he` label on a LB dish is an alias, the `ar` label is native."""
    n = _names(url, "T-NLB/ref")
    assert n[HUMMUS_AR][0] == "native"
    assert n[HUMMUS_HE][0] == "alias"


def test_sg_dish_counts_malay_through_its_region_and_not_thai(url):
    """AC-11-62: an SG dish of region "Malaysia, Singapore, Indonesia": `ms` native, `th` alias."""
    n = _names(url, "T-NSG/ref")
    assert n["nasi ayam"][0] == "native"
    assert n[KHAO_MAN_KAI][0] == "alias"


def test_chinese_diaspora_dish_counts_zh_and_an_italian_diaspora_dish_does_not(url):
    """AC-11-62: a US diaspora dish inspired by CN keeps its `zh-hans` label; one inspired by IT does not."""
    assert _names(url, "T-NUS1/ref")[CHENPI_JI_HANS][0] == "native"
    n2 = _names(url, "T-NUS2/ref")
    assert n2[YIDALI_MIAN_BING][0] == "alias"
    assert "yi da li mian bing" not in _keys(url, "T-NUS2/ref")


def test_a_pinned_correction_passes_the_language_rule_but_exempts_nothing_else(url):
    """AC-11-63 pinned (spec 5b6deb6): a pinned zh-Hans correction on a US dish inspired by IT is native (rank 1,
    source catalog) although zh fails AC-11-62 there; the dish's own zh Wikidata label stays an alias. (An unpinned
    wrong-language correction stops the build: test_a_bad_correction_stops_the_build[wrong_language].)"""
    n = _names(url, "T-NUS2/ref")
    assert n[YISHI_MIAN_BING] == ("native", "zh-Hans", "catalog", 1)
    assert n[YIDALI_MIAN_BING][0] == "alias" and n[YIDALI_MIAN_BING][3] is None
    assert [k for k, v in n.items() if v[0] == "native"] == [YISHI_MIAN_BING]


def test_a_pinned_correction_counts_on_a_dish_with_no_country(url):
    """AC-11-63 pinned (Baba ghanoush case): a dish with no country and a region outside region_countries has no
    allowed language, yet its pinned correction is its rank-1 native name."""
    n = _names(url, "T-NBG/ref")
    assert n[BABA_GHANOUJ] == ("native", "ar", "catalog", 1)


def test_ua_dish_keeps_ukrainian_and_a_shared_key_goes_to_the_native_name(url):
    """AC-11-62: a UA dish with `ru` and `uk` labels: only `uk` is native. The `ru` alt label with the same key as
    the `uk` label loses the key to it (every other name wins over a failing one)."""
    n = _names(url, "T-NUA/ref")
    assert n[BORSCHT][0] == "native" and n[BORSCHT][1] == "uk"
    assert n[BORSCHT_RU][0] == "alias"
    assert [v[0] for k, v in n.items() if norm(k) == norm(BORSCHT)] == ["native"]


def test_a_failing_draft_is_an_alias_and_a_passing_draft_is_native(url):
    """AC-11-62: approved LLM drafts follow the same rule: `zh` on a KR dish is an alias (source llm_draft kept, no
    variants); `ta` on an IN dish is native."""
    n = _names(url, "T-NKR/ref")
    assert n[JIAOZI][0] == "alias" and n[JIAOZI][2] == "llm_draft"
    assert not any(v[0] == "native" for v in n.values())
    assert "jiao zi" not in _keys(url, "T-NKR/ref")
    k = _names(url, "T-NIN/ref")[KOOTU_TA]
    assert k[0] == "native" and k[2] == "llm_draft"


def test_a_dish_with_no_allowed_language_has_no_native_name(url):
    """AC-11-62: no country and a region outside region_countries: no Wikidata or draft native name."""
    n = _names(url, "T-NNOC/ref")
    assert "palov sinov" in n and n["palov sinov"][0] == "alias"
    assert not any(v[0] == "native" for v in n.values())


def test_native_name_candidates_keep_only_passing_names(url):
    """AC-11-62: int_dish_native_name_candidates holds no name that fails the rule."""
    failing = {LAMIAN_HANS, HUMMUS_HE, KHAO_MAN_KAI, YIDALI_MIAN_BING, BORSCHT_RU, "palov sinov", LAKSA_FA,
               "lentejas de prueba"}
    with psycopg.connect(url) as c:
        names = {r[0] for r in c.execute("select native_name from intermediate.int_dish_native_name_candidates "
                                         "where dish_id like 'T-N%'").fetchall()}
    assert names & failing == set()
    assert {RAMEN_KATA, HUMMUS_AR, "nasi ayam", CHENPI_JI_HANS, BORSCHT} <= names


def test_correction_outranks_a_wikidata_label_with_the_same_key_and_its_language_wins(url):
    """AC-11-63: the correction is kind native, source catalog, its own lang (zh-Hans, not the label's zh), rank 1;
    its script variants are generated like those of any native name."""
    n = _names(url, "T-NSG2/ref")
    assert n[HAINAN_HANS] == ("native", "zh-Hans", "catalog", 1)
    assert [k for k in n if norm(k) == norm(HAINAN_HANS)] == [HAINAN_HANS]
    assert "hai nan ji fan" in _keys(url, "T-NSG2/ref")


def test_a_null_correction_turns_every_native_name_into_an_alias_and_sets_native_name_none(url):
    """AC-11-63: Laksa case: `native_name: null` -> no native row, the labels stay as aliases, none flag true."""
    n = _names(url, "T-NMY/ref")
    assert "laksa kari" in n and n["laksa kari"][0] == "alias"
    assert not any(v[0] == "native" for v in n.values())
    with psycopg.connect(url) as c:
        flags = dict(c.execute("select dish_id, native_name_none from marts.dim_dish "
                               "where dish_id like 'T-%'").fetchall())
    assert flags["T-NMY/ref"] is True
    assert all(v is False for d, v in flags.items() if d != "T-NMY/ref")


def test_an_unknown_dish_correction_is_skipped(url):
    """AC-11-63: an entry whose dish_id is not a catalog dish writes nothing."""
    with psycopg.connect(url) as c:
        assert c.execute("select count(*) from marts.dish_search_names where dish_id = %s",
                         (UNKNOWN_DISH,)).fetchone()[0] == 0


def test_native_rank_follows_the_published_order(url):
    """AC-11-63: the correction; then the main language (hi for IN, an alt label here); then the other allowed
    languages: labels, alt labels, drafts, each by language tag then name (code point). Failing names: null."""
    n = _names(url, "T-NIN/ref")
    assert {name: v[3] for name, v in n.items() if v[0] == "native"} == IN_RANKS
    assert n["lentejas de prueba"][0] == "alias" and n["lentejas de prueba"][3] is None


def test_native_rank_is_set_exactly_on_native_rows_unique_and_starts_at_1(url):
    """AC-11-63: not null exactly on kind native; (dish_id, native_rank) unique; every dish with a native row has a
    rank-1 row; ranks are 1..n without gaps."""
    with psycopg.connect(url) as c:
        assert c.execute("select count(*) from marts.dish_search_names "
                         "where (kind = 'native') <> (native_rank is not null)").fetchone()[0] == 0
        per = c.execute("select dish_id, array_agg(native_rank order by native_rank) from marts.dish_search_names "
                        "where kind = 'native' group by dish_id").fetchall()
    assert per, "no native rows at all"
    for dish_id, ranks in per:
        assert ranks == list(range(1, len(ranks) + 1)), (dish_id, ranks)
    with psycopg.connect(url) as c:
        dtype = c.execute("select data_type from information_schema.columns where table_schema = 'marts' "
                          "and table_name = 'dish_search_names' and column_name = 'native_rank'").fetchone()
    assert dtype == ("smallint",)


def test_published_tables_carry_native_rank_and_native_name_none(url):
    """AC-11-63 data source: publish copies both columns; public.dishes.native_name_none is boolean not null default
    false; public.dish_search_names.native_rank is a nullable smallint, equal to the mart."""
    with psycopg.connect(url) as c:
        cols = dict(((t, col), (dt, nullable, default)) for t, col, dt, nullable, default in c.execute(
            "select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns "
            "where table_schema = 'public' and ((table_name = 'dishes' and column_name = 'native_name_none') "
            "or (table_name = 'dish_search_names' and column_name = 'native_rank'))").fetchall())
        assert cols[("dish_search_names", "native_rank")][:2] == ("smallint", "YES")
        dt, nullable, default = cols[("dishes", "native_name_none")]
        assert (dt, nullable) == ("boolean", "NO") and default == "false"
        diff = c.execute("""
            (select dish_id, name_norm, native_rank from marts.dish_search_names
             except select dish_id, name_norm, native_rank from public.dish_search_names)
            union all
            (select dish_id, name_norm, native_rank from public.dish_search_names
             except select dish_id, name_norm, native_rank from marts.dish_search_names)""").fetchall()
        assert diff == []
        assert c.execute("select native_name_none from public.dishes where dish_id = 'T-NMY/ref'").fetchone() == (True,)
        assert c.execute("select count(*) from public.dishes where native_name_none").fetchone()[0] == 1
        assert c.execute("select native_rank from public.dish_search_names where dish_id = 'T-NIN/ref' and name = %s",
                         (DAL_MAKHANI_HI,)).fetchone() == (2,)


def test_raw_corrections_table_exists_from_the_migration(url):
    """AC-11-63: the migration adds raw.native_name_corrections."""
    with psycopg.connect(url) as c:
        assert c.execute("select to_regclass('raw.native_name_corrections')").fetchone()[0] is not None


def _dq(url: str) -> dict[str, int]:
    with psycopg.connect(url) as c:
        return dict(c.execute("select check_name, n from marts.dq_summary where section = 'native_names'").fetchall())


def test_dq_report_counts_native_names(url):
    """AC-11-62 report + AC-11-64 pre-check counts: passed / aliased per source (labels, alt labels, drafts), the
    failing (country, language) pairs, dishes that lost every native name to the rule, dishes with a rank-1 name,
    dishes with native_name_none, corrections applied and skipped."""
    dq = _dq(url)
    assert dq, "marts.dq_summary has no native_names section"
    with psycopg.connect(url) as c:
        on_best = ("join intermediate.int_dish_external_matches m on m.external_id = l.qid "
                   "and m.source = 'wikidata' and m.is_counted and m.is_best_for_dish")
        n_labels = c.execute(f"select count(*) from raw.wd_native_labels l {on_best}").fetchone()[0]
        n_alt = c.execute(f"select count(*) from raw.wd_native_altlabels l {on_best}").fetchone()[0]
        n_drafts = c.execute("select count(*) from raw.native_name_drafts").fetchone()[0]
        with_native = c.execute("select count(distinct dish_id) from marts.dish_search_names "
                                "where native_rank = 1").fetchone()[0]
    assert dq["label:passed"] + dq["label:alias"] == n_labels
    assert dq["altlabel:passed"] + dq["altlabel:alias"] == n_alt
    assert dq["draft:passed"] + dq["draft:alias"] == n_drafts
    # synthetic failing names: labels zh, he, th, zh, ru, uz, fa, es; alt label ru; draft zh
    assert dq["label:alias"] >= 8 and dq["altlabel:alias"] >= 1 and dq["draft:alias"] >= 1
    for pair in ("JP:zh", "LB:he", "SG:th", "US:zh", "UA:ru", "MY:fa", "IN:es"):
        assert dq.get(f"failed_pair:{pair}", 0) >= 1, pair
    assert sum(1 for k in dq if k.startswith("failed_pair:")) <= 25
    # had a native name before the rule, none after: T-8 Rawon (jv, not official in ID), T-NNOC (no allowed language),
    # T-NKR (its only draft is zh). Not counted: T-NUS2 (its pinned correction is native) and T-NMY (a deliberate
    # null entry; coordinator 2026-12-28: deliberate nulls are not counted)
    assert dq["dishes_lost_native"] == 3
    assert dq["dishes_with_native"] == with_native
    assert dq["native_name_none"] == 1
    assert dq["corrections:applied"] == 5 and dq["corrections:skipped"] == 1


# ------------------------------------------------------------------------------- broken copies of the clean build

BROKEN_TESTS = {
    # AC-11-62: the language test fails on one wrong-language native row
    "native_row_in_a_foreign_language": (
        ["update marts.dish_search_names set lang = 'zh' where dish_id = 'T-NLB/ref' and kind = 'native'"],
        ["assert_search_names_native_language"]),
    # AC-11-62: a catalog dish's country without a country_languages row stops the build
    "country_without_seed_row": (["delete from seeds.country_languages where country_code = 'JP'"],
                                 ["country_languages"]),
    "region_country_without_seed_row": (
        ["insert into seeds.region_countries (region, country_code, source) "
         f"values ('{MSI}', 'ZZ', 'synthetic')"], ["region_countries"]),
    "region_not_a_catalog_region": (
        ["insert into seeds.region_countries (region, country_code, source) "
         "values ('Testland Synthetic Region', 'JP', 'synthetic')"], ["region_countries"]),
    # AC-11-63: native_rank and native_name_none tests
    "rank_on_an_alias": (["update marts.dish_search_names set native_rank = 9 where dish_id = 'T-NJP/ref' "
                          "and kind = 'alias'"], ["dish_search_names"]),
    "native_without_rank": (["update marts.dish_search_names set native_rank = null where dish_id = 'T-NIN/ref' "
                             "and native_rank = 3"], ["dish_search_names"]),
    "repeated_rank": (["update marts.dish_search_names set native_rank = 2 where dish_id = 'T-NIN/ref' "
                       "and native_rank = 3"], ["dish_search_names"]),
    "no_rank_1": (["update marts.dish_search_names set native_rank = native_rank + 10 "
                   "where dish_id = 'T-NLB/ref' and kind = 'native'"], ["dish_search_names"]),
    "none_flag_null": (["update marts.dim_dish set native_name_none = null where dish_id = 'T-NJP/ref'"],
                       ["dim_dish"]),
    "none_dish_with_a_native_row": (["update marts.dim_dish set native_name_none = true where dish_id = 'T-NJP/ref'"],
                                    ["dim_dish"]),
    # spec 5b6deb6: a native row passing by exemption must come from a pinned entry in the file
    "exempt_row_without_pinned_entry": (["update raw.native_name_corrections set pinned = false "
                                         "where dish_id = 'T-NUS2/ref'"], ["dish_search_names"]),
}


@pytest.mark.parametrize("case", list(BROKEN_TESTS))
def test_broken_rows_fail_an_error_severity_test(clone, case):
    """AC-11-62 / AC-11-63: each break fails at least one error-severity test of the selected node."""
    stmts, select = BROKEN_TESTS[case]
    with psycopg.connect(clone, autocommit=True) as c:
        for stmt in stmts:
            assert c.execute(stmt).rowcount > 0, f"{case}: statement changed no row: {stmt[:80]}"
    code = run_dbt(["test", "--select", *select], clone)
    failed = [uid for uid, r in _results().items() if r["status"] in ("fail", "error")]
    assert failed, f"{case}: no test failed"
    assert code != 0


BROKEN_CORRECTIONS = {
    # AC-11-63: a correction whose language fails AC-11-62 for its dish (Korean on a JP dish)
    "wrong_language": {"dish_id": "T-NJP/ref", "native_name": MANDU_KO, "lang": "ko", "reason": "synthetic",
                       "issue": "#365"},
    # AC-11-63: a correction with the English name's search key (written as null instead)
    "english_key": {"dish_id": "T-NSG/ref", "native_name": "Test Chicken-Rice", "lang": "ms",
                    "reason": "synthetic", "issue": "#365"},
}


@pytest.mark.parametrize("case", list(BROKEN_CORRECTIONS))
def test_a_bad_correction_stops_the_build(built, clone, tmp_path, case):
    """AC-11-63: error-severity tests stop `dbt build` for a wrong-language correction and for one equal to the
    English name."""
    _, _, staging, _, _ = built
    path = write_corrections(tmp_path / f"{case}.json", [BROKEN_CORRECTIONS[case]])
    load(clone, staging, native_name_corrections_path=path)
    code = run_dbt(["build"], clone)
    failed = [uid for uid, r in _results().items() if r["status"] in ("fail", "error")]
    assert failed, f"{case}: no test failed"
    assert code != 0
