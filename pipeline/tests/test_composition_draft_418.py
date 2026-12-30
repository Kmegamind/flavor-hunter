"""#418: AC-11-103 follow-ups (docs/features/11-data-model.md AC-11-103 [safety], "Tests of #418" items 1-5).

- Item 1 (per character): each character item 1 of AC-11-103 names since #418 (U+00A0, U+2000 to U+200A, U+202F,
  U+205F, U+3000, U+FE63, U+FF0D, U+FF07, U+00A8, U+00B4, U+00B8) and each unassigned code point of the Fires bullet
  (U+0378, U+20F1) is a separator in SQL `list_item_ids` and in Python `list_items` ("kelp" + c + "noodles" is two
  list items), and its Fires case gets `wheat` through the dbt drafts, `removed_by_rule` and the label-composition
  expansion; each joiner of the Still shielded bullet (tab, `-`, U+2010, U+2011) keeps one list item.
- Item 2 (every code point): SQL = Python (a): every code point 1 to U+10FFFF without the surrogates is classified the
  same way by the SQL separator class (macro `list_separator_class`), under the database's collation AND under
  `collate "C"` (no dependence on the locale), and by the definition of AC-11-103 item 1 (which Python's
  `_is_separator` must equal). The check is shown to fail on a copy of the SQL class that keeps U+00A0 and U+20F1 as
  joiners. U+0000 is left out: Postgres text cannot hold it.
- Item 3 (property): a seeded set of PROPERTY_N >= 20,000 random strings: SQL = Python (b) separator characters of the
  original text, (c) the same list item per word where SQL `lexicon_norm` equals Python `norm`; where they differ,
  Python makes every word its own list item (fail closed). The seed and the number skipped by (c) are printed.
- Item 4 (description-rule check, composition.sql "no draft item names the trigger"): matching as before #410.
- Item 5 (rules file): no `description` rule has an exception.

Interfaces assumed (the #418 SQL side; see .agent-handoff/418/tests.md): `list_separator_class()` renders a regex (a
text expression usable with `~`) that matches exactly one separator character; `list_item_ids(text)` takes the
ORIGINAL text (item 1: the test reads the original characters) and returns an int[] aligned with
`string_to_array(lexicon_norm(text), ' ')`, equal for two words exactly when they lie in one list item.

Database work: one throwaway `fh_test_*` database (migrated, seed rules loaded by the real `load`), one
`dbt compile --inline` call for the three queries, and one round trip per query. Synthetic fixture data only;
non-ASCII characters are written as Unicode escapes.
"""

from __future__ import annotations

import json
import os
import random
import string
import tempfile
import unicodedata
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import STAGING_FIXTURES, _admin_url
from psycopg import sql
from psycopg.types.json import Jsonb
from test_composition_draft_410 import RULES_FILE, _adds, _appended, _dbt_compiled, _id, _removed, _seed_rules

from flavor_pipeline import composition_draft as cd
from flavor_pipeline.database import with_dbname
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

CASES_TABLE = "fh418_cases"
TEXTS_TABLE = "fh418_texts"
SPLIT = "\n-- fh418 split --\n"

# ------------------------------------------------------------------------------- AC-11-103 item 1 (#418)

# the characters item 1 names since #418, and the unassigned code points of the Fires bullet
NAMED_SEPARATORS: tuple[str, ...] = (
    "\u00a0", *(chr(c) for c in range(0x2000, 0x200B)), "\u202f", "\u205f", "\u3000", "\ufe63", "\uff0d", "\uff07",
    "\u00a8", "\u00b4", "\u00b8",
)
UNASSIGNED: tuple[str, ...] = ("\u0378", "\u20f1")
SEPARATORS_418 = (*NAMED_SEPARATORS, *UNASSIGNED)
# the joiners of the Still shielded bullet (the space is "kelp noodles" of #410)
JOINERS_418: tuple[str, ...] = ("\t", "-", "\u2010", "\u2011")

