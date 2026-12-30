"""#412: AC-11-105 [safety]: a lexicon exception, an evidence exception or a free-from phrase shields a term only within
one list item (list items = AC-11-103 List items + SQL = Python, fail-closed cases (c) and (d) included).

Tests (docs/features/11-data-model.md AC-11-105 Tests 1 to 9):

- The spec reference (list_item_reference.py) agrees with every case the AC lists (SPEC_*), so the checks below test
  the code against the spec, not against itself.
- The shared fixture list `fixtures/lexicon_list_items/cases.json` (Tests 6): every case text of Tests 1 to 5 and 8,
  texts without a separator, and the TypeScript drift texts, each with its expected lexicon hits per rule (definite and
  may-contain terms), its gluten evidence and its peanut, tree nut and sesame evidence, written by the spec reference
  (`FH_WRITE_412_CASES=1` rewrites it). The same file is read by the Vitest tests of the TypeScript twin
  (apps/web/src/engine/lexicon/list-items.test.ts), so Python, SQL and TypeScript are held to one list.
- Python (Where it applies 1): `lexicon.match_rules` / `may_contain_rules`, `label.dietary.lexicon_blocks`, the
  label-composition check (`composition_draft.label_warn`) and `composition_draft.hidden_found`.
- SQL (Where it applies 2): one throwaway `fh_test_*` database (migrated, staging fixtures loaded, the seeds
  `wheat_evidence` and `nut_sesame_evidence` built), the macros `dietary_ingredient_hits` and `dietary_derived` (the
  catalog and draft models both call them) on one fixture dish per case text, every rule labelled `unknown`, and step 3
  (hidden forms in names) of the macro `draft_expand`, all through `dbt compile --inline`.
- TypeScript table (Where it applies 3, Tests 9): the generated per-code-point table next to `lexicon.ts` classifies
  every code point 0..U+10FFFF (no surrogates) as `flavor_pipeline.unicode_classes` does (separator / joiner / word,
  and `norm_gap`), and equals the generator's output (not stale).

Interfaces assumed (new in #412; see .agent-handoff/412/tests.md): `unicode_classes.TS_FILE` (the generated file,
`apps/web/src/engine/lexicon/unicode-classes.generated.ts`), `unicode_classes.render_ts()` (its text) and
`unicode_classes.main(["check"])` also failing on a stale TS file; the generated module exports
`charClass(cp: number): "separator" | "joiner" | "word"` and `isNormGap(cp: number): boolean`.

Synthetic texts only; non-ASCII characters are written as Unicode escapes.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import unicodedata
import uuid
from pathlib import Path

import list_item_reference as lr
import psycopg
import pytest
from conftest import STAGING_FIXTURES, _admin_url
from nut_sesame_reference import NUT_SESAME_RULES, free_from_phrases
from psycopg import sql
from psycopg.types.json import Jsonb
from test_composition_draft_410 import _dbt_compiled
from test_wheat_evidence import STATUS_COLUMNS, evidence_lists

from flavor_pipeline import composition_draft as cd
from flavor_pipeline import lexicon as lx
from flavor_pipeline import unicode_classes as uc
from flavor_pipeline.database import with_dbname
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.label import dietary as ld
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

HERE = Path(__file__).parent
REPO = HERE.parents[1]
CASES_FILE = HERE / "fixtures" / "lexicon_list_items" / "cases.json"
TS_TABLE = REPO / "apps" / "web" / "src" / "engine" / "lexicon" / "unicode-classes.generated.ts"
SPLIT = "\n-- fh412 split --\n"
NC = "not_compatible"

# ------------------------------------------------------------------------------- the cases of AC-11-105 Tests

# Tests 1: the four measured texts -> (rule key, term) pairs that must be definite hits
MEASURED = {
    "ground beef, chorizo and fried egg": {("pork", "chorizo"), ("halal", "chorizo")},
    "Turkey; bacon; Mornay sauce; toast": {("pork", "bacon"), ("halal", "bacon")},
    "beurre blanc (butter, shallot, white wine, vinegar)": {("halal", "wine")},
    "Red wine; vinegar": {("halal", "wine")},
}
# the dietary rules each measured text must break (recipe checker; catalog status not_compatible from ingredients)
MEASURED_RULES = {
    "ground beef, chorizo and fried egg": ("pork_free", "halal"),
    "Turkey; bacon; Mornay sauce; toast": ("pork_free", "halal"),
    "beurre blanc (butter, shallot, white wine, vinegar)": ("halal",),
    "Red wine; vinegar": ("halal",),
}

# Tests 2: each separator character of AC-11-103 List items 1 and each separator word (and `&`)
SEPARATOR_CHARS: tuple[str, ...] = (
    ",", ";", "/", "\\", "|", ":", ".", "(", ")", "[", "]", "+", '"', "\n",
    "\u00b7", "\u2022", "\u2013", "\u2014", "\uff0c", "\u3001", "\uff1b", "\uff1a", "\uff0f", "\uff08", "\uff09",
    # added by #418: other space, hyphen and apostrophe forms, spacing accents
    "\u00a0", *(chr(c) for c in range(0x2000, 0x200B)), "\u202f", "\u205f", "\u3000", "\ufe63", "\uff0d", "\uff07",
    "\u00a8", "\u00b4", "\u00b8",
)
# U+FF07: Python `norm` (NFKD -> apostrophe, dropped) reads "turkey\uff07bacon" as the one word "turkeybacon", so no
# term occurs at all in Python or TypeScript (the normalisation gap of AC-11-103 SQL = Python (c), which #412 does not
# change); SQL `lexicon_norm` makes it a space and fails closed. It is checked on the SQL side only, as in #418.
NO_PY_WORD_BREAK = frozenset({"\uff07"})
SEPARATOR_WORDS = ("and", "or", "with", "plus", "&")
SEP_TEXTS = [f"turkey{c}bacon" for c in SEPARATOR_CHARS] + [f"turkey {w} bacon" for w in SEPARATOR_WORDS]
SEP_TEXTS_PY = [t for t in SEP_TEXTS if not any(c in t for c in NO_PY_WORD_BREAK)]

# Tests 3: one list item still shields -> (rule key, term that must NOT be a hit)
STILL_SHIELDED = {
    "turkey bacon": ("pork", "bacon"),
    "smoked turkey bacon strips": ("pork", "bacon"),
    "turkey-bacon": ("pork", "bacon"),
    "beef chorizo": ("pork", "chorizo"),
    "wine vinegar": ("halal", "wine"),
    "red wine vinegar": ("halal", "wine"),
    "oyster mushroom": ("shellfish", "oyster"),
    "coconut milk": ("dairy", "milk"),
}
BUTTER = "butter and peanut butter"  # still gives `butter` (the example of matching rule 3)

# Tests 4: gluten evidence
GLUTEN_YES = ("rice, flour", "soy, milk and honey glaze")
GLUTEN_NO = ("rice flour", "soy milk")
SOY_SAUCE_YES = ("soy, milk and honey glaze",)
SOY_SAUCE_NO = ("soy milk",)

# Tests 5: free-from -> the nut and sesame rules with evidence
FREE_FROM = {
    "pine nut, free-range egg": {"tree_nut_free"},
    "peanut-free sauce, crushed peanuts": {"peanut_free"},
    "nut-free pesto": set(),
    "peanut-free satay sauce": set(),
    "sesame-free hummus": set(),
    "no peanuts": set(),
    "peanut-free sauce with cashews": {"tree_nut_free"},
}

# Tests 8: fail-closed list items (a combining tilde U+0303, a norm_gap character)
TILDE = "jalapen\u0303o"
FAIL_CLOSED_BACON = f"turkey bacon, {TILDE}"
FAIL_CLOSED_NUT = f"nut-free pine nut pesto, {TILDE}"
PLAIN_BACON = "turkey bacon, jalapeno"
PLAIN_NUT = "nut-free pine nut pesto, jalapeno"

# Hidden forms in names (draft_expand step 3, label-composition check, hidden_found, lexicon_blocks): the shellfish and
# veg exception `vegetarian oyster sauce` spans the comma in the first text only
NAME_SPANS = "Vegetarian, oyster sauce noodles"
NAME_ONE_ITEM = "Vegetarian oyster sauce noodles"

# TypeScript drift: code points Python 3.12 (Unicode 15.0) calls unassigned (separators and norm_gap characters);
# U+1C89 is a letter in Unicode 16.0, which a newer Node runtime may use (AC-11-105 Where it applies 3)
DRIFT = ("turkey\u0378bacon", "turkey\u20f1bacon", "turkey bacon \u1c89")

# texts without a separator (one list item; their hits do not change)
NO_SEPARATOR = ("smoked pork belly", "fish sauce", "shrimp paste", "garlic ginger scallion", "roasted peanuts",
                "toasted sesame seeds", "wheat noodles", "light soy sauce", "chicken thigh", "tahini dressing",
                "crushed walnuts", "salted butter", "beef chorizo sausage", "dry sherry", "kelp noodles")

# Lone surrogates (safety review round 1, #412): Python 3.12 calls U+D800..U+DFFF category Cs, so a lone surrogate is a
# separator and a norm_gap character (every word its own list item) and the `oyster mushroom` exception does not apply.
# A JavaScript string can hold one too, so the TypeScript split must agree. Postgres text cannot hold a lone surrogate
# (invalid UTF-8), so these cases are Python and TypeScript only (SQL_TEXTS leaves them out).
SURROGATES = ("oyster\ud800mushroom", "oyster\udc00mushroom")

ALL_TEXTS: tuple[str, ...] = tuple(dict.fromkeys([
    *MEASURED, *SEP_TEXTS, *STILL_SHIELDED, BUTTER, *GLUTEN_YES, *GLUTEN_NO, *FREE_FROM, FAIL_CLOSED_BACON,
    FAIL_CLOSED_NUT, PLAIN_BACON, PLAIN_NUT, NAME_SPANS, NAME_ONE_ITEM, *DRIFT, *NO_SEPARATOR, *SURROGATES,
]))
SQL_TEXTS: tuple[str, ...] = tuple(t for t in ALL_TEXTS if t not in SURROGATES)


def _id(text: str) -> str:
    return text.encode("unicode_escape").decode("ascii")[:60]


# ------------------------------------------------------------------------------- the spec reference and the cases file


def _gluten_lists() -> dict[str, list[str]]:
    return evidence_lists()


def _expected(text: str) -> dict:
    lists = _gluten_lists()
    return {
        "text": text,
        "hits": lr.rule_hits(text),
        "gluten_evidence": lr.gluten_evidence(text, lists),
        "nut_sesame_evidence": sorted(r for r, k in NUT_SESAME_RULES.items()
                                      if lr.free_from_evidence(text, k, free_from_phrases(k))),
    }


def _render_cases() -> str:
    doc = {
        "about": ("AC-11-105 (#412) shared fixture list for Python, SQL and TypeScript: written by the spec reference "
                  "pipeline/tests/list_item_reference.py (FH_WRITE_412_CASES=1 uv run --project pipeline pytest "
                  "pipeline/tests/test_lexicon_list_items_412.py -k cases_file). hits: lexicon rule key -> definite "
                  "(terms and hidden forms) and may_contain terms found; an exception or free-from phrase applies only "
                  "within one list item. Synthetic texts; non-ASCII as JSON escapes."),
        "lexicon_version": lx.load_lexicon()["version"],
        "cases": [_expected(t) for t in ALL_TEXTS],
    }
    return json.dumps(doc, indent=1, ensure_ascii=True, sort_keys=False) + "\n"


def _cases() -> dict[str, dict]:
    doc = json.loads(CASES_FILE.read_text(encoding="utf-8"))
    return {c["text"]: c for c in doc["cases"]}


def test_cases_file_is_the_spec_reference_output():
    """AC-11-105 Tests 6: the shared fixture list holds every case text and equals what the spec reference gives
    (lexicon version aside), so the Vitest twin and the SQL check read the spec's answers."""
    want = _render_cases()
    if os.environ.get("FH_WRITE_412_CASES") == "1":
        CASES_FILE.parent.mkdir(parents=True, exist_ok=True)
        CASES_FILE.write_text(want, encoding="utf-8")
    have = json.loads(CASES_FILE.read_text(encoding="utf-8"))
    assert have["cases"] == json.loads(want)["cases"], "cases.json is stale: rewrite it with FH_WRITE_412_CASES=1"
    assert CASES_FILE.read_bytes().isascii(), "the fixture must hold non-ASCII text as JSON escapes"


