"""Writing systems of names and BCP 47 language tags (#175, AC-08-22).

A native name is kept only if its script matches its language tag: every letter of the name belongs to one of the
scripts the language is written in, and there is at least one letter. Digits, spaces, punctuation and combining
marks carry no script. The script of a letter comes from its Unicode character name ("CJK UNIFIED IDEOGRAPH-...",
"HANGUL SYLLABLE ...", "LATIN SMALL LETTER ..."), so no extra dependency is needed.

The language -> scripts table lists the languages not written (only) in Latin; any other language is expected in
Latin. A script subtag in the tag (zh-Hant, sr-Latn, zh-Latn-pinyin) overrides the table.
The dbt test tests/marts/assert_search_names_script_matches_lang.sql checks the same rule independently in SQL.
"""

import re
import unicodedata

import pycountry

HAN, KANA, HANGUL, LATIN = "Han", "Kana", "Hangul", "Latin"

# Unicode character-name prefix -> script. Longer prefixes are tried first.
_NAME_PREFIX: dict[str, str] = {
    "CJK": HAN, "IDEOGRAPHIC": HAN, "HIRAGANA": KANA, "KATAKANA": KANA, "KATAKANA-HIRAGANA": KANA,
    "HALFWIDTH KATAKANA": KANA, "HANGUL": HANGUL, "HALFWIDTH HANGUL": HANGUL, "LATIN": LATIN,
    "FULLWIDTH LATIN": LATIN, "CYRILLIC": "Cyrillic", "GREEK": "Greek", "ARABIC": "Arabic", "HEBREW": "Hebrew",
    "THAI": "Thai", "LAO": "Lao", "KHMER": "Khmer", "MYANMAR": "Myanmar", "SINHALA": "Sinhala",
    "TAMIL": "Tamil", "TELUGU": "Telugu", "KANNADA": "Kannada", "MALAYALAM": "Malayalam",
    "DEVANAGARI": "Devanagari", "BENGALI": "Bengali", "GUJARATI": "Gujarati", "GURMUKHI": "Gurmukhi",
    "ORIYA": "Oriya", "TIBETAN": "Tibetan", "GEORGIAN": "Georgian", "ARMENIAN": "Armenian",
    "ETHIOPIC": "Ethiopic", "THAANA": "Thaana", "JAVANESE": "Javanese", "BALINESE": "Balinese",
    "SUNDANESE": "Sundanese", "MONGOLIAN": "Mongolian", "CHEROKEE": "Cherokee",
    "CANADIAN SYLLABICS": "Canadian_Aboriginal", "SYRIAC": "Syriac", "TIFINAGH": "Tifinagh",
    "BOPOMOFO": "Bopomofo", "YI": "Yi",
}
_PREFIXES = sorted(_NAME_PREFIX, key=len, reverse=True)
# Modifier letters (e.g. the Hawaiian okina) are letters without a script of their own.
_NO_SCRIPT_PREFIX = ("MODIFIER LETTER",)

# Language (primary subtag) -> scripts it is written in, for languages not written only in Latin.
CHINESE_LANGUAGES = ("zh", "yue", "wuu", "lzh", "gan", "hak", "hsn", "cdo", "cjy", "cpx", "czh", "mnp", "nan")
LANGUAGE_SCRIPTS: dict[str, frozenset[str]] = {
    **{c: frozenset({HAN}) for c in CHINESE_LANGUAGES if c != "nan"},
    "nan": frozenset({HAN, LATIN}),  # Hokkien: Han characters or Peh-oe-ji
    "ja": frozenset({HAN, KANA}),
    "ko": frozenset({HANGUL, HAN}),
    **{c: frozenset({"Cyrillic"}) for c in (
        "ru", "uk", "be", "bg", "mk", "kk", "ky", "tg", "tt", "ba", "cv", "ce", "os", "sah", "mn", "bua", "kv",
        "udm", "mhr", "av", "lez", "ab", "kbd", "ady", "inh", "rue", "xal", "tyv", "krc", "myv", "mdf")},
    **{c: frozenset({"Cyrillic", LATIN}) for c in ("sr", "uz", "az", "tk", "sh", "bs", "cnr")},
    **{c: frozenset({"Arabic"}) for c in (
        "ar", "fa", "ur", "ps", "ckb", "sd", "ug", "prs", "azb", "arz", "ary", "arq", "acm", "apc", "ajp", "aeb",
        "pnb", "skr", "bal", "lrc", "mzn", "glk", "ks")},
    "ku": frozenset({LATIN, "Arabic"}), "ms": frozenset({LATIN, "Arabic"}),
    "he": frozenset({"Hebrew"}), "yi": frozenset({"Hebrew"}), "lad": frozenset({LATIN, "Hebrew"}),
    "el": frozenset({"Greek"}), "grc": frozenset({"Greek"}),
    "ka": frozenset({"Georgian"}), "hy": frozenset({"Armenian"}), "hyw": frozenset({"Armenian"}),
    "am": frozenset({"Ethiopic"}), "ti": frozenset({"Ethiopic"}), "tig": frozenset({"Ethiopic"}),
    "th": frozenset({"Thai"}), "lo": frozenset({"Lao"}), "km": frozenset({"Khmer"}),
    "my": frozenset({"Myanmar"}), "shn": frozenset({"Myanmar"}), "si": frozenset({"Sinhala"}),
    "ta": frozenset({"Tamil"}), "te": frozenset({"Telugu"}), "kn": frozenset({"Kannada"}),
    "ml": frozenset({"Malayalam"}), "gu": frozenset({"Gujarati"}), "pa": frozenset({"Gurmukhi"}),
    "or": frozenset({"Oriya"}), "bn": frozenset({"Bengali"}), "as": frozenset({"Bengali"}),
    "mni": frozenset({"Bengali"}),
    **{c: frozenset({"Devanagari"}) for c in ("hi", "mr", "ne", "sa", "mai", "bho", "new", "kok", "awa", "doi")},
    "dz": frozenset({"Tibetan"}), "bo": frozenset({"Tibetan"}), "dv": frozenset({"Thaana"}),
    "jv": frozenset({LATIN, "Javanese"}), "ban": frozenset({LATIN, "Balinese"}), "su": frozenset({LATIN, "Sundanese"}),
    "iu": frozenset({"Canadian_Aboriginal", LATIN}), "chr": frozenset({"Cherokee"}), "syc": frozenset({"Syriac"}),
    "zgh": frozenset({"Tifinagh"}), "ii": frozenset({"Yi"}),
}
# BCP 47 script subtag -> script
SCRIPT_SUBTAG: dict[str, frozenset[str]] = {
    "Hans": frozenset({HAN}), "Hant": frozenset({HAN}), "Hani": frozenset({HAN}), "Jpan": frozenset({HAN, KANA}),
    "Kore": frozenset({HANGUL, HAN}), "Hang": frozenset({HANGUL}), "Latn": frozenset({LATIN}),
    "Cyrl": frozenset({"Cyrillic"}), "Arab": frozenset({"Arabic"}), "Grek": frozenset({"Greek"}),
    "Hebr": frozenset({"Hebrew"}), "Deva": frozenset({"Devanagari"}), "Beng": frozenset({"Bengali"}),
    "Thai": frozenset({"Thai"}), "Java": frozenset({"Javanese"}),
}