FIRES_418 = {f"kelp{c}noodles": "wheat" for c in SEPARATORS_418}
# U+FF07: Python `norm` folds it (NFKD) to an apostrophe and drops it ("kelpnoodles", one word) while SQL
# `lexicon_norm` makes it a space ("kelp noodles"). The two normalisations differ, `lexicon_norm` / `norm` are out of
# scope for #418, so Python cannot show two list items or add `wheat` in the label check for it: AC-11-103 SQL = Python
# (c) applies (Python fails closed). Spec gap reported in .agent-handoff/418/tests.md; the Python two-item and
# label-check cases leave it out, the SQL cases and `removed_by_rule` keep it.
NORM_GAP = frozenset({"kelp\uff07noodles"})
FIRES_418_PY = sorted(set(FIRES_418) - NORM_GAP)
SHIELDED_418 = {f"kelp{c}noodles": 'wheat (exception "kelp noodle" of item rule "noodle")' for c in JOINERS_418}

# AC-11-103 item 1: the joiners; `&` is not a separator character (it is the separator word `and`, item 2)
SPEC_JOINERS = frozenset(" \t-\u2010\u2011'\u2018\u2019&")


def spec_separator(c: str) -> bool:
    """AC-11-103 List items item 1: Unicode general category not L*, N* or M* (Unicode 15.0, Python 3.12
    `unicodedata`; an unassigned code point is `Cn`), except the joiners (and `&`)."""
    return c not in SPEC_JOINERS and unicodedata.category(c)[0] not in "LNM"


# ------------------------------------------------------------------------------- item 4: description-rule check

# A fixture `description` rule X = `flubber` (no rule of the seed file uses the word), adding `wheat` to `body`, with
# the exception `kelp flubber` (Y X); the description (version_note) names X; the draft item is "Y, X" or "Y X".
DESC_RULE_418 = cd.Rule("flubber", ("wheat",), cd.SCOPE_DESCRIPTION, ("kelp flubber",), "body")
DESC_NOTE = "flubber"
DESC_ITEMS: dict[str, str] = {"kelp, flubber": "wheat", "kelp flubber": "wheat"}

# ------------------------------------------------------------------------------- item 3: property strings

PROPERTY_SEED = 4182026
PROPERTY_N = 20_000


def _unassigned_bmp() -> list[str]:
    return [chr(c) for c in range(0x80, 0x10000)
            if not 0xD800 <= c <= 0xDFFF and unicodedata.category(chr(c)) == "Cn"]


def _property_strings(seed: int, n: int) -> list[str]:
    """n random strings of 1 to 8 tokens: Latin letters with and without accents, CJK, combining marks, digits,
    ASCII punctuation, every named separator and joiner, unassigned code points, `&` and the four separator words."""
    rng = random.Random(seed)
    accented = "\u00e0\u00e9\u00ee\u00f5\u00fc\u00e7\u00f1\u00c5\u00d8\u00df\u00e6\u0153\u0142\u0111\u01c5\u1ec7"
    combining = [chr(c) for c in (*range(0x0300, 0x0370), *range(0x20D0, 0x20F1), *range(0xFE20, 0xFE30))]
    unassigned = _unassigned_bmp()
    punct = string.punctuation.replace("&", "")
    named = [*SEPARATORS_418, *JOINERS_418, " ", "'", "\u2018", "\u2019", "\u2013", "\u3001", "\uff0c", "\n"]

    def word() -> str:
        w = "".join(rng.choice(string.ascii_letters + accented) for _ in range(rng.randint(1, 6)))
        if rng.random() < 0.3:
            i = rng.randint(0, len(w))
            w = w[:i] + rng.choice(combining) + w[i:]
        return w

    makers = (
        word,
        lambda: "".join(chr(rng.randint(0x4E00, 0x9FFF)) for _ in range(rng.randint(1, 3))),
        lambda: rng.choice(combining),
        lambda: str(rng.randint(0, 999)),
        lambda: rng.choice(punct),
        lambda: rng.choice(named),
        lambda: rng.choice(unassigned),
        lambda: "&",
        lambda: rng.choice((" and ", " or ", " with ", " plus ", "and", "or")),
    )
    out = []
    for _ in range(n):
        toks = [rng.choice(makers)() for _ in range(rng.randint(1, 8))]
        out.append("".join(t + rng.choice(("", " ", " ", "-", ", ")) for t in toks))
    return out