@pytest.mark.parametrize("text", sorted(MEASURED), ids=_id)
def test_reference_measured_texts(text):
    """Tests 1 (reference): the measured texts give the term for the rules listed."""
    hits = lr.rule_hits(text)
    for key, term in MEASURED[text]:
        assert term in hits.get(key, {}).get("definite", []), (key, term, hits)


def test_reference_on_the_other_spec_cases():
    """Tests 2 to 5 and 8 (reference): every listed case, so the cases file holds the spec's answers."""
    lists = _gluten_lists()
    for t in SEP_TEXTS_PY:
        assert "bacon" in lr.rule_hits(t).get("pork", {}).get("definite", []), _id(t)
    for t, (key, term) in STILL_SHIELDED.items():
        assert term not in lr.rule_hits(t).get(key, {}).get("definite", []), t
    assert "butter" in lr.rule_hits(BUTTER)["dairy"]["definite"]
    assert all(lr.gluten_evidence(t, lists) for t in GLUTEN_YES)
    assert not any(lr.gluten_evidence(t, lists) for t in GLUTEN_NO)
    assert all(lr.soy_sauce_match(t, lists) for t in SOY_SAUCE_YES)
    assert not any(lr.soy_sauce_match(t, lists) for t in SOY_SAUCE_NO)
    for t, want in FREE_FROM.items():
        got = {r for r, k in NUT_SESAME_RULES.items() if lr.free_from_evidence(t, k, free_from_phrases(k))}
        assert got == want, t
    for t in (FAIL_CLOSED_BACON,):
        h = lr.rule_hits(t)
        assert "bacon" in h["pork"]["definite"] and "bacon" in h["halal"]["definite"]
    assert lr.free_from_evidence(FAIL_CLOSED_NUT, "treenut", free_from_phrases("treenut"))
    assert "bacon" not in lr.rule_hits(PLAIN_BACON).get("pork", {}).get("definite", [])
    assert not lr.free_from_evidence(PLAIN_NUT, "treenut", free_from_phrases("treenut"))
    for t in DRIFT:
        assert "bacon" in lr.rule_hits(t).get("pork", {}).get("definite", []), _id(t)


