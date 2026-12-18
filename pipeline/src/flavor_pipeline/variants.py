"""Generated search-name variants (#175, AC-11-07): other spellings a person may type for a native name.

  Chinese (a Chinese-family tag, or no tag and Han-only text):
    opencc_t2s / opencc_s2t / opencc_s2tw / opencc_s2hk  simplified <-> traditional (OpenCC tables)
    pinyin                                               Mandarin pinyin without tones (pypinyin), syllables
                                                         separated by spaces; u-umlaut kept, norm() folds it
  Japanese, names written only in kana:
    hepburn               modified Hepburn without long-vowel marks (ramen, gyoza); names with kanji need a
                          reading dictionary and are skipped
  Korean, names in Hangul:
    revised_romanization  Revised Romanization of Korean with liaison and the l-l rules (bibimbap, sillamyeon);
                          other sound changes (e.g. nasalisation) are not applied

Variants are search keys only (source `generated`); a variant equal to its name is not returned. The kana and
Hangul tables are small and written here: the libraries that do this are GPL-licensed or need a large dictionary.
"""

import re
from dataclasses import dataclass
from functools import cache

import opencc
from pypinyin import Style, lazy_pinyin

from flavor_pipeline import scripts

PINYIN_TAG = "zh-Latn-pinyin"
HEPBURN_TAG = "ja-Latn-hepburn"
RR_TAG = "ko-Latn"


@dataclass(frozen=True)
class Variant:
    text: str
    lang: str
    method: str


# ---------------------------------------------------------------- Chinese
_OPENCC: tuple[tuple[str, str], ...] = (("t2s", "Hans"), ("s2t", "Hant"), ("s2tw", "Hant-TW"), ("s2hk", "Hant-HK"))


@cache
def _converter(config: str) -> opencc.OpenCC:
    return opencc.OpenCC(config)


def _chinese(name: str, tag: str | None) -> list[Variant]:
    base = tag.split("-")[0].lower() if tag else "zh"
    out = [Variant(_converter(cfg).convert(name), f"{base}-{suffix}", f"opencc_{cfg}") for cfg, suffix in _OPENCC]
    syllables = lazy_pinyin(name, style=Style.NORMAL, v_to_u=True)
    out.append(Variant(re.sub(r"\s+", " ", " ".join(syllables)).strip(), PINYIN_TAG, "pinyin"))
    return out


# ---------------------------------------------------------------- Japanese kana -> Hepburn
_KANA = [
    "a", "i", "u", "e", "o", "ka", "ki", "ku", "ke", "ko", "sa", "shi", "su", "se", "so", "ta", "chi", "tsu", "te",
    "to", "na", "ni", "nu", "ne", "no", "ha", "hi", "fu", "he", "ho", "ma", "mi", "mu", "me", "mo", "ya", "yu",
    "yo", "ra", "ri", "ru", "re", "ro", "wa", "wi", "we", "wo", "n", "ga", "gi", "gu", "ge", "go", "za", "ji", "zu",
    "ze", "zo", "da", "ji", "zu", "de", "do", "ba", "bi", "bu", "be", "bo", "pa", "pi", "pu", "pe", "po", "vu",
]
_KANA_CHARS = (
    "\u3042\u3044\u3046\u3048\u304a\u304b\u304d\u304f\u3051\u3053\u3055\u3057\u3059\u305b\u305d"
    "\u305f\u3061\u3064\u3066\u3068\u306a\u306b\u306c\u306d\u306e\u306f\u3072\u3075\u3078\u307b"
    "\u307e\u307f\u3080\u3081\u3082\u3084\u3086\u3088\u3089\u308a\u308b\u308c\u308d\u308f\u3090"
    "\u3091\u3092\u3093\u304c\u304e\u3050\u3052\u3054\u3056\u3058\u305a\u305c\u305e\u3060\u3062"
    "\u3065\u3067\u3069\u3070\u3073\u3076\u3079\u307c\u3071\u3074\u3077\u307a\u307d\u3094"
)
_ROMAJI: dict[str, str] = dict(zip(_KANA_CHARS, _KANA, strict=True))
# small vowels and small ya/yu/yo after a kana (hiragana code points)
_SMALL_VOWEL = dict(zip("\u3041\u3043\u3045\u3047\u3049", "aiueo", strict=True))
_SMALL_Y = dict(zip("\u3083\u3085\u3087", ("a", "u", "o"), strict=True))
_SOKUON, _CHOON = "\u3063", "\u30fc"
# consonant + small vowel combinations of loanwords, by the romaji of the full-size kana
_LOAN: dict[tuple[str, str], str] = {
    ("fu", "a"): "fa", ("fu", "i"): "fi", ("fu", "e"): "fe", ("fu", "o"): "fo", ("te", "i"): "ti",
    ("de", "i"): "di", ("to", "u"): "tu", ("do", "u"): "du", ("u", "i"): "wi", ("u", "e"): "we", ("u", "o"): "wo",
    ("chi", "e"): "che", ("shi", "e"): "she", ("ji", "e"): "je", ("tsu", "a"): "tsa", ("vu", "a"): "va",
    ("vu", "i"): "vi", ("vu", "e"): "ve", ("vu", "o"): "vo",
}


def _hiragana(ch: str) -> str:
    """Katakana -> hiragana (same table, 0x60 apart); everything else unchanged."""
    return chr(ord(ch) - 0x60) if "\u30a1" <= ch <= "\u30f6" else ch