ITEM1_TEXTS = sorted({*FIRES_418, *SHIELDED_418})
PROPERTY_TEXTS = _property_strings(PROPERTY_SEED, PROPERTY_N)


# ------------------------------------------------------------------------------- helpers


def _canon(ids) -> list[int]:
    """A partition of words into list items, as 0, 1, 2 ... in order of first appearance."""
    seen: dict = {}
    return [seen.setdefault(i, len(seen)) for i in ids]


def _py_items(text: str) -> tuple[str, list[int]]:
    """Python `list_items`: norm(text) and the canonical list item of each of its words."""
    n, ranges = cd.list_items(text)
    ids, pos = [], 0
    for w in n.split():
        ids.append(next((k for k, (a, b) in enumerate(ranges) if a <= pos and pos + len(w) <= b), -1 - pos))
        pos += len(w) + 1
    return n, _canon(ids)


def _code_points() -> list[int]:
    return [c for c in range(1, 0x110000) if not 0xD800 <= c <= 0xDFFF]


def _mismatches(bits: str, want: str, cps: list[int]) -> list[int]:
    assert len(bits) == len(want) == len(cps)
    return [cps[i] for i in range(len(bits)) if bits[i] != want[i]]


def _fmt(cps: list[int], limit: int = 20) -> str:
    return f"{len(cps)} code points, first: " + ", ".join(f"U+{c:04X}" for c in cps[:limit])


# ------------------------------------------------------------------------------- the one database


@pytest.fixture(scope="module")
def db418(tmp_path_factory):
    """{"drafts": {dish_id: appended}, "classes": (default, collate C, mutant), "texts": {k: (norm, ids, seps)}}
    from one throwaway database: seed rules loaded by `load`, DESC_RULE_418 added to raw.draft_expansion_rules."""
    admin = _admin_url()
    if not admin:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_d418"
    try:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    url = with_dbname(admin, name)
    cls = "{{ list_separator_class() }}"
    inline = SPLIT.join((
        # 1: the dbt drafts
        "select c.dish_id, c.grammar, {{ draft_expand('c.grammar', 'c.canonical_name', 'c.variant_label', "
        "'c.dish_id', 'c.version_note') }} as draft from public." + CASES_TABLE + " as c",
        # 2: every code point, under the database collation, collate "C", and a mutant keeping U+00A0, U+20F1
        "select string_agg(case when x.c ~ " + cls + " then '1' else '0' end, '' order by x.cp), "
        "string_agg(case when (x.c collate \"C\") ~ " + cls + " then '1' else '0' end, '' order by x.cp), "
        "string_agg(case when x.c ~ ('(?![' || chr(160) || chr(8433) || '])(?:' || " + cls + " || ')') "
        "then '1' else '0' end, '' order by x.cp) "
        "from (select g as cp, chr(g) as c from generate_series(1, 1114111) as g "
        "where g < 55296 or g > 57343) as x",
        # 3: the texts: lexicon_norm, list_item_ids (original text), separator positions (1-based)
        "select t.k, {{ lexicon_norm('t.txt') }}, {{ list_item_ids('t.txt') }}, "
        "array(select i from generate_series(1, char_length(t.txt)) as i "
        "where substr(t.txt, i, 1) ~ " + cls + " order by i) "
        "from public." + TEXTS_TABLE + " as t",
    ))
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        compiled = _dbt_compiled(url, inline, Path(tempfile.mkdtemp(dir=tmp_path_factory.getbasetemp())))
        q_drafts, q_classes, q_texts = compiled.split(SPLIT.strip())
        out: dict = {}
        with psycopg.connect(url, autocommit=True) as c:
            c.execute("set jit = off")
            c.execute(sql.SQL("create table public.{} (dish_id text primary key, canonical_name text, "
                              "variant_label text, version_note text, grammar jsonb); "
                              "create table public.{} (k int primary key, txt text not null)").format(
                sql.Identifier(CASES_TABLE), sql.Identifier(TEXTS_TABLE)))
            r = DESC_RULE_418
            c.execute("insert into raw.draft_expansion_rules (trigger, scope, adds, exceptions, tier) "
                      "values (%s, %s, %s, %s, %s)", (r.trigger, r.scope, list(r.adds), list(r.exceptions), r.tier))
            rows = [(f"T-418-{i:03d}/ref", t, None) for i, t in enumerate(ITEM1_TEXTS)]
            rows += [(f"T-418-D{j:02d}/ref", t, DESC_NOTE) for j, t in enumerate(sorted(DESC_ITEMS))]
            with c.cursor() as cur:
                cur.executemany(sql.SQL("insert into public.{} values (%s, %s, null, %s, %s)").format(
                    sql.Identifier(CASES_TABLE)),
                    [(d, f"Fixture {d}", note, Jsonb({"body": [{"ingredient": t, "prominence": 0.6,
                                                                "drives": ["umami"]}]})) for d, t, note in rows])
                with cur.copy(sql.SQL("copy public.{} (k, txt) from stdin").format(
                        sql.Identifier(TEXTS_TABLE))) as cp:
                    for k, t in enumerate([*ITEM1_TEXTS, *PROPERTY_TEXTS]):
                        cp.write_row((k, t))
            got = {d: _appended(g, draft) for d, g, draft in c.execute(q_drafts).fetchall()}
            out["drafts"] = {t: got[d] for d, t, note in rows if note is None}
            out["desc"] = {t: got[d] for d, t, note in rows if note is not None}
            out["classes"] = c.execute(q_classes).fetchone()
            out["texts"] = {k: (n, ids, seps) for k, n, ids, seps in c.execute(q_texts).fetchall()}
        yield out
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _sql_text(db418, text: str) -> tuple[str, list[int], list[int]]:
    n, ids, seps = db418["texts"][ITEM1_TEXTS.index(text)]
    return n, list(ids or []), list(seps or [])