# ------------------------------------------------------------------------------- Python (Where it applies 1)


@pytest.mark.parametrize("text", ALL_TEXTS, ids=_id)
def test_python_match_rules_equal_the_shared_cases(text):
    """Tests 1, 2, 3, 6, 8 [safety]: `lexicon.match_rules` and `may_contain_rules` give the rules of the shared fixture
    list for every text (an exception that spans a list separator shields nothing)."""
    lex = lx.load_lexicon()
    case = _cases()[text]
    definite = {k for k, v in case["hits"].items() if v["definite"]}
    may = {k for k, v in case["hits"].items() if v["may_contain"] and not v["definite"]}
    assert lx.match_rules(text, lex) == definite
    assert lx.may_contain_rules(text, lex) == may


@pytest.mark.parametrize("text", SEP_TEXTS_PY, ids=_id)
def test_python_each_separator_unshields_bacon_for_pork(text):
    """Tests 2 [safety]: `turkey<separator>bacon` gives `bacon` for `pork` (and `halal`) for every separator character
    and word."""
    lex = lx.load_lexicon()
    assert {"pork", "halal"} <= lx.match_rules(text, lex)


@pytest.mark.parametrize("text", sorted(STILL_SHIELDED), ids=_id)
def test_python_one_list_item_still_shields(text):
    """Tests 3: an exception within one list item still shields (no hit for that rule)."""
    key, _ = STILL_SHIELDED[text]
    assert key not in lx.match_rules(text, lx.load_lexicon())