# Wikimedia language codes that are not BCP 47 as written
_WIKIMEDIA_CODES: dict[str, str] = {
    "sr-el": "sr-Latn", "sr-ec": "sr-Cyrl", "zh-min-nan": "nan", "zh-yue": "yue", "zh-classical": "lzh",
    "be-x-old": "be-tarask", "kk-cyrl": "kk-Cyrl", "kk-latn": "kk-Latn", "kk-arab": "kk-Arab",
    "ku-latn": "ku-Latn", "ku-arab": "ku-Arab", "tg-cyrl": "tg-Cyrl", "tg-latn": "tg-Latn",
    "ike-cans": "iu-Cans", "ike-latn": "iu-Latn", "crh-latn": "crh-Latn", "crh-cyrl": "crh-Cyrl",
}
_TAG = re.compile(r"^[a-z]{2,3}(-[a-z0-9]{2,8})*$", re.IGNORECASE)

# Language names used by WorldCuisines that pycountry does not resolve to the tag we want
_LANGUAGE_NAMES: dict[str, str] = {
    "traditional chinese": "zh-Hant", "simplified chinese": "zh-Hans", "pinyin": "zh-Latn-pinyin",
    "chinese": "zh", "greek": "el", "persian": "fa", "burmese": "my", "filipino": "fil", "malay": "ms",
    "cantonese": "yue", "hokkien": "nan", "taiwanese": "nan", "nepali": "ne", "swahili": "sw",
    "romanized japanese": "ja-Latn", "romaji": "ja-Latn", "romanized korean": "ko-Latn",
}


def script_of(ch: str) -> str | None:
    """Script of one letter, or None for anything that is not a letter or has no script of its own."""
    if not unicodedata.category(ch).startswith("L"):
        return None
    name = unicodedata.name(ch, "")
    if name.startswith(_NO_SCRIPT_PREFIX):
        return None
    for prefix in _PREFIXES:
        if name.startswith(prefix + " ") or name.startswith(prefix + "-") or name == prefix:
            return _NAME_PREFIX[prefix]
    return name.split(" ", 1)[0].title() if name else "Unknown"


def scripts_of(text: str) -> set[str]:
    return {s for s in map(script_of, text) if s}


def bcp47(code: str | None) -> str | None:
    """A Wikimedia or BCP 47 language code in BCP 47 form (language lower case, script title case, region upper
    case), or None when it is not a language tag."""
    c = (code or "").strip()
    c = _WIKIMEDIA_CODES.get(c.lower(), c)
    if not c or not _TAG.match(c):
        return None
    parts = c.split("-")
    out = [parts[0].lower()]
    for p in parts[1:]:
        if len(p) == 4 and p.isalpha():
            out.append(p.title())
        elif len(p) == 2 and p.isalpha():
            out.append(p.upper())
        else:
            out.append(p.lower())
    return "-".join(out)


def expected_scripts(tag: str) -> frozenset[str]:
    """Scripts a name with this BCP 47 tag may be written in."""
    parts = tag.split("-")
    for p in parts[1:]:
        if p in SCRIPT_SUBTAG:
            return SCRIPT_SUBTAG[p]
    return LANGUAGE_SCRIPTS.get(parts[0].lower(), frozenset({LATIN}))


def script_matches(text: str, tag: str | None) -> bool:
    """AC-08-22: every letter is in a script of the tag's language, and there is at least one letter."""
    t = bcp47(tag)
    if not t:
        return False
    found = scripts_of(text)
    return bool(found) and found <= expected_scripts(t)


def tag_from_language_name(name: str | None) -> str | None:
    """English language name (as WorldCuisines writes it) -> BCP 47 tag, or None when unknown."""
    n = (name or "").strip()
    if not n:
        return None
    if n.lower() in _LANGUAGE_NAMES:
        return _LANGUAGE_NAMES[n.lower()]
    try:
        lang = pycountry.languages.lookup(n)
    except LookupError:
        return None
    return getattr(lang, "alpha_2", None) or getattr(lang, "alpha_3", None)
