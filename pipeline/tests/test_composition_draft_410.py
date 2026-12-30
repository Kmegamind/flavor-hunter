"""#410: an exception of a draft expansion rule applies only within one list item (docs/features/11-data-model.md
AC-11-103 [safety]; AC-11-55 Expansion rules, AC-11-56 label-composition check, AC-11-76 `removed_by_rule`).

Matching runs on `lexicon_norm` text, which drops punctuation, so before #410 an exception could match across a list
separator: "tofu, kelp, noodles, blood cake" matched the `noodle` exception `kelp noodle`, and the rule's `wheat` was
kept out. Every case below runs through every path where an exception of an expansion rule is matched, and the paths
must agree per case:

- SQL: the dbt macro `draft_expand` (the drafts of AC-11-55 and their switch), rendered once with
  `dbt compile --inline` and run on a throwaway `fh_test_*` database (migrated, the seed rules loaded by the real
  `load`), over a table of fixture items: one dbt call and one connection for every case, so the file stays fast.
- Python: `expand_texts` (the `item`-rule expansion of the label-composition check, AC-11-56) and `removed_by_rule`
  (AC-11-76; it is given the draft WITHOUT the rule's add, so it shows an entry exactly when the exception shields
  the trigger, and none when the rule fires).

Cases (AC-11-103 Fires, Still shielded, Trigger; AC-11-96 and AC-11-97 cases keep their result):
- FIRES: lu wei (named after EA-CN-N007/ref) gets `wheat`; one case per separator character; `batter` with
  "potato starch, batter" and "potato starch / batter" gets `wheat flour`.
- SEPARATOR_WORDS: on a fixture rules file whose `noodle` rule has the extra exceptions `kelp and noodle`,
  `kelp or noodle`, `kelp with noodle` and `kelp plus noodle`, the texts "kelp and / or / with / plus / & noodles"
  each get `wheat`.
- DESCRIPTION: a fixture `description` rule (`noodle`, adds `wheat` to `body`, exception `kelp noodle`): a
  description text "kelp, noodles" fires it; "kelp noodles" stays shielded.
- STILL_SHIELDED: one list item each; nothing appended; `removed_by_rule` shows the exception.
- TRIGGER_SPANS: a trigger that spans a separator still fires (unchanged trigger matching).
- The AC-11-96 / AC-11-97 cases of test_composition_draft_373.py, through the SQL macro, agreeing with Python.
- Rules file: no exception of data/seed/draft_expansion_rules.json contains a separator character or word; the check
  fails on a fixture copy with the exception `kelp, noodle`.

Synthetic fixture data only: the item phrases are the ones the spec quotes, under synthetic ids `T-410-*` (no relabel
row is copied into git, AC-11-51). Non-ASCII separators are written as Unicode escapes.
"""

from __future__ import annotations

import dataclasses
import json
import os
import subprocess
import tempfile
import unicodedata
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import STAGING_FIXTURES, _admin_url
from psycopg import sql
from psycopg.types.json import Jsonb
from test_composition_draft_373 import MIXED, NOT_FIRED, ROUX_FIRED, ROUX_NOT_FIRED, STILL_FIRED

from flavor_pipeline import composition_draft as cd
from flavor_pipeline.database import dbt_env, with_dbname
from flavor_pipeline.dbt import dbt_command
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate
from flavor_pipeline.normalize import norm

REPO = Path(__file__).resolve().parents[2]
RULES_FILE = REPO / "data/seed/draft_expansion_rules.json"
CASES_TABLE = "fh410_cases"

# ------------------------------------------------------------------------------- the cases (AC-11-103)

LU_WEI = "tofu, kelp, noodles, blood cake"  # named after EA-CN-N007/ref (Taiwanese hot lu wei)