def test_python_butter_and_peanut_butter_still_gives_butter():
    assert "dairy" in lx.match_rules(BUTTER, lx.load_lexicon())


def test_python_fail_closed_text_gives_bacon_and_plain_text_does_not():
    """Tests 8 [safety]: a `norm_gap` character (U+0303) makes every word its own list item: `bacon` for `pork` and
    `halal`; the same text with a plain `jalapeno` is one item before the comma and shields."""
    lex = lx.load_lexicon()
    assert {"pork", "halal"} <= lx.match_rules(FAIL_CLOSED_BACON, lex)
    assert not {"pork", "halal"} & lx.match_rules(PLAIN_BACON, lex)


def test_lexicon_blocks_sees_a_spanning_exception():
    """Where it applies 1 (`lexicon_blocks` of the LLM label gate) [safety]: an item whose shellfish exception spans a
    separator blocks a `compatible` shellfish label; the one-item text does not match shellfish at all."""
    lex = lx.load_lexicon()

    def dish(text: str) -> ld.DishIn:
        return ld.DishIn("T-412/ref", "Fixture dish", "China", "China", "main",
                         {"body": [{"ingredient": text, "prominence": 0.6, "drives": ["umami"]}]}, None)

    assert ld.lexicon_blocks(dish(NAME_SPANS), "shellfish_free", lex)
    assert not ld.lexicon_blocks(dish(NAME_ONE_ITEM), "shellfish_free", lex)


def test_label_composition_check_flags_a_name_with_a_spanning_exception():
    """Where it applies 1 (label-composition check, AC-11-56) [safety]: a canonical name whose `oyster mushroom`
    exception (shellfish, veg, vegan) spans the comma names `oyster`, which the draft lacks, so the dish is flagged; the
    one-item name is shielded and not flagged."""
    lex = lx.load_lexicon()
    rules = cd.load_expansion_rules()
    spans = cd.label_warn(None, "T-412/ref", None, ["bok choy", "garlic"], lex, rules,
                          canonical_name="Oyster, mushroom stir fry")
    one = cd.label_warn(None, "T-412/ref", None, ["bok choy", "garlic"], lex, rules,
                        canonical_name="Oyster mushroom stir fry")
    assert "oyster" in spans
    assert one == []


