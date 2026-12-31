"""AC-11-103 (#418) [safety]: the character classes the SQL and Python list-item splits share, from one source.

Both classes are decided per code point by Python's `unicodedata` (Unicode 15.0 on Python 3.12) and rendered for SQL
as explicit code-point ranges into `pipeline/dbt/macros/unicode_classes.sql`, so the SQL side does not depend on the
database's locale or collation (Postgres `[:alnum:]` follows the database ctype). Regenerate the macro file after a
change here or to the fold table of `lexicon_norm.sql`, and check it is up to date (both commands also cover the
TypeScript table `apps/web/src/engine/lexicon/unicode-classes.generated.ts`, TS_FILE, which the recipe checker's
list-item split reads: AC-11-105 Where it applies 3, #412):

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
- `NORM_GUARD` (AC-11-103 Guard; review B2, coordinator decision 2026-12-30, #418; an allow set since safety re-check
  round 2b, coordinator default 2026-12-30, which supersedes the earlier probe-based deny-list): the characters a
  published or draft ingredient text or a hidden-risk text may not contain (the dbt test `norm_guard_free`, error
  severity, so `publish` refuses). It is every code point except printable ASCII (U+0020-U+007E) and
  `GUARD_ALLOWED_LATIN`, so tab, newline, every other control character, the no-break space, lookalike letters
  (ligatures, fullwidth, mathematical, parenthesized), CJK and every unassigned (Cn) code point are refused.
  `GUARD_ALLOWED_LATIN` is generated from its definition (`guard_allowed`), never listed by hand: a code point of
  U+00C0-U+024F or U+1E00-U+1EFF that is a letter, whose NFD is one ASCII letter followed only by combining marks,
  and on which Python `norm` and SQL `lexicon_norm` (modelled by `sql_norm_model`; the tests check the real SQL)
  give the same output in each of `GUARD_POSITIONS`, the character alone folding to one ASCII letter. Letters
  outside it (U+0111, U+00DF, U+00E6, U+00F8, U+0142, native script) are refused; the fix is plain letters in the
  text's source file, never a wider set. Widening the set is its own PR and passes the same definition test. The
  same dbt test also fails a text that differs from its NFC form.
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
from pathlib import Path

from flavor_pipeline.config import PIPELINE_DIR
from flavor_pipeline.normalize import fold, norm, words

MACROS_DIR = PIPELINE_DIR / "dbt" / "macros"
LEXICON_NORM_SQL = MACROS_DIR / "lexicon_norm.sql"
MACRO_FILE = MACROS_DIR / "unicode_classes.sql"
# AC-11-105 Where it applies 3 (#412): the per-code-point table of the TypeScript list-item split
TS_FILE = PIPELINE_DIR.parent / "apps" / "web" / "src" / "engine" / "lexicon" / "unicode-classes.generated.ts"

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
    """Python's model of SQL `lexicon_norm` (pipeline/dbt/macros/lexicon_norm.sql): NFC first (AC-11-113, #424),
    the fold's replace pairs and translate table, lower-case, `&` -> ` and `, apostrophes dropped, then every run of
    characters that are not `is_python_alnum` -> one space (the database's `[:alnum:]`, see the module docstring),
    trimmed. The NFC step leaves every generated class file unchanged (the classes are decided per code point)."""
    m = _sql_fold_map()
    s = unicodedata.normalize("NFC", s)
    folded = "".join(m.get(c, c) for c in s).lower().replace("&", " and ").replace("'", "")
    return " ".join("".join(c if is_python_alnum(c) else " " for c in folded).split())


GUARD_LATIN_RANGES: tuple[tuple[int, int], ...] = ((0x00C0, 0x024F), (0x1E00, 0x1EFF))
# where the candidate letter X stands next to the probe "egg": alone, at the end, at the start, between spaces, between
# letters (both folds work one character at a time on NFC text, so these cover every neighbour a letter can have)
GUARD_POSITIONS: tuple[str, ...] = ("{x}", "egg{x}", "{x}egg", "egg {x} egg", "egg{x}egg")
PRINTABLE_ASCII = range(0x20, 0x7F)


def _nfd_one_ascii_letter_and_marks(c: str) -> bool:
    d = unicodedata.normalize("NFD", c)
    return (d[0].isascii() and d[0].isalpha()
            and all(unicodedata.category(m).startswith("M") for m in d[1:]))


def guard_allowed(c: str) -> bool:
    """The definition of GUARD_ALLOWED_LATIN (safety re-check round 2b, #418): `c` lies in GUARD_LATIN_RANGES, is a
    letter, its NFD is one ASCII letter followed only by combining marks, and Python `norm` and SQL `lexicon_norm`
    (`sql_norm_model`) give the same output in every GUARD_POSITIONS, `c` alone folding to one ASCII letter."""
    g = ord(c)
    if not any(a <= g <= b for a, b in GUARD_LATIN_RANGES):
        return False
    if not unicodedata.category(c).startswith("L") or not _nfd_one_ascii_letter_and_marks(c):
        return False
    py = [norm(p.format(x=c)) for p in GUARD_POSITIONS]
    sq = [sql_norm_model(p.format(x=c)) for p in GUARD_POSITIONS]
    return py == sq and len(py[0]) == 1 and py[0].isascii() and py[0].isalpha() and py[0].islower()


@lru_cache(maxsize=1)
def guard_allowed_latin() -> tuple[str, ...]:
    """GUARD_ALLOWED_LATIN: the code points of GUARD_LATIN_RANGES that meet `guard_allowed`, in code-point order."""
    return tuple(chr(g) for a, b in GUARD_LATIN_RANGES for g in range(a, b + 1) if guard_allowed(chr(g)))


def guard_passes(c: str) -> bool:
    """A character a guarded text may hold: printable ASCII or a GUARD_ALLOWED_LATIN letter."""
    return ord(c) in PRINTABLE_ASCII or c in _allowed_set()


@lru_cache(maxsize=1)
def _allowed_set() -> frozenset[str]:
    return frozenset(guard_allowed_latin())


@lru_cache(maxsize=1)
def norm_guard_chars() -> frozenset[str]:
    """NORM_GUARD: every code point 1 to U+10FFFF (no surrogates) except printable ASCII and GUARD_ALLOWED_LATIN."""
    return frozenset(chr(g) for g in range(1, MAX_CP + 1)
                     if not 0xD800 <= g <= 0xDFFF and not guard_passes(chr(g)))


def __getattr__(name: str) -> object:
    # computed on first use (NORM_GUARD is a set of about 1.1 million code points), not on import
    if name == "NORM_GUARD":
        return norm_guard_chars()
    if name == "GUARD_ALLOWED_LATIN":
        return guard_allowed_latin()
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def ranges(pred: Callable[[str], bool], surrogates: bool = False) -> list[tuple[int, int]]:
    """Maximal runs of code points 0 to U+10FFFF where `pred`; the surrogates U+D800..U+DFFF are left out (Postgres
    text cannot hold them) unless `surrogates` (a JavaScript string can hold a lone surrogate: the TypeScript table,
    safety review round 1 of #412)."""
    out: list[tuple[int, int]] = []
    start = None
    for g in range(MAX_CP + 2):
        v = g <= MAX_CP and (surrogates or not 0xD800 <= g <= 0xDFFF) and pred(chr(g))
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
    # the complement of what a guarded text may hold, as one negated bracket (compact: the allow set is short runs)
    guard = "[^" + bracket(ranges(guard_passes))[1:]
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

{{#- AC-11-103 Guard (#418): a character no ingredient or hidden-risk text may contain (NORM_GUARD): anything but
    printable ASCII and GUARD_ALLOWED_LATIN. -#}}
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


def _ts_ranges(rs: list[tuple[int, int]]) -> str:
    """Flattened [first, last] pairs, four pairs per line."""
    pairs = [f"0x{a:x}, 0x{b:x}," for a, b in rs]
    return "\n".join("  " + " ".join(pairs[i:i + 4]) for i in range(0, len(pairs), 4))


def render_ts() -> str:
    """AC-11-105 Where it applies 3 (#412) [safety]: the TypeScript twin of `is_separator`, JOINERS and `norm_gap`,
    as code-point ranges (code point 0 and the surrogates included: a lone surrogate, category Cs, is a separator
    and norm_gap as in Python; safety review round 1), so the recipe checker's list-item split never reads JavaScript's
    `\\p{...}` classes (they follow the Node runtime's Unicode version, not Python's)."""
    joiners = ", ".join(f"0x{ord(c):x}" for c in sorted(JOINERS))
    return f"""// GENERATED by `python -m flavor_pipeline.unicode_classes write` (Unicode \
{unicodedata.unidata_version}): do not edit.
// AC-11-103 SQL = Python (a), (c) and AC-11-105 Where it applies 3 (issue 412): the per-code-point classes of the
// list-item split, from pipeline/src/flavor_pipeline/unicode_classes.py (is_separator, JOINERS, norm_gap), never from
// JavaScript's Unicode property classes, which follow the Node runtime's Unicode version.

export type CharClass = "separator" | "joiner" | "word";

// [first, last] code-point ranges, flattened: a separator character (not a letter, number or mark, except the joiners)
const SEPARATOR_RANGES: readonly number[] = [
{_ts_ranges(ranges(is_separator, surrogates=True))}
];

// [first, last] code-point ranges, flattened: a character SQL lexicon_norm and Python norm may normalise differently
const NORM_GAP_RANGES: readonly number[] = [
{_ts_ranges(ranges(norm_gap, surrogates=True))}
];

// space, tab, hyphens, apostrophes and `&` (the separator word `and`)
const JOINERS: ReadonlySet<number> = new Set([{joiners}]);

function inRanges(flat: readonly number[], cp: number): boolean {{
  let lo = 0;
  let hi = flat.length / 2 - 1;
  while (lo <= hi) {{
    const mid = (lo + hi) >> 1;
    if (cp < flat[2 * mid]) hi = mid - 1;
    else if (cp > flat[2 * mid + 1]) lo = mid + 1;
    else return true;
  }}
  return false;
}}

/** The list-item class of one code point: a separator, a joiner, or part of a word. */
export function charClass(cp: number): CharClass {{
  if (inRanges(SEPARATOR_RANGES, cp)) return "separator";
  if (JOINERS.has(cp)) return "joiner";
  return "word";
}}

/** True for a character SQL `lexicon_norm` and Python `norm` may normalise differently (fail closed). */
export function isNormGap(cp: number): boolean {{
  return inRanges(NORM_GAP_RANGES, cp);
}}
"""


def _generated() -> list[tuple[Path, str]]:
    """(file, wanted text) of every generated file; the file is read from the module attribute at call time."""
    return [(MACRO_FILE, render()), (TS_FILE, render_ts())]


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if args not in (["write"], ["check"]):
        print("usage: python -m flavor_pipeline.unicode_classes write|check", file=sys.stderr)
        return 2
    files = _generated()
    if args == ["write"]:
        for path, want in files:
            path.write_text(want, encoding="utf-8")
            print(f"wrote {path}")
        return 0
    stale = 0
    for path, want in files:
        have = path.read_text(encoding="utf-8") if path.exists() else ""
        if have != want:
            print(f"{path} is out of date: run `python -m flavor_pipeline.unicode_classes write`", file=sys.stderr)
            stale += 1
        else:
            print(f"{path} is up to date")
    return 1 if stale else 0


if __name__ == "__main__":
    raise SystemExit(main())
