"""Dish-name normalisation.

Same rules as the overlap matchers in analysis/worldcuisines_overlap/match.py (norm, key, strip_parens,
variants_of), so keys built here join with the matcher's results.
"""

import re
import unicodedata

_SPECIAL = str.maketrans({"ß": "ss", "đ": "d", "Đ": "d", "ı": "i", "ø": "o", "Ø": "o",
                          "æ": "ae", "Æ": "ae", "ł": "l", "Ł": "l", "œ": "oe", "þ": "th",
                          "’": "'", "‘": "'"})


def fold(s: str | None) -> str:
    """The character steps of `norm` (special letters, diacritics, lower-case, '&' -> ' and ', apostrophes
    dropped), before punctuation becomes spaces: norm(s) == words(fold(s)).
    Step order (AC-11-113, #424): NFKD, marks dropped, special letters, lower-case, so a composed letter such as
    U+01FD reads like its decomposed spelling."""
    if not s:
        return ""
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c)).translate(_SPECIAL).lower()
    return s.replace("&", " and ").replace("'", "")


def words(folded: str) -> str:
    """The last step of `norm` on folded text: every run of non-word characters (and '_') -> one space, trimmed."""
    s = re.sub(r"[^\w]+", " ", folded).replace("_", " ")
    return re.sub(r"\s+", " ", s).strip()


def norm(s: str | None) -> str:
    """Lower-case, strip diacritics and punctuation, '&' -> 'and', collapse spaces."""
    return words(fold(s))


def key(s: str | None) -> str:
    """Spacing-insensitive key: 'hot pot' == 'hotpot'."""
    return norm(s).replace(" ", "")


def strip_parens(s: str) -> str:
    """Remove bracketed parts: 'Manti (Central Asian)' -> 'Manti'."""
    return re.sub(r"\([^)]*\)", " ", s).strip()


def variants_of(name: str) -> set[str]:
    """Alternative spellings of one name: as given, without brackets, and each '/'-separated part.

    Variants whose key is shorter than 3 characters are dropped (too ambiguous to match on).
    """
    out = {name, strip_parens(name)}
    for part in re.split(r"\s*/\s*", strip_parens(name)):
        out.add(part)
    return {v for v in out if len(key(v)) >= 3}