def test_hidden_found_lists_a_hidden_form_behind_a_spanning_exception():
    """Where it applies 1 (`hidden_found`, the sheet column) [safety]: `oyster sauce (shellfish)` is listed when its
    exception spans a separator, and not when the exception lies in one list item."""
    lex = lx.load_lexicon()
    assert "oyster sauce (shellfish)" in cd.hidden_found([NAME_SPANS], lex)
    assert "oyster sauce (shellfish)" not in cd.hidden_found([NAME_ONE_ITEM], lex)


def test_hidden_found_fail_closed_text_lists_the_hidden_form():
    """Tests 8 on `hidden_found`: the fail-closed text (U+0303) makes `vegetarian oyster sauce` span list items."""
    lex = lx.load_lexicon()
    assert "oyster sauce (shellfish)" in cd.hidden_found([f"vegetarian oyster sauce, {TILDE}"], lex)
    assert "oyster sauce (shellfish)" not in cd.hidden_found(["vegetarian oyster sauce, jalapeno"], lex)


# ------------------------------------------------------------------------------- SQL (Where it applies 2)

DISHES = "fh412_dishes"
LABELS = "fh412_labels"
HITS = "fh412_hits"
LLM = "fh412_llm"
NAMES = "fh412_names"
NAME_GRAMMAR = {"body": [{"ingredient": "bok choy", "prominence": 0.6, "drives": ["umami"]}]}
NAME_CASES = {"T-412-N1/ref": NAME_SPANS, "T-412-N2/ref": NAME_ONE_ITEM,
              "T-412-N3/ref": f"Vegetarian oyster sauce {TILDE}"}


def _dish_ids() -> dict[str, str]:
    return {t: f"T-412-{i:03d}/ref" for i, t in enumerate(SQL_TEXTS)}


@pytest.fixture(scope="module")
def db412(tmp_path_factory):
    """{"hits": {text: {rule_key: (match_class, terms)}}, "derived": {(text, rule): (status, source, derived_from)},
    "names": {dish_id: appended items}} from one throwaway database."""
    admin = _admin_url()
    if not admin:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_d412"
    try:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    url = with_dbname(admin, name)
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        assert run_dbt(["seed", "--select", "wheat_evidence", "nut_sesame_evidence"], url) == 0
        inline = SPLIT.join((
            "select h.dish_id, h.origin, h.rule_key, h.match_class, h.matched_terms, h.ingredient, h.is_optional, "
            "h.grammar_part, h.position from (" + "{{ dietary_ingredient_hits('public." + DISHES + "') }}) as h",
            "select d.dish_id, d.rule, d.status::text, d.source, d.derived_from from ("
            "{{ dietary_derived('public." + LABELS + "', 'public." + DISHES + "', 'public." + HITS + "', 'public."
            + LLM + "') }}) as d",
            "select c.dish_id, c.grammar, {{ draft_expand('c.grammar', 'c.canonical_name', 'c.variant_label', "
            "'c.dish_id', 'c.version_note') }} as draft from public." + NAMES + " as c",
        ))
        compiled = _dbt_compiled(url, inline, Path(tempfile.mkdtemp(dir=tmp_path_factory.getbasetemp())))
        q_hits, q_derived, q_names = compiled.split(SPLIT.strip())
        ids = _dish_ids()
        out: dict = {}
        with psycopg.connect(url, autocommit=True) as c:
            c.execute("set jit = off")
            c.execute(sql.SQL(
                "create table public.{d} (dish_id text primary key, flavour_grammar jsonb, "
                "hidden_ingredient_risks text); "
                "create table public.{lb} (dish_id text, rule text, status public.dietary_status, "
                "source_column text); "
                "create table public.{llm} (dish_id text, rule text, status public.dietary_status, "
                "label_version text); "
                "create table public.{n} (dish_id text primary key, canonical_name text, variant_label text, "
                "version_note text, grammar jsonb)").format(
                d=sql.Identifier(DISHES), lb=sql.Identifier(LABELS), llm=sql.Identifier(LLM), n=sql.Identifier(NAMES)))
            with c.cursor() as cur:
                cur.executemany(sql.SQL("insert into public.{} values (%s, %s, null)").format(sql.Identifier(DISHES)),
                                [(d, Jsonb({"body": [{"ingredient": t, "prominence": 0.6, "drives": ["umami"]}]}))
                                 for t, d in ids.items()])
                cur.executemany(sql.SQL("insert into public.{} values (%s, %s, 'unknown', %s)").format(
                    sql.Identifier(LABELS)),
                    [(d, rule, col) for d in ids.values() for rule, col in STATUS_COLUMNS.items()])
                cur.executemany(sql.SQL("insert into public.{} values (%s, %s, null, null, %s)").format(
                    sql.Identifier(NAMES)), [(d, n, Jsonb(NAME_GRAMMAR)) for d, n in NAME_CASES.items()])
            c.execute(sql.SQL("create table public.{} as ").format(sql.Identifier(HITS)) + sql.SQL(q_hits))
            by_id = {d: t for t, d in ids.items()}
            hits: dict[str, dict[str, tuple[str, list[str]]]] = {}
            for d, origin, key, mclass, terms, *_ in c.execute(sql.SQL("select * from public.{}").format(
                    sql.Identifier(HITS))).fetchall():
                assert origin == "grammar"
                hits.setdefault(by_id[d], {})[key] = (mclass, sorted(terms))
            out["hits"] = hits
            out["derived"] = {(by_id[d], r): (s, src, df) for d, r, s, src, df in c.execute(q_derived).fetchall()}
            names = {}
            for d, g, draft in c.execute(q_names).fetchall():
                names[d] = [i["ingredient"] for tier, items in draft.items()
                            for i in items[len(g.get(tier, [])):]]
            out["names"] = names
        yield out
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