# Fires: item text -> the ingredient the rule must add (and `removed_by_rule` must show no exception entry for it)
FIRES: dict[str, str] = {
    LU_WEI: "wheat",
    "kelp; noodles": "wheat",
    "kelp / noodles": "wheat",
    "kelp/noodles": "wheat",
    "kelp: noodles": "wheat",
    "kelp. noodles": "wheat",
    "kelp (noodles)": "wheat",
    "kelp | noodles": "wheat",
    "kelp + noodles": "wheat",
    "kelp\nnoodles": "wheat",  # two lines
    "kelp\u2013noodles": "wheat",  # en dash
    "kelp\u3001noodles": "wheat",  # CJK enumeration comma
    "kelp\uff0cnoodles": "wheat",  # full-width comma
    "potato starch, batter": "wheat flour",
    "potato starch / batter": "wheat flour",
}

# Separator words, on the fixture rules (FIXTURE_NOODLE_EXC added to the `noodle` item rule)
FIXTURE_NOODLE_EXC = ("kelp and noodle", "kelp or noodle", "kelp with noodle", "kelp plus noodle")
SEPARATOR_WORDS: dict[str, str] = {t: "wheat" for t in (
    "kelp and noodles", "kelp or noodles", "kelp with noodles", "kelp plus noodles", "kelp & noodles")}

# Still shielded: item text -> the exact `removed_by_rule` text when the draft lacks the add (AC-11-76)
STILL_SHIELDED: dict[str, str] = {
    "potato starch batter": 'wheat flour (exception "potato starch batter" of item rule "batter")',
    "kelp noodles": 'wheat (exception "kelp noodle" of item rule "noodle")',
    "mung-bean sheet noodles": 'wheat (exception "mung bean sheet noodle" of item rule "noodle")',
    "glass noodles, pork, scallion": 'wheat (exception "glass noodle" of item rule "noodle")',
    "pork slices in potato-starch batter, double-fried":
        'wheat flour (exception "potato starch batter" of item rule "batter")',
    "flour and potato starch batter": 'wheat flour (exception "potato starch batter" of item rule "batter")',
}

# Trigger: unchanged; a trigger occurrence spanning a separator still fires
TRIGGER_SPANS: dict[str, str] = {"crispy, onions": "wheat flour", "crispy / onion": "wheat flour"}

# Description texts on the fixture `description` rule: note -> the ingredient appended to `body` (None: nothing)
FIXTURE_DESC_RULE = cd.Rule("noodle", ("wheat",), cd.SCOPE_DESCRIPTION, ("kelp noodle",), "body")
DESC_ITEM = "tofu"
DESCRIPTION: dict[str, str | None] = {"kelp, noodles": "wheat", "kelp noodles": None}

# AC-11-96 / AC-11-97 (#373): the cases keep their result (test_composition_draft_373.py, Python side)
UNCHANGED: dict[str, str | None] = {
    **{t: None for t, _, _ in NOT_FIRED},
    MIXED: None,
    **{t: "wheat flour" for t in STILL_FIRED},
    **{t: "wheat flour" for t in ROUX_FIRED},
    **{t: None for t in ROUX_NOT_FIRED},
}

SEPARATOR_WORD_SET = ("and", "or", "with", "plus")
JOINERS = {" ", "\t", "-", "\u2010", "\u2011", "'", "\u2018", "\u2019"}


def _seed_rules() -> cd.ExpansionRules:
    return cd.load_expansion_rules(RULES_FILE)


def _fixture_rules() -> cd.ExpansionRules:
    """The seed rules with FIXTURE_NOODLE_EXC added to the `noodle` item rule, plus FIXTURE_DESC_RULE."""
    out = []
    for r in _seed_rules():
        if r.trigger == "noodle" and r.scope == cd.SCOPE_ITEM:
            r = dataclasses.replace(r, exceptions=(*r.exceptions, *FIXTURE_NOODLE_EXC))
        out.append(r)
    return (*out, FIXTURE_DESC_RULE)


