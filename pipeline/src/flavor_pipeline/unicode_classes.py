"""AC-11-103 (#418) [safety]: the character classes the SQL and Python list-item splits share, from one source.

Both classes are decided per code point by Python's `unicodedata` (Unicode 15.0 on Python 3.12) and rendered for SQL
as explicit code-point ranges into `pipeline/dbt/macros/unicode_classes.sql`, so the SQL side does not depend on the
database's locale or collation (Postgres `[:alnum:]` follows the database ctype). Regenerate the macro file after a
change here or to the fold table of `lexicon_norm.sql`, and check it is up to date:

    uv run --project pipeline python -m flavor_pipeline.unicode_classes write
    uv run --project pipeline python -m flavor_pipeline.unicode_classes check

- `is_separator`: AC-11-103 List items item 1: a list item ends at a character of the ORIGINAL text whose general
  category is not a letter, number or mark (unassigned code points included), except the joiners: space, tab, `-`,
  U+2010, U+2011, `'`, U+2018, U+2019, and `&` (which is the separator word `and`, item 2).
- `norm_gap`: AC-11-103 SQL = Python (c): a character that SQL `lexicon_norm` and Python `normalize.norm` may
  normalise differently (the NFKD-versus-translate gap, and characters whose letter-or-digit class depends on the
  database's locale). A text holding one is split fail-closed on both sides: every word is its own list item, so a
  multi-word exception never applies there. Every other character is normalised the same way by both (an ASCII
  character; a letter of the fold's translate table that both map to the same text; a letter or decimal digit that
  NFKD leaves alone and that lower-cases to one letter; a punctuation, symbol, space or control character that both
  make a word break).
- `NORM_GUARD` (review B2, coordinator decision 2026-12-30, #418; two-way since safety review round 2 R2-1,
  coordinator default 2026-12-30): the characters a published or draft ingredient text or a hidden-risk text may not
  contain (the dbt test `norm_guard_free`, error severity, so `publish` refuses), by definition: the code points c
  where, for "egg" + c + "noodle", the word `egg` or `noodle` is a word on exactly one side, Python `norm` or SQL
  `lexicon_norm`, so either side would find fewer words than the other there. Generated from that definition
  (`norm_guard`), never listed by hand. It covers both directions: Python joins where SQL splits (U+FF07 and the
  combining marks that Python's fold deletes and the database does not count as letters; characters NFKD turns into
  a letter or digit, such as U+00BD, U+00B2, U+338F, U+2167) and SQL joins where Python splits (letters SQL's
  translate keeps while Python's NFKD yields a non-word character, such as U+0140, U+037A, U+FE70). The SQL side is
  modelled in Python (`sql_norm_model`) with the database's `[:alnum:]` taken as exactly Python's letters and decimal
  digits (the dbt test `assert_database_alnum_matches_unicode` makes sure the database knows each of them). The same
  test also fails a text that differs from its NFC form.
  Review round 2, decision (b) (coordinator default 2026-12-30, #418 safety review): `NORM_GUARD` also holds every
  code point Python's `unicodedata` (15.0) calls unassigned (category Cn, `is_unassigned`). A database whose ICU is
  newer (live runs 15.1) may count such a code point as a letter, so SQL `lexicon_norm` joins the words around it
  ("wheat" + U+2EBF0 + "flour" is one SQL word) while Python splits there; the guard refuses those texts.
- `is_python_alnum` (review B1, #418): a letter (`L*`) or decimal digit (`Nd`) of Unicode 15.0. SQL `lexicon_norm`
  splits words by the database's `[:alnum:]`, whose Unicode tables may be older than Python's: the error-severity dbt
  test `assert_database_alnum_matches_unicode` (a publish gate) fails unless every such code point is `[:alnum:]` in
  the database (one direction: a letter only the database knows is unassigned in Python, so it is a separator and a
  `norm_gap` character, which fails closed already, and a `NORM_GUARD` character, which the guard refuses), and the
  macro `db_word_break_class` lets `list_item_ids` fail closed on any other character the database splits at.
"""

from __future__ import annotations

import re
import sys
import unicodedata
from collections.abc import Callable
from functools import lru_cache

from flavor_pipeline.config import PIPELINE_DIR
from flavor_pipeline.normalize import fold, norm, words

MACROS_DIR = PIPELINE_DIR / "dbt" / "macros"
LEXICON_NORM_SQL = MACROS_DIR / "lexicon_norm.sql"
MACRO_FILE = MACROS_DIR / "unicode_classes.sql"