# SQL `lexicon_norm` reads U+FF07 as a space where Python `norm` drops it (AC-11-103 SQL = Python (c), out of scope
# here): the SQL text is two words that fail closed, so its expected hits are those of the same two words split by a
# separator character
SQL_READS_AS = {"turkey\uff07bacon": "turkey\u00a0bacon"}


def _sql_case(text: str) -> dict:
    return _cases()[SQL_READS_AS.get(text, text)]


def _want_hits(case: dict) -> dict[str, tuple[str, list[str]]]:
    return {k: ("definite" if v["definite"] else "may_contain", sorted({*v["definite"], *v["may_contain"]}))
            for k, v in case["hits"].items()}


@pytest.mark.parametrize("text", SQL_TEXTS, ids=_id)
def test_sql_ingredient_hits_equal_the_shared_cases(db412, text):
    """Tests 1, 2, 3, 6, 8 [safety]: the macro `dietary_ingredient_hits` (catalog `int_dietary_ingredient_hits` and the
    draft model) gives, per rule, the match class and terms of the shared fixture list."""
    assert db412["hits"].get(text, {}) == _want_hits(_sql_case(text))


def _want_status(case: dict, rule: str, text: str) -> tuple[str, str, str]:
    """AC-11-13, AC-11-80, AC-11-90 with AC-11-105: every rule is labelled `unknown`; evidence -> not_compatible from
    ingredients, derived_from the item."""
    if rule == "gluten_free":
        ev = case["gluten_evidence"]
    elif rule in NUT_SESAME_RULES:
        ev = rule in case["nut_sesame_evidence"]
    else:
        ev = bool(case["hits"].get(STATUS_COLUMNS[rule].removesuffix("_status"), {}).get("definite"))
    return (NC, "ingredients", text) if ev else ("unknown", "label", STATUS_COLUMNS[rule])


@pytest.mark.parametrize("text", SQL_TEXTS, ids=_id)
def test_sql_derived_statuses_equal_the_shared_cases(db412, text):
    """Tests 1, 4, 5, 6, 8 [safety]: the macro `dietary_derived` (catalog `int_dietary_derived` and the draft model):
    each case's statuses, with every rule labelled `unknown`, are `not_compatible` from `ingredients` with the item in
    `derived_from` exactly where the shared fixture list has evidence (gluten: AC-11-80, AC-11-85; peanut, tree nut,
    sesame: AC-11-91 free-from phrases within one list item; the nine others: a definite match)."""
    case = _sql_case(text)
    got = {r: db412["derived"][(text, r)] for r in STATUS_COLUMNS}
    want = {r: _want_status(case, r, text) for r in STATUS_COLUMNS}
    assert got == want


@pytest.mark.parametrize("text", sorted(MEASURED), ids=_id)
def test_sql_measured_text_is_not_compatible_for_its_rules(db412, text):
    """Tests 1 [safety]: each measured text, labelled `unknown`, becomes `not_compatible` from `ingredients` for its
    rules, the item in `derived_from`."""
    for rule in MEASURED_RULES[text]:
        assert db412["derived"][(text, rule)] == (NC, "ingredients", text), rule