def _adds(text: str, rules: cd.ExpansionRules) -> set[str]:
    """What the `item` rules add for one text in the label-composition check (AC-11-56)."""
    return set(cd.expand_texts([text], rules)[1:])


def _removed(text: str, rules: cd.ExpansionRules) -> str:
    """`removed_by_rule` of a dish whose only grammar item is `text` and whose draft lacks every add."""
    return cd.removed_by_rule([text], [], [text], rules, rules)


def _id(text: str) -> str:
    return text.encode("unicode_escape").decode("ascii")


# ------------------------------------------------------------------------------- Python: expand_texts


@pytest.mark.parametrize("text", sorted(FIRES), ids=_id)
def test_410_spanning_exception_does_not_apply_label_check(text):
    """AC-11-103 Fires, Every path (label-composition expansion, AC-11-56) [safety]: an exception occurrence that
    spans a separator does not apply, so the rule fires and adds its ingredient."""
    assert FIRES[text] in _adds(text, _seed_rules()), _adds(text, _seed_rules())


@pytest.mark.parametrize("text", sorted(SEPARATOR_WORDS), ids=_id)
def test_410_separator_words_split_items_label_check(text):
    """AC-11-103 List items 2 [safety]: `and`, `or`, `with`, `plus` (and `&`, which becomes `and`) separate list
    items, so the fixture exception `kelp and noodle` (and so on) does not apply and the `noodle` rule adds `wheat`."""
    assert SEPARATOR_WORDS[text] in _adds(text, _fixture_rules()), _adds(text, _fixture_rules())


@pytest.mark.parametrize("text", sorted(STILL_SHIELDED), ids=_id)
def test_410_exception_within_one_item_still_shields_label_check(text):
    """AC-11-103 Still shielded: an exception within one list item (a hyphen joins; the exception after an `and`)
    still stops its rule: no `wheat` and no `wheat flour` is added."""
    assert not _adds(text, _seed_rules()) & {"wheat", "wheat flour"}, _adds(text, _seed_rules())


@pytest.mark.parametrize("text", sorted(TRIGGER_SPANS), ids=_id)
def test_410_trigger_spanning_a_separator_still_fires_label_check(text):
    """AC-11-103 Trigger: the trigger keeps its matching; an occurrence spanning a separator still fires."""
    assert TRIGGER_SPANS[text] in _adds(text, _seed_rules())


def test_410_description_text_with_a_spanning_exception_is_expanded_in_the_label_check():
    """AC-11-103 Every path, AC-11-56: the item rules also expand the description texts; a version note
    "kelp, noodles" gets `wheat` there, so the label-composition check reads it."""
    assert "wheat" in cd.expand_texts(["Fixture lu wei", None, "ref", "kelp, noodles"], _seed_rules())


# ------------------------------------------------------------------------------- Python: removed_by_rule


@pytest.mark.parametrize("text", sorted(FIRES), ids=_id)
def test_410_spanning_exception_shows_no_removal(text):
    """AC-11-103 Fires, AC-11-76 [safety]: where the exception spans a separator the rule fires, so a draft that
    lacks the add is not explained by the exception: `removed_by_rule` has no entry for that rule."""
    got = _removed(text, _seed_rules())
    assert "exception" not in got, got


@pytest.mark.parametrize("text", sorted(SEPARATOR_WORDS), ids=_id)
def test_410_separator_word_exception_shows_no_removal(text):
    """AC-11-103 List items 2, AC-11-76: no removal entry for the fixture separator-word exceptions."""
    got = _removed(text, _fixture_rules())
    assert "exception" not in got, got


@pytest.mark.parametrize("text", sorted(STILL_SHIELDED), ids=_id)
def test_410_exception_within_one_item_shows_its_removal(text):
    """AC-11-103 Still shielded, AC-11-76: a draft lacking the add shows the exception in `removed_by_rule`. (Passes
    before #410 too: it guards the fix from reaching too far.)"""
    assert _removed(text, _seed_rules()) == STILL_SHIELDED[text]