JOINERS = frozenset(" \t-\u2010\u2011'\u2018\u2019&")
MAX_CP = 0x10FFFF
_ALNUM_CATEGORIES = frozenset({"Lu", "Ll", "Lt", "Lm", "Lo", "Nd"})


def is_separator(c: str) -> bool:
    return c not in JOINERS and unicodedata.category(c)[0] not in "LNM"


def _sql_literals(src: str) -> list[str]:
    return [m.replace("''", "'") for m in re.findall(r"'((?:[^']|'')*)'", src)]


@lru_cache(maxsize=1)
def _sql_fold_map() -> dict[str, str]:
    """The character map of SQL `lexicon_fold` before `lower`: its replace pairs and its translate table."""
    body = LEXICON_NORM_SQL.read_text(encoding="utf-8")
    body = body[body.index("{% macro lexicon_fold"):body.index("{%- endmacro %}", body.index("{% macro lexicon_fold"))]
    lits = _sql_literals(body)
    out: dict[str, str] = {}
    pairs = [(lits[i], lits[i + 1]) for i in range(0, len(lits) - 1)]
    src, dst = max(pairs, key=lambda p: len(p[0]))  # the translate table: the longest literal and the next one
    if len(src) != len(dst):
        raise ValueError("lexicon_norm.sql: translate table sides differ in length")
    for a, b in zip(src, dst, strict=True):
        out.setdefault(a, b)
    for a, b in pairs:  # the replace pairs before translate: one character -> two or more letters
        if len(a) == 1 and len(b) >= 2 and b.isalpha() and b.isascii():
            out[a] = b
    return out


def norm_gap(c: str) -> bool:
    if c.isascii():
        return False
    py = fold(c)
    m = _sql_fold_map()
    if c in m:
        return py != m[c].lower().replace("'", "")
    cat = unicodedata.category(c)
    if cat in ("Lu", "Ll", "Lo", "Nd"):
        return not (c != "\u03a3" and len(py) == 1 and py == c.lower()
                    and unicodedata.category(py) in ("Lu", "Ll", "Lo", "Nd"))
    if cat[0] in "LNM" or cat in ("Cn", "Co", "Cs"):
        return True
    return py == "" or words(py) != ""


def is_python_alnum(c: str) -> bool:
    return unicodedata.category(c) in _ALNUM_CATEGORIES


def sql_norm_model(s: str) -> str:
    """Python's model of SQL `lexicon_norm` (pipeline/dbt/macros/lexicon_norm.sql): the fold's replace pairs and
    translate table, lower-case, `&` -> ` and `, apostrophes dropped, then every run of characters that are not
    `is_python_alnum` -> one space (the database's `[:alnum:]`, see the module docstring), trimmed."""
    m = _sql_fold_map()
    folded = "".join(m.get(c, c) for c in s).lower().replace("&", " and ").replace("'", "")
    return " ".join("".join(c if is_python_alnum(c) else " " for c in folded).split())


def norm_guard(c: str) -> bool:
    """The definition of NORM_GUARD (two-way, review round 2 R2-1, #418): for "egg" + `c` + "noodle", the word `egg`
    or `noodle` is a word on exactly one side, Python `norm` or SQL `lexicon_norm` (`sql_norm_model`), so one side
    finds fewer words than the other there."""
    t = "egg" + c + "noodle"
    py_words = norm(t).split()
    sql_words = sql_norm_model(t).split()
    return any((w in py_words) != (w in sql_words) for w in ("egg", "noodle"))


def is_unassigned(c: str) -> bool:
    """Unassigned (category Cn) in Python's Unicode version: a newer database ICU may call it a letter."""
    return unicodedata.category(c) == "Cn"


@lru_cache(maxsize=1)
def norm_guard_chars() -> frozenset[str]:
    """NORM_GUARD: the two-way `norm_guard` code points (R2-1) plus every unassigned (Cn) code point (review round 2
    (b), #418)."""
    return frozenset(chr(g) for g in range(1, MAX_CP + 1)
                     if not 0xD800 <= g <= 0xDFFF and (is_unassigned(chr(g)) or norm_guard(chr(g))))