# ------------------------------------------------------------------------------- item 1: Python side


@pytest.mark.parametrize("text", FIRES_418_PY, ids=_id)
def test_418_named_separator_splits_python_list_items(text):
    """AC-11-103 item 1, Tests of #418 item 1 [safety]: "kelp" + c + "noodles" is two list items in Python
    `list_items` for each character named by #418 and each unassigned code point (the test reads the original
    character, not the NFKD fold)."""
    n, ids = _py_items(text)
    assert (n, ids) == ("kelp noodles", [0, 1]), (n, ids)


@pytest.mark.parametrize("text", FIRES_418_PY, ids=_id)
def test_418_named_separator_fires_label_check(text):
    """AC-11-103 Fires (#418), Every path (AC-11-56 label-composition expansion) [safety]: the `noodle` rule adds
    `wheat`."""
    assert "wheat" in _adds(text, _seed_rules()), _adds(text, _seed_rules())


@pytest.mark.parametrize("text", sorted(FIRES_418), ids=_id)
def test_418_named_separator_shows_no_removal(text):
    """AC-11-103 Fires (#418), AC-11-76 [safety]: a draft lacking `wheat` is not explained by the exception:
    `removed_by_rule` has no exception entry."""
    got = _removed(text, _seed_rules())
    assert "exception" not in got, got


def test_418_ff07_python_fails_closed():
    """AC-11-103 SQL = Python (c) on U+FF07 (NORM_GAP): Python `norm` gives one word, so every word is its own list
    item and no exception of several words applies."""
    n, ids = _py_items("kelp\uff07noodles")
    assert (n, ids) == ("kelpnoodles", [0])


@pytest.mark.parametrize("text", sorted(SHIELDED_418), ids=_id)
def test_418_joiner_keeps_one_python_list_item(text):
    """AC-11-103 Still shielded (#418): a tab, `-`, U+2010 or U+2011 joins; one list item, the exception shields."""
    n, ids = _py_items(text)
    assert (n, ids) == ("kelp noodles", [0, 0]), (n, ids)
    assert not _adds(text, _seed_rules()) & {"wheat"}
    assert _removed(text, _seed_rules()) == SHIELDED_418[text]