def test_sql_gluten_and_free_from_cases(db412):
    """Tests 4, 5 and 8 [safety] on the SQL side, as listed."""
    d = db412["derived"]
    assert d[("rice, flour", "gluten_free")][0] == NC
    assert d[("soy, milk and honey glaze", "gluten_free")][0] == NC
    assert d[("rice flour", "gluten_free")][0] == "unknown"
    assert d[("soy milk", "gluten_free")][0] == "unknown"
    assert d[("pine nut, free-range egg", "tree_nut_free")][0] == NC
    assert d[("peanut-free sauce, crushed peanuts", "peanut_free")][0] == NC
    for t in ("nut-free pesto", "peanut-free satay sauce", "sesame-free hummus", "no peanuts"):
        assert {r: d[(t, r)][0] for r in NUT_SESAME_RULES} == dict.fromkeys(NUT_SESAME_RULES, "unknown"), t
    assert {r for r in NUT_SESAME_RULES if d[("peanut-free sauce with cashews", r)][0] == NC} == {"tree_nut_free"}
    assert d[(FAIL_CLOSED_NUT, "tree_nut_free")][0] == NC
    assert d[(PLAIN_NUT, "tree_nut_free")][0] == "unknown"
    assert d[(FAIL_CLOSED_BACON, "pork_free")][0] == NC and d[(FAIL_CLOSED_BACON, "halal")][0] == NC
    assert d[(PLAIN_BACON, "pork_free")][0] == "unknown"


def test_sql_hidden_forms_in_names_step_reads_list_items(db412):
    """Where it applies 2 (`draft_expand` step 3, AC-11-55) [safety]: a canonical name naming `oyster sauce` (a
    shellfish hidden form) whose exception `vegetarian oyster sauce` spans a separator appends `shellfish`; the
    one-item name does not; a name with a `norm_gap` character (U+0303) fails closed and appends it."""
    assert db412["names"]["T-412-N1/ref"] == ["shellfish"]
    assert db412["names"]["T-412-N2/ref"] == []
    assert db412["names"]["T-412-N3/ref"] == ["shellfish"]


# ------------------------------------------------------------------------------- TypeScript table (Tests 9)


SURROGATE_BLOCK = range(0xD800, 0xE000)


def _expected_bits() -> tuple[str, str, list[int]]:
    """Per code point 0..U+10FFFF, the surrogates U+D800..U+DFFF included (a lone surrogate can occur in a JavaScript
    string and in a Python str; safety review round 1, #412): class letter s / j / w and norm_gap 1 / 0, from
    unicode_classes (`ranges` skips the surrogates, so they are classified one by one)."""
    cps = list(range(uc.MAX_CP + 1))
    sep = {g for a, b in uc.ranges(uc.is_separator) for g in range(a, b + 1)}
    gap = {g for a, b in uc.ranges(uc.norm_gap) for g in range(a, b + 1)}
    sep |= {g for g in SURROGATE_BLOCK if uc.is_separator(chr(g))}
    gap |= {g for g in SURROGATE_BLOCK if uc.norm_gap(chr(g))}
    joiners = {ord(c) for c in uc.JOINERS}
    cls = "".join("s" if g in sep else "j" if g in joiners else "w" for g in cps)
    return cls, "".join("1" if g in gap else "0" for g in cps), cps


@pytest.fixture(scope="module")
def expected_bits():
    return _expected_bits()


def _node() -> str:
    exe = shutil.which("node")
    if exe is None:
        if os.environ.get("CI"):
            pytest.fail("node is needed to read the generated TypeScript table (AC-11-105 Tests 9)")
        pytest.skip("node not installed")
    return exe


NODE_DUMP = """
import { pathToFileURL } from "node:url";
const m = await import(pathToFileURL(process.argv[1]).href);
const letter = { separator: "s", joiner: "j", word: "w" };
const first = Number(process.argv[2] ?? 0), last = Number(process.argv[3] ?? 0x10ffff);
let cls = "", gap = "";
for (let g = first; g <= last; g++) {
  cls += letter[m.charClass(g)] ?? "?";
  gap += m.isNormGap(g) ? "1" : "0";
}
process.stdout.write(cls + "\\n" + gap + "\\n");
"""


def _ts_bits(path: Path, first: int = 0, last: int = uc.MAX_CP) -> tuple[str, str]:
    r = subprocess.run([_node(), "--input-type=module", "-e", NODE_DUMP, str(path), str(first), str(last)],
                       capture_output=True, text=True, check=False, timeout=300)
    assert r.returncode == 0, r.stderr[-2000:]
    cls, gap = r.stdout.split("\n")[:2]
    return cls, gap


def _mismatches(have: str, want: str, cps: list[int]) -> list[str]:
    return [f"U+{cps[i]:04X}" for i in range(len(want)) if i >= len(have) or have[i] != want[i]][:20]


def test_ts_table_file_exists():
    """AC-11-105 Where it applies 3: the generated table lives next to lexicon.ts."""
    assert TS_TABLE.is_file(), f"{TS_TABLE.relative_to(REPO)} is missing (generate it from unicode_classes)"


