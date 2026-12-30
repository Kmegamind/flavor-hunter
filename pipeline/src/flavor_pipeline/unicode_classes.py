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
- `NORM_GUARD`: the characters a published or draft ingredient text or a hidden-risk text may not contain (the dbt
  test `norm_gap_free`, error severity, so `publish` refuses): Python `norm` joins the words around them where SQL
  splits them, so the Python-side lexicon checks would be looser there (coordinator decision 2026-12-30, #418).
"""

from __future__ import annotations

import re
import sys
import unicodedata
from collections.abc import Callable
from functools import lru_cache

from flavor_pipeline.config import PIPELINE_DIR
from flavor_pipeline.normalize import fold, words

MACROS_DIR = PIPELINE_DIR / "dbt" / "macros"
LEXICON_NORM_SQL = MACROS_DIR / "lexicon_norm.sql"
MACRO_FILE = MACROS_DIR / "unicode_classes.sql"

JOINERS = frozenset(" \t-\u2010\u2011'\u2018\u2019&")
NORM_GUARD: tuple[str, ...] = ("\uff07",)
MAX_CP = 0x10FFFF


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
    guard = bracket(ranges(lambda c: c in NORM_GUARD))
    return f"""{{#- GENERATED by `python -m flavor_pipeline.unicode_classes write` (Unicode \
{unicodedata.unidata_version}): do not edit
    (AC-11-103, #418). Each macro is a Postgres regex bracket of explicit code-point ranges matching one character,
    independent of the database locale. Definitions: pipeline/src/flavor_pipeline/unicode_classes.py. -#}}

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