def kana_to_hepburn(text: str) -> str | None:
    """Romanise a name written only in kana (spaces and punctuation allowed); None if it has other letters."""
    found = scripts.scripts_of(text)
    if found != {scripts.KANA}:
        return None
    chars = [_hiragana(c) for c in text]
    out: list[str] = []
    double_next = False
    i = 0
    while i < len(chars):
        c = chars[i]
        nxt = chars[i + 1] if i + 1 < len(chars) else ""
        if c == _SOKUON:
            double_next = True
            i += 1
            continue
        if c == _CHOON:  # long-vowel mark: not written in Hepburn without macrons
            i += 1
            continue
        if c in _ROMAJI:
            r = _ROMAJI[c]
            if nxt in _SMALL_Y and r.endswith("i") and r != "i":  # kya, sha, cha, ja, ...
                stem = r[:-1]
                r = (stem if stem in ("sh", "ch", "j") else stem + "y") + _SMALL_Y[nxt]
                i += 1
            elif nxt in _SMALL_VOWEL and (r, _SMALL_VOWEL[nxt]) in _LOAN:
                r = _LOAN[(r, _SMALL_VOWEL[nxt])]
                i += 1
        elif c in _SMALL_VOWEL:
            r = _SMALL_VOWEL[c]
        elif c in _SMALL_Y:
            r = "y" + _SMALL_Y[c]
        else:
            r = c  # space, punctuation, digit
        if double_next and r[:1].isalpha() and r[0] not in "aiueon":
            r = ("t" if r.startswith("ch") else r[0]) + r
        double_next = False
        out.append(r)
        i += 1
    return re.sub(r"\s+", " ", "".join(out)).strip() or None


# ---------------------------------------------------------------- Korean Hangul -> Revised Romanization
_INITIAL = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "-", "j", "jj", "ch", "k", "t", "p", "h"]
_VOWEL = [
    "a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu",
    "ui", "i",
]
# final consonant at the end of a syllable (before a consonant or at the end of a word)
_FINAL = [
    "", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng",
    "t", "t", "k", "t", "p", "t",
]
# final consonant before a syllable that starts with the silent initial: (stays, moves to the next syllable)
_LIAISON = [
    ("", ""), ("", "g"), ("", "kk"), ("k", "s"), ("", "n"), ("n", "j"), ("n", ""), ("", "d"), ("", "r"), ("l", "g"),
    ("l", "m"), ("l", "b"), ("l", "s"), ("l", "t"), ("l", "p"), ("l", ""), ("", "m"), ("", "b"), ("p", "s"),
    ("", "s"), ("", "ss"), ("ng", ""), ("", "j"), ("", "ch"), ("", "k"), ("", "t"), ("", "p"), ("", ""),
]
_SILENT, _RIEUL_INITIAL, _NIEUN_INITIAL = 11, 5, 2
_RIEUL_FINAL, _NIEUN_FINAL, _NG_FINAL = 8, 4, 21


def _syllable(ch: str) -> tuple[int, int, int] | None:
    o = ord(ch) - 0xAC00
    return (o // 588, (o % 588) // 28, o % 28) if 0 <= o < 11172 else None


def hangul_to_rr(text: str) -> str | None:
    """Romanise a name written in Hangul syllables (spaces and punctuation allowed); None otherwise."""
    if scripts.scripts_of(text) != {scripts.HANGUL}:
        return None
    sylls = [_syllable(c) for c in text]
    out: list[str] = []
    carry = None  # initial replaced by the previous syllable's final
    for i, (c, s) in enumerate(zip(text, sylls, strict=True)):
        if s is None:
            out.append(c)
            carry = None
            continue
        lead, vowel, tail = s
        nxt = sylls[i + 1] if i + 1 < len(sylls) else None
        initial = carry if carry is not None else ("" if lead == _SILENT else _INITIAL[lead])
        carry = None
        final = _FINAL[tail]
        if nxt is not None and tail:
            n_lead = nxt[0]
            if n_lead == _SILENT and tail != _NG_FINAL:
                final, carry = _LIAISON[tail]
            elif (tail in (_RIEUL_FINAL, _NIEUN_FINAL) and n_lead == _RIEUL_INITIAL) or (
                tail == _RIEUL_FINAL and n_lead == _NIEUN_INITIAL
            ):
                final, carry = "l", "l"
            elif tail == _RIEUL_FINAL and n_lead not in (_SILENT,):
                final = "l"
        out.append(initial + _VOWEL[vowel] + final)
    return re.sub(r"\s+", " ", "".join(out)).strip() or None


# ---------------------------------------------------------------- all variants of one name
def _is_chinese(text: str, tag: str | None) -> bool:
    if scripts.scripts_of(text) != {scripts.HAN}:
        return False
    return tag is None or tag.split("-")[0].lower() in scripts.CHINESE_LANGUAGES


def variants(name: str, tag: str | None) -> list[Variant]:
    """Every generated variant of a name with BCP 47 tag `tag` (None = unknown language), first per text."""
    found: list[Variant] = []
    if _is_chinese(name, tag):
        found += _chinese(name, tag)
    elif (romaji := kana_to_hepburn(name)) is not None:
        found.append(Variant(romaji, HEPBURN_TAG, "hepburn"))
    elif (roman := hangul_to_rr(name)) is not None:
        found.append(Variant(roman, RR_TAG, "revised_romanization"))
    seen = {name}
    out: list[Variant] = []
    for v in found:
        # a variant must be written in its own tag's script (e.g. pinyin of a character pypinyin cannot read)
        if v.text and v.text not in seen and scripts.script_matches(v.text, v.lang):
            seen.add(v.text)
            out.append(v)
    return out