def test_ts_table_classifies_every_code_point_as_python(expected_bits):
    """Tests 9 [safety]: every code point 0..U+10FFFF (the surrogates U+D800..U+DFFF included since safety review round
    1) has the same separator / joiner / word class and the same `norm_gap` answer in the generated TypeScript table
    as in `flavor_pipeline.unicode_classes`."""
    assert TS_TABLE.is_file(), "the generated TypeScript table is missing"
    want_cls, want_gap, cps = expected_bits
    cls, gap = _ts_bits(TS_TABLE)
    assert len(cls) == len(want_cls) and len(gap) == len(want_gap)
    assert _mismatches(cls, want_cls, cps) == []
    assert _mismatches(gap, want_gap, cps) == []


def test_ts_table_check_fails_on_a_table_keeping_nbsp_or_u20f1_as_joiner(expected_bits):
    """Tests 9: the per-code-point comparison catches a copy that keeps U+00A0 or U+20F1 as a joiner (the classes
    before #418), so it is a real check."""
    want_cls, _, cps = expected_bits
    index = {g: i for i, g in enumerate(cps) if g in (0x00A0, 0x20F1)}
    assert want_cls[index[0x00A0]] == "s" and want_cls[index[0x20F1]] == "s"
    for g in (0x00A0, 0x20F1):
        i = index[g]
        mutant = want_cls[:i] + "j" + want_cls[i + 1:]
        assert _mismatches(mutant, want_cls, cps) == [f"U+{g:04X}"]


def test_python_classes_every_surrogate_as_separator_and_norm_gap():
    """Safety review round 1 (#412): Python's split, which the TypeScript table must equal, reads every lone surrogate
    (category Cs) as a separator and a norm_gap character."""
    for g in SURROGATE_BLOCK:
        assert uc.is_separator(chr(g)) and uc.norm_gap(chr(g)), f"U+{g:04X}"


def test_render_ts_classes_the_surrogates_as_separator_and_norm_gap(tmp_path):
    """Safety review round 1 (#412) [safety]: the output of `unicode_classes.render_ts()` (not only the committed file)
    classes every code point of U+D800..U+DFFF as a separator and as norm_gap, as Python does, so a lone surrogate in
    a JavaScript string never joins two words into one list item (a looser shield than Python's)."""
    rendered = tmp_path / "unicode-classes.generated.ts"
    rendered.write_text(uc.render_ts(), encoding="utf-8")
    cls, gap = _ts_bits(rendered, SURROGATE_BLOCK.start, SURROGATE_BLOCK.stop - 1)
    assert len(cls) == len(gap) == len(SURROGATE_BLOCK)
    bad_cls = [f"U+{g:04X}" for g, c in zip(SURROGATE_BLOCK, cls, strict=True) if c != "s"][:10]
    bad_gap = [f"U+{g:04X}" for g, c in zip(SURROGATE_BLOCK, gap, strict=True) if c != "1"][:10]
    assert bad_cls == [], f"surrogates not classed as separator by render_ts(): {bad_cls}"
    assert bad_gap == [], f"surrogates not classed as norm_gap by render_ts(): {bad_gap}"


def test_ts_table_is_not_stale():
    """Tests 9: the generated file equals the generator's output (`unicode_classes.render_ts()`), and
    `python -m flavor_pipeline.unicode_classes check` fails on a stale copy and passes on the real file."""
    assert hasattr(uc, "render_ts") and hasattr(uc, "TS_FILE"), "unicode_classes has no TypeScript generator yet"
    assert Path(uc.TS_FILE).resolve() == TS_TABLE.resolve()
    assert TS_TABLE.read_text(encoding="utf-8") == uc.render_ts()
    assert uc.main(["check"]) == 0


def test_ts_table_check_fails_on_a_stale_copy(tmp_path, monkeypatch):
    assert hasattr(uc, "TS_FILE"), "unicode_classes has no TypeScript generator yet"
    stale = tmp_path / "unicode-classes.generated.ts"
    stale.write_text(uc.render_ts() + "// edited by hand\n", encoding="utf-8")
    monkeypatch.setattr(uc, "TS_FILE", stale)
    assert uc.main(["check"]) == 1


def test_python_and_spec_agree_on_the_drift_code_points():
    """AC-11-105 Where it applies 3: U+0378 and U+20F1 are unassigned in Unicode 15.0 (separators), and U+1C89 is
    unassigned there too (Python 3.12), whatever the Node runtime says."""
    assert unicodedata.unidata_version == "15.0.0"
    for c in ("\u0378", "\u20f1", "\u1c89"):
        assert unicodedata.category(c) == "Cn"
        assert uc.is_separator(c) and uc.norm_gap(c)