def __getattr__(name: str) -> frozenset[str]:
    # NORM_GUARD is computed on first use (a sweep of every code point, about 2 s), not on import
    if name == "NORM_GUARD":
        return norm_guard_chars()
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def ranges(pred: Callable[[str], bool]) -> list[tuple[int, int]]:
    """Maximal runs of code points 0 to U+10FFFF (without the surrogates, which text cannot hold) where `pred`."""
    out: list[tuple[int, int]] = []
    start = None
    for g in range(MAX_CP + 2):
        v = g <= MAX_CP and not 0xD800 <= g <= 0xDFFF and pred(chr(g))
        if v and start is None:
            start = g
        elif not v and start is not None:
            out.append((start, g - 1))
            start = None
    return out


def _esc(g: int) -> str:
    return f"\\u{g:04x}" if g <= 0xFFFF else f"\\U{g:08x}"


def bracket(rs: list[tuple[int, int]]) -> str:
    """A Postgres ARE bracket expression (escapes only, no literal characters) matching one code point of `rs`;
    code point 0 is left out (Postgres text cannot hold it)."""
    parts = []
    for a, b in rs:
        a = max(a, 1)
        if a > b:
            continue
        parts.append(_esc(a) if a == b else f"{_esc(a)}-{_esc(b)}")
    return "[" + "".join(parts) + "]"


def render() -> str:
    sep = bracket(ranges(is_separator))
    gap = bracket(ranges(norm_gap))
    split = bracket(ranges(lambda c: is_separator(c) or norm_gap(c)))
    guard_chars = norm_guard_chars()
    guard = bracket(ranges(lambda c: c in guard_chars))
    # a separator or a joiner: the characters list_item_ids may see the database split at without failing closed
    breaks = bracket(ranges(lambda c: is_separator(c) or c in JOINERS))
    alnum = ",\n    ".join(f"({a}, {b})" for a, b in ranges(is_python_alnum))
    return f"""{{#- GENERATED by `python -m flavor_pipeline.unicode_classes write` (Unicode \
{unicodedata.unidata_version}): do not edit
    (AC-11-103, #418). The first four macros are Postgres regex brackets of explicit code-point ranges matching one
    character, independent of the database locale; db_word_break_class reads the database's [:alnum:] on purpose, and
    python_alnum_ranges is a list of code-point ranges. Definitions: pipeline/src/flavor_pipeline/unicode_classes.py.
    -#}}

{{#- AC-11-103 List items item 1: a separator character (not a letter, number or mark, except the joiners). -#}}
{{% macro list_separator_class() -%}}
'{sep}'
{{%- endmacro %}}

{{#- AC-11-103 SQL = Python (c): a character SQL lexicon_norm and Python norm may normalise differently. -#}}
{{% macro norm_gap_class() -%}}
'{gap}'
{{%- endmacro %}}

{{#- Either of the two above: a text without one is a single list item (the fast path of list_item_ids). -#}}
{{% macro list_split_class() -%}}
'{split}'
{{%- endmacro %}}

{{#- AC-11-103 guard (#418): a character no ingredient or hidden-risk text may contain (NORM_GUARD). -#}}
{{% macro norm_guard_class() -%}}
'{guard}'
{{%- endmacro %}}

{{#- Review B1 (#418): a character the database splits words at (not [:alnum:] there) that is neither a separator nor
    a joiner: list_item_ids fails closed on a text holding one (on a database whose Unicode tables match Python's,
    every such character is a norm_gap character). -#}}
{{% macro db_word_break_class() -%}}
'[^[:alnum:]{breaks[1:]}'
{{%- endmacro %}}

{{#- Review B1 (#418): the code-point ranges (first, last) of Python's letters and decimal digits (is_python_alnum), a
    VALUES list for the dbt test assert_database_alnum_matches_unicode. -#}}
{{% macro python_alnum_ranges() -%}}
(values
    {alnum})
{{%- endmacro %}}
"""


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if args not in (["write"], ["check"]):
        print("usage: python -m flavor_pipeline.unicode_classes write|check", file=sys.stderr)
        return 2
    want = render()
    if args == ["write"]:
        MACRO_FILE.write_text(want, encoding="utf-8")
        print(f"wrote {MACRO_FILE}")
        return 0
    have = MACRO_FILE.read_text(encoding="utf-8") if MACRO_FILE.exists() else ""
    if have != want:
        print(f"{MACRO_FILE} is out of date: run `python -m flavor_pipeline.unicode_classes write`", file=sys.stderr)
        return 1
    print(f"{MACRO_FILE} is up to date")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