# ------------------------------------------------------------------------------- item 1: SQL side, agreeing


@pytest.mark.parametrize("text", sorted(FIRES_418), ids=_id)
def test_418_named_separator_splits_sql_list_items(db418, text):
    """AC-11-103 item 1, SQL = Python [safety]: SQL `list_item_ids` makes "kelp" + c + "noodles" two list items,
    like Python, and the separator class matches c."""
    n, ids, seps = _sql_text(db418, text)
    assert (n, _canon(ids)) == ("kelp noodles", [0, 1]), (n, ids)
    assert seps == [5], seps


@pytest.mark.parametrize("text", sorted(FIRES_418), ids=_id)
def test_418_named_separator_fires_draft_expand(db418, text):
    """AC-11-103 Fires (#418), dbt `draft_expand` [safety]: `wheat` is appended, as in the Python paths."""
    got = db418["drafts"][text]
    assert got == ["wheat"], got
    if text not in NORM_GAP:
        assert set(got) == _adds(text, _seed_rules()) & {"wheat", "wheat flour"}


@pytest.mark.parametrize("text", sorted(SHIELDED_418), ids=_id)
def test_418_joiner_keeps_one_sql_list_item_and_shields(db418, text):
    """AC-11-103 Still shielded (#418), dbt: one list item, nothing appended, as in Python."""
    n, ids, seps = _sql_text(db418, text)
    assert (n, _canon(ids), seps) == ("kelp noodles", [0, 0], []), (n, ids, seps)
    assert db418["drafts"][text] == [], db418["drafts"][text]


# ------------------------------------------------------------------------------- item 2: every code point


def test_418_python_separator_matches_the_definition_on_every_code_point():
    """AC-11-103 SQL = Python (a), Python side: `_is_separator` equals item 1's definition on every code point
    (`&` is not a separator character; it becomes the separator word `and`)."""
    bad = [c for c in [0, *_code_points()] if cd._is_separator(chr(c)) != spec_separator(chr(c))]
    assert not bad, _fmt(bad)


@pytest.fixture(scope="module")
def spec_bits() -> tuple[list[int], str]:
    cps = _code_points()
    return cps, "".join("1" if spec_separator(chr(c)) else "0" for c in cps)


def test_418_sql_separator_class_matches_python_on_every_code_point(db418, spec_bits):
    """AC-11-103 SQL = Python (a) [safety]: the SQL separator class classifies every code point (1 to U+10FFFF, no
    surrogates) as item 1 does, under the database collation."""
    cps, want = spec_bits
    bad = _mismatches(db418["classes"][0], want, cps)
    assert not bad, _fmt(bad)


def test_418_sql_separator_class_does_not_depend_on_the_locale(db418, spec_bits):
    """AC-11-103 SQL = Python (a): no dependence on the database's locale: under `collate "C"` the class gives the
    same answer on every code point."""
    cps, want = spec_bits
    bad = _mismatches(db418["classes"][1], want, cps)
    assert not bad, _fmt(bad)


def test_418_code_point_check_fails_on_a_class_keeping_nbsp_or_u20f1_as_joiner(db418, spec_bits):
    """Tests of #418 item 2: the code-point check is strong enough: on a copy of the SQL class that keeps U+00A0
    and U+20F1 as joiners it reports exactly those two beyond the real class's mismatches."""
    cps, want = spec_bits
    real = set(_mismatches(db418["classes"][0], want, cps))
    mutant = set(_mismatches(db418["classes"][2], want, cps))
    assert mutant - real == {0xA0, 0x20F1} - real
    assert {0xA0, 0x20F1} <= mutant


# ------------------------------------------------------------------------------- item 3: property test


@pytest.fixture(scope="module")
def property_results(db418):
    """For every property string: (text, sql norm, sql canonical ids, sql separator positions)."""
    base = len(ITEM1_TEXTS)
    out = []
    for k, t in enumerate(PROPERTY_TEXTS):
        n, ids, seps = db418["texts"][base + k]
        out.append((t, n, _canon(ids or []), list(seps or [])))
    return out