def test_410_description_rule_spanning_exception_shows_no_removal():
    """AC-11-103 Every path, AC-11-76 [safety]: a `description` rule whose exception spans a separator in a
    description text fires; no removal entry."""
    got = cd.removed_by_rule([DESC_ITEM], ["kelp, noodles"], [DESC_ITEM], _fixture_rules(), _fixture_rules())
    assert got == "", got


def test_410_description_rule_exception_within_one_item_shows_its_removal():
    """AC-11-103 Still shielded (description texts), AC-11-76: "kelp noodles" in a description keeps the fixture
    description rule's exception."""
    got = cd.removed_by_rule([DESC_ITEM], ["kelp noodles"], [DESC_ITEM], _fixture_rules(), _fixture_rules())
    assert got == 'wheat (exception "kelp noodle" of description rule "noodle")', got


def test_410_retired_name_of_a_rule_firing_across_a_separator_shows():
    """AC-11-103 Every path, AC-11-76: a rule "fires on the dish (its trigger occurs outside its exceptions,
    AC-11-103)", so a spanning exception does not stop its `retired_adds` entry from showing."""
    rule = next(r for r in _seed_rules() if r.trigger == "noodle" and r.scope == cd.SCOPE_ITEM)
    retiring = dataclasses.replace(rule, retired_adds=("egg",))
    got = cd.removed_by_rule([LU_WEI], [], [LU_WEI, "wheat"], (rule,), (retiring,))
    assert got == 'egg (retired from item rule "noodle")', got


# ------------------------------------------------------------------------------- the rules file


def _separators_in(phrase: str) -> list[str]:
    """The separators of AC-11-103 List items in one phrase: every character that is not a letter, digit, combining
    mark, space, tab, hyphen (-, U+2010, U+2011) or apostrophe (', U+2018, U+2019); and the whole words `and`, `or`,
    `with`, `plus` after `lexicon_norm` (`&` becomes `and`)."""
    chars = [c for c in phrase if c not in JOINERS and unicodedata.category(c)[0] not in ("L", "N", "M")]
    words = [w for w in norm(phrase).split() if w in SEPARATOR_WORD_SET]
    return chars + words


def _exceptions_with_separators(path: Path) -> list[tuple[str, str, str]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    return [(e["trigger"], e.get("scope", "item"), x) for e in data["rules"] for x in e.get("exceptions", [])
            if _separators_in(x)]


def test_410_no_exception_of_the_rules_file_contains_a_separator():
    """AC-11-103 Rules file: no exception in data/seed/draft_expansion_rules.json contains a separator character or
    word (it could never apply); the file stays at version 1.3.0."""
    assert _exceptions_with_separators(RULES_FILE) == []
    assert json.loads(RULES_FILE.read_text(encoding="utf-8"))["version"] == "1.3.0"


@pytest.mark.parametrize("bad", ["kelp, noodle", "kelp and noodle", "kelp & noodle", "kelp\u3001noodle"], ids=_id)
def test_410_rules_file_check_fails_on_a_copy_with_a_separator(tmp_path, bad):
    """AC-11-103 Rules file: the check fails on a fixture copy whose `noodle` exceptions include `kelp, noodle` (and
    the separator-word and CJK forms), while hyphens and apostrophes pass."""
    data = json.loads(RULES_FILE.read_text(encoding="utf-8"))
    for e in data["rules"]:
        if e["trigger"] == "noodle" and e.get("scope", "item") == "item":
            e["exceptions"] = [*e["exceptions"], bad, "mung-bean noodle", "chef's noodle"]
    copy = tmp_path / "draft_expansion_rules.json"
    copy.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    assert _exceptions_with_separators(copy) == [("noodle", "item", bad)]


# ------------------------------------------------------------------------------- SQL: the dbt macro draft_expand


def _dbt_compiled(url: str, inline: str, target: Path) -> str:
    env = {**os.environ, **dbt_env(url), "DBT_SEND_ANONYMOUS_USAGE_STATS": "false",
           "DBT_TARGET_PATH": str(target / "target"), "DBT_LOG_PATH": str(target / "logs")}
    r = subprocess.run([*dbt_command(["compile", "--inline", inline, "--quiet", "--output", "json"])],
                       env=env, capture_output=True, text=True, check=False)
    assert r.returncode == 0, r.stdout + r.stderr
    return json.loads(r.stdout)["compiled"]


# (case id, grammar, version_note): every case's text is the only `body` item, except the description cases
def _case_rows(texts: list[str], notes: dict[str, str] | None = None) -> list[tuple[str, dict, str | None]]:
    rows = [(f"T-410-{i:03d}/ref", {"body": [{"ingredient": t, "prominence": 0.6, "drives": ["umami"]}]}, None)
            for i, t in enumerate(texts)]
    for j, note in enumerate(notes or {}):
        rows.append((f"T-410-D{j:02d}/ref", {"body": [{"ingredient": DESC_ITEM, "prominence": 0.6,
                                                        "drives": ["umami"]}]}, note))
    return rows


def _appended(original: dict, draft: dict) -> list[str]:
    out = []
    for tier, items in draft.items():
        out += [i["ingredient"] for i in items[len(original.get(tier, [])):]]
    return out


@pytest.fixture(scope="module")
def sql_drafts(tmp_path_factory):
    """{"seed": {text: appended ingredients}, "fixture": {...}, "desc": {note: appended}} from the dbt macro
    draft_expand on one throwaway database: seed rules loaded by `load`; then the fixture rules written into
    raw.draft_expansion_rules and the same compiled query run again."""
    admin = _admin_url()
    if not admin:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_d410"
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
        load(url, STAGING_FIXTURES)  # the real load: seed rules and lexicon into raw
        compiled = _dbt_compiled(url, (
            "select c.dish_id, c.grammar, {{ draft_expand('c.grammar', 'c.canonical_name', 'c.variant_label', "
            "'c.dish_id', 'c.version_note') }} as draft from public." + CASES_TABLE + " as c"),
            Path(tempfile.mkdtemp(dir=tmp_path_factory.getbasetemp())))
        seed_texts = sorted({*FIRES, *STILL_SHIELDED, *TRIGGER_SPANS, *UNCHANGED})
        fixture_texts = sorted(SEPARATOR_WORDS)
        out: dict[str, dict[str, list[str]]] = {}
        with psycopg.connect(url, autocommit=True) as c:
            c.execute("set jit = off")
            c.execute(sql.SQL("create table public.{} (dish_id text primary key, canonical_name text, "
                              "variant_label text, version_note text, grammar jsonb)").format(
                sql.Identifier(CASES_TABLE)))

            def run(texts: list[str], notes: dict[str, str] | None = None) -> tuple[dict, dict]:
                rows = _case_rows(texts, notes)
                c.execute(sql.SQL("truncate public.{}").format(sql.Identifier(CASES_TABLE)))
                with c.cursor() as cur:
                    cur.executemany(sql.SQL("insert into public.{} values (%s, %s, null, %s, %s)").format(
                        sql.Identifier(CASES_TABLE)),
                        [(d, f"Fixture {d}", note, Jsonb(g)) for d, g, note in rows])
                got = {d: _appended(g, draft) for d, g, draft in c.execute(compiled).fetchall()}
                by_text = {t: got[d] for t, (d, _, _) in zip(texts, rows, strict=False)}
                by_note = {n: got[d] for n, (d, _, _) in zip(notes or {}, rows[len(texts):], strict=True)}
                return by_text, by_note

            out["seed"], _ = run(seed_texts)
            c.execute("update raw.draft_expansion_rules set exceptions = exceptions || %s::text[] "
                      "where trigger = 'noodle' and scope = 'item'", (list(FIXTURE_NOODLE_EXC),))
            r = FIXTURE_DESC_RULE
            c.execute("insert into raw.draft_expansion_rules (trigger, scope, adds, exceptions, tier) "
                      "values (%s, %s, %s, %s, %s)", (r.trigger, r.scope, list(r.adds), list(r.exceptions), r.tier))
            out["fixture"], out["desc"] = run(fixture_texts, DESCRIPTION)
        yield out
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


@pytest.mark.parametrize("text", sorted(FIRES), ids=_id)
def test_410_draft_expand_spanning_exception_does_not_apply(sql_drafts, text):
    """AC-11-103 Fires, Every path (dbt `draft_expand`) [safety]: the draft of a pending dish whose item is the text
    gets the rule's ingredient appended, and the SQL and Python paths agree on the case."""
    got = sql_drafts["seed"][text]
    assert got == [FIRES[text]], got
    assert set(got) == _adds(text, _seed_rules()) & {"wheat", "wheat flour"}


@pytest.mark.parametrize("text", sorted(SEPARATOR_WORDS), ids=_id)
def test_410_draft_expand_separator_words_split_items(sql_drafts, text):
    """AC-11-103 List items 2 (dbt `draft_expand`) [safety]: with the fixture exceptions `kelp and noodle` (and so
    on) loaded, "kelp and / or / with / plus / & noodles" each get `wheat`, as in Python."""
    got = sql_drafts["fixture"][text]
    assert got == [SEPARATOR_WORDS[text]], got
    assert set(got) == _adds(text, _fixture_rules())


@pytest.mark.parametrize("text", sorted(STILL_SHIELDED), ids=_id)
def test_410_draft_expand_exception_within_one_item_still_shields(sql_drafts, text):
    """AC-11-103 Still shielded (dbt `draft_expand`): nothing is appended, as in Python."""
    assert sql_drafts["seed"][text] == [], sql_drafts["seed"][text]
    assert not _adds(text, _seed_rules()) & {"wheat", "wheat flour"}


@pytest.mark.parametrize("text", sorted(TRIGGER_SPANS), ids=_id)
def test_410_draft_expand_trigger_spanning_a_separator_still_fires(sql_drafts, text):
    """AC-11-103 Trigger (dbt `draft_expand`): unchanged; the trigger spanning a separator still fires."""
    assert sql_drafts["seed"][text] == [TRIGGER_SPANS[text]], sql_drafts["seed"][text]


@pytest.mark.parametrize("note", sorted(DESCRIPTION), ids=_id)
def test_410_draft_expand_description_rule_and_list_items(sql_drafts, note):
    """AC-11-103 Every path (dbt `draft_expand`, `description` rules) [safety]: a description text "kelp, noodles"
    fires the fixture description rule (exception `kelp noodle` spans the comma), so `wheat` is appended to `body`;
    "kelp noodles" stays shielded. Agrees with the Python `removed_by_rule` cases above."""
    want = DESCRIPTION[note]
    assert sql_drafts["desc"][note] == ([want] if want else []), sql_drafts["desc"][note]
    removed = cd.removed_by_rule([DESC_ITEM], [note], [DESC_ITEM], _fixture_rules(), _fixture_rules())
    assert (removed == "") == (want is not None), removed


@pytest.mark.parametrize("text", sorted(UNCHANGED), ids=_id)
def test_410_draft_expand_keeps_the_ac_11_96_and_97_results(sql_drafts, text):
    """AC-11-103: every Fired, Not fired and Still fired case of AC-11-96 and AC-11-97 keeps its result in the dbt
    macro, and SQL and Python agree. (Passes before #410: it guards the fix.)"""
    want = UNCHANGED[text]
    got = sql_drafts["seed"][text]
    if want is None:
        assert "wheat flour" not in got, got
    else:
        assert got == [want], got
    assert ("wheat flour" in got) == ("wheat flour" in _adds(text, _seed_rules()))