def test_418_property_separator_characters_agree(property_results):
    """AC-11-103 SQL = Python (b) [safety]: on every one of the >= 20,000 seeded strings, SQL and Python split at
    the same separator characters of the original text."""
    print(f"#418 property test: seed {PROPERTY_SEED}, {len(property_results)} strings")
    assert len(property_results) >= 20_000
    bad = [(t, seps) for t, _, _, seps in property_results
           if seps != [i + 1 for i, ch in enumerate(t) if spec_separator(ch)]]
    assert not bad, f"{len(bad)} strings differ, first: {[(_id(t), s) for t, s in bad[:5]]}"


def test_418_property_list_items_agree_where_norms_agree(property_results):
    """AC-11-103 SQL = Python (b), (c) [safety]: where SQL `lexicon_norm` equals Python `norm`, every word gets the
    same list item on both sides (same separator words too); the number of strings skipped is printed."""
    skipped, bad = 0, []
    for t, n, ids, _ in property_results:
        pn, pids = _py_items(t)
        if n != pn:
            skipped += 1
            continue
        if ids != pids:
            bad.append((t, ids, pids))
    print(f"#418 property test: seed {PROPERTY_SEED}, {skipped} of {len(property_results)} strings skipped by (c) "
          "(SQL and Python normalisations differ)")
    assert skipped < len(property_results)
    assert not bad, f"{len(bad)} strings differ, first: {[(_id(t), s, p) for t, s, p in bad[:5]]}"


def test_418_property_python_fails_closed_where_norms_differ(property_results):
    """AC-11-103 SQL = Python (c) [safety]: where the two normalisations differ, Python makes every word its own
    list item, so a multi-word exception never applies there (fail closed)."""
    bad = []
    for t, n, _, _ in property_results:
        pn, pids = _py_items(t)
        if n != pn and pids != list(range(len(pn.split()))):
            bad.append((t, pids))
    assert not bad, f"{len(bad)} strings not fail-closed, first: {[(_id(t), p) for t, p in bad[:5]]}"


# ------------------------------------------------------------------------------- item 4: description-rule check


@pytest.mark.parametrize("item", sorted(DESC_ITEMS), ids=_id)
def test_418_description_rule_check_keeps_pre_410_matching(db418, item):
    """AC-11-103 Description-rule check [safety]: a fixture `description` rule `flubber` (adds `wheat`, exception
    `kelp flubber`, no item rule on `flubber`), a description naming `flubber`: the draft item "kelp, flubber" does
    not name the trigger (the exception shields across the comma, as before #410), so `wheat` is appended; so it is
    for "kelp flubber"."""
    got = db418["desc"][item]
    assert got == [DESC_ITEMS[item]], got


# ------------------------------------------------------------------------------- item 5: rules file


def _description_rules_with_exceptions(path: Path) -> list[str]:
    data = json.loads(path.read_text(encoding="utf-8"))
    return [e["trigger"] for e in data["rules"] if e.get("scope", "item") == "description" and e.get("exceptions")]


def test_418_no_description_rule_of_the_rules_file_has_an_exception():
    """AC-11-103 Rules file (#418): no `description` rule has an exception (a spec change decides first how the
    Description-rule check treats one). Passes on 1.3.0: it guards the file."""
    assert _description_rules_with_exceptions(RULES_FILE) == []
    assert any(e.get("scope") == "description"
               for e in json.loads(RULES_FILE.read_text(encoding="utf-8"))["rules"])


def test_418_rules_file_check_fails_on_a_copy_with_a_description_exception(tmp_path):
    """AC-11-103 Rules file (#418): the check fails on a fixture copy that gives the `carbonara` description rule
    an exception."""
    data = json.loads(RULES_FILE.read_text(encoding="utf-8"))
    for e in data["rules"]:
        if e["trigger"] == "carbonara" and e.get("scope") == "description":
            e["exceptions"] = ["vegan carbonara"]
    copy = tmp_path / "draft_expansion_rules.json"
    copy.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    assert _description_rules_with_exceptions(copy) == ["carbonara"]
