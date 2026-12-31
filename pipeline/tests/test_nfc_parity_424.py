"""#424: AC-11-113 [safety]: a text and its canonically equivalent spellings (Unicode NFC and NFD) give the same
lexicon words in SQL, Python and TypeScript (docs/features/11-data-model.md AC-11-113 Tests 1 to 6; the TypeScript
side is apps/web/src/engine/lexicon/nfc-parity.test.ts).

- Tests 1 (words): each NFC / NFD pair gives the listed words in SQL `lexicon_norm` (the real macro on a throwaway
  database), Python `norm` and the Python model of the SQL macro (`unicode_classes.sql_norm_model`); SQL
  `lexicon_fold` and Python `fold` give one output for both spellings.
- Rule on every code point (Python): `norm(NFD(c)) = norm(c)`. It fails before #424 on six letters (U+01E2, U+01E3,
  U+01FC to U+01FF) because `fold` maps the special letters before NFKD; since spec 1f39d26 the map runs after NFKD
  (Where). Tests 1 (six letters): `ae` / `o` in Python for both spellings, the letter itself in SQL for both; the
  five compatibility forms of Where fold to `ae`, `ae`, `oe`, `o`, `i`; `fold` changes on exactly these eleven code
  points; Tests 6: all eleven stay `norm_gap` and in NORM_GUARD.
- Tests 2 (SQL paths): the hidden-forms-in-names step of `draft_expand` (AC-11-55) on an NFD canonical name "Bun mam
  tom" and its NFC twin (`shellfish` appended through the hidden form `mam tom`, shellfish `not_compatible` through
  `dietary_derived`); a fixture `description` rule triggered by `creme fraiche` in an NFD `version_note`; the warn
  test `assert_relabel_label_names_absent_term` (AC-11-51) on an NFD label naming `mam tom`; `dish_aliases.alias_norm`
  of an NFD alias. The two models run compiled by dbt on minimal stand-in tables of their refs.
- Tests 4 (property): PROPERTY_N >= 20,000 seeded strings: SQL `lexicon_norm(NFD(s)) = lexicon_norm(NFC(s))`, Python
  `norm(NFD(s)) = norm(NFC(s))` (and `fold`, and the SQL model), and SQL `lexicon_norm(NFD(s))` = Python `norm(s)` for
  every s whose NFC form holds only printable ASCII and GUARD_ALLOWED_LATIN letters. The seed is printed.
- Tests 5 (fail closed): "turkey bacon, jalapen" U+0303 "o" gives `bacon` for `pork` and `halal` in Python and SQL
  (list items stay read on the original text); its NFC twin gives none.
- Tests 6 (unchanged): the generated class files are what the generator renders (`unicode_classes check`),
  GUARD_ALLOWED_LATIN still holds 488 letters, `sql_norm_model` of NFD "jalapeno" is `jalapeno`, the lexicon version
  is 1.3.0, and every text of the seed files and the pipeline staging fixtures is already NFC (so the NFC step cannot
  change a hit, status, draft or hash built from them). `norm_guard_free` failing on the NFD "jalapeno" is
  test_norm_guard_418.py::test_418_guard_fails_on_a_combining_mark_or_a_non_nfc_text (unchanged).

Database work: one throwaway `fh_test_*` database (migrated, staging fixtures loaded by the real `load`, the two
evidence seeds built), one `dbt compile --inline` for the macro queries and one `dbt compile --select` for the two
models. Synthetic fixture text only; non-ASCII characters are written as Unicode escapes.
"""

from __future__ import annotations

import csv
import json
import os
import random
import re
import string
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
from test_composition_draft_410 import _appended, _dbt_compiled, _id
from test_wheat_evidence import STATUS_COLUMNS

from flavor_pipeline import lexicon as lx
from flavor_pipeline import unicode_classes as uc
from flavor_pipeline.database import with_dbname
from flavor_pipeline.dbt import dbt_command, dbt_env, run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate
from flavor_pipeline.normalize import fold, norm

REPO = Path(__file__).resolve().parents[2]
SPLIT = "\n-- fh424 split --\n"
NC = "not_compatible"


def nfc(s: str) -> str:
    return unicodedata.normalize("NFC", s)


def nfd(s: str) -> str:
    return unicodedata.normalize("NFD", s)


# ------------------------------------------------------------------------------- Tests 1: the pairs

# (NFC spelling, NFD spelling) -> the words every side must give
PAIRS: dict[tuple[str, str], str] = {
    ("cr\u00e8me fra\u00eeche", "cre\u0300me frai\u0302che"): "creme fraiche",
    ("n\u01b0\u1edbc m\u1eafm", "nu\u031bo\u031b\u0301c ma\u0306\u0301m"): "nuoc mam",
    ("m\u1eafm t\u00f4m", "ma\u0306\u0301m to\u0302m"): "mam tom",
    ("jalape\u00f1o", "jalapen\u0303o"): "jalapeno",
}
PAIR_TEXTS = sorted({t for pair in PAIRS for t in pair})

# ------------------------------------------------------------------------------- Tests 2: SQL path fixtures

NAME_NFD = "Bu\u0301n ma\u0306\u0301m to\u0302m"
NAME_NFC = "B\u00fan m\u1eafm t\u00f4m"
NOTE_NFD = "with cre\u0300me frai\u0302che"
NOTE_NFC = "with cr\u00e8me fra\u00eeche"
LABEL_NFD = "ma\u0306\u0301m to\u0302m"
LABEL_NFC = "m\u1eafm t\u00f4m"
GRAMMAR = {"body": [{"ingredient": "bok choy", "prominence": 0.6, "drives": ["umami"]}]}
# a fixture `description` rule: `creme fraiche` named in a description text adds `butter` to body
DESC_TRIGGER, DESC_ADDS = "creme fraiche", "butter"
# dish id -> (canonical name, version note)
DRAFT_CASES: dict[str, tuple[str, str | None]] = {
    "T-424-N1/ref": (NAME_NFD, None),
    "T-424-N2/ref": (NAME_NFC, None),
    "T-424-D1/ref": ("Fixture dish", NOTE_NFD),
    "T-424-D2/ref": ("Fixture dish", NOTE_NFC),
}

# ------------------------------------------------------------------------------- Tests 5: fail closed

FAIL_CLOSED_NFD = "turkey bacon, jalapen\u0303o"
FAIL_CLOSED_NFC = "turkey bacon, jalape\u00f1o"
HIT_CASES = {"T-424-F1/ref": FAIL_CLOSED_NFD, "T-424-F2/ref": FAIL_CLOSED_NFC}

# ------------------------------------------------------------------------------- Tests 4: property strings

PROPERTY_SEED = 4242026
PROPERTY_N = 20_000
GUARDED_MIN = 5_000  # at least this many strings fall under the guard clause (printed)


def _property_strings(seed: int, n: int) -> list[str]:
    """n random strings of 1 to 8 tokens from the alphabet of AC-11-103 test 3 (Latin letters with and without
    accents, Vietnamese letters with two marks, combining marks, CJK, digits, ASCII punctuation, separators and
    joiners). Every other string uses only ASCII letters and digits, GUARD_ALLOWED_LATIN letters (Vietnamese ones
    among them), ASCII punctuation and spaces, so the guard clause of Tests 4 has enough cases."""
    rng = random.Random(seed)
    allowed = uc.guard_allowed_latin()
    vietnamese = [chr(c) for c in range(0x1EA0, 0x1EFA)]
    # every letter of the Latin ranges of AC-11-103 Guard (U+00C0-U+024F, U+1E00-U+1EFF), allowed or not
    latin = [chr(c) for a, b in uc.GUARD_LATIN_RANGES for c in range(a, b + 1)
             if unicodedata.category(chr(c)).startswith("L")]
    combining = [chr(c) for c in (*range(0x0300, 0x0370), *range(0x1AB0, 0x1ABF), *range(0x20D0, 0x20F1))]
    named = [" ", "\t", "-", "'", "\u2010", "\u2011", "\u2018", "\u2019", "\u2013", "\u00a0", "\u3000", "\u3001",
             "\uff0c", "\u00b7", "\n", "&"]
    punct = string.punctuation

    def latin_word(chars: str | list[str], marks: bool) -> str:
        w = "".join(rng.choice(chars) for _ in range(rng.randint(1, 6)))
        if marks and rng.random() < 0.4:
            i = rng.randint(0, len(w))
            w = w[:i] + "".join(rng.choice(combining) for _ in range(rng.randint(1, 2))) + w[i:]
        return w

    guarded_letters = list(string.ascii_letters) + list(allowed)
    full_makers = (
        lambda: latin_word(list(string.ascii_letters) + latin, True),
        lambda: latin_word(vietnamese, True),
        lambda: "".join(chr(rng.randint(0x4E00, 0x9FFF)) for _ in range(rng.randint(1, 3))),
        lambda: rng.choice(combining),
        lambda: str(rng.randint(0, 999)),
        lambda: rng.choice(punct),
        lambda: rng.choice(named),
    )
    guarded_makers = (
        lambda: latin_word(guarded_letters, False),
        lambda: latin_word(vietnamese, False),
        lambda: str(rng.randint(0, 999)),
        lambda: rng.choice(punct),
    )
    out = []
    for k in range(n):
        makers = guarded_makers if k % 2 else full_makers
        toks = [rng.choice(makers)() for _ in range(rng.randint(1, 8))]
        out.append("".join(t + rng.choice(("", " ", " ", "-", ", ")) for t in toks))
    return out


PROPERTY_TEXTS = _property_strings(PROPERTY_SEED, PROPERTY_N)


def _guarded(s: str) -> bool:
    """AC-11-113 Tests 4: the NFC form holds only printable ASCII and GUARD_ALLOWED_LATIN letters."""
    return all(uc.guard_passes(c) for c in nfc(s))


# ------------------------------------------------------------------------------- the database

# stand-in tables for the refs of the two compiled models (only the columns they read)
STANDIN_COLUMNS: dict[str, str] = {
    "int_dish_external_matches": "dish_id text, source text, external_id text, external_name text, tier text, "
                                 "is_counted boolean, is_best_for_dish boolean",
    "stg_wd__aliases": "qid text, alias text",
    "int_dish_native_name_candidates": "dish_id text, qid text, native_name text, lang text",
    "stg_wc__aliases": "row_idx integer, alias text, language text",
    "stg_catalog__dishes": "dish_id text, canonical_name text",
    "stg_relabel__dishes": "dish_id text, variant_label text",
    "dim_dish": "dish_id text, source text",
    "dish_ingredients": "dish_id text, ingredient text",
}
# dish_aliases: one best Wikidata match per dish whose label is the NFD or the NFC name
ALIAS_CASES = {"T-424-A1/ref": NAME_NFD, "T-424-A2/ref": NAME_NFC}
# assert_relabel_label_names_absent_term: a catalog dish whose delivered label names `mam tom`, composition rice
LABEL_CASES = {"T-424-L1/ref": LABEL_NFD, "T-424-L2/ref": LABEL_NFC}


def _compile_models(url: str, target: Path) -> dict[str, str]:
    env = {**os.environ, **dbt_env(url), "DBT_SEND_ANONYMOUS_USAGE_STATS": "false",
           "DBT_TARGET_PATH": str(target / "target"), "DBT_LOG_PATH": str(target / "logs")}
    r = subprocess.run(dbt_command(["compile", "--select", "dish_aliases", "assert_relabel_label_names_absent_term"]),
                       env=env, capture_output=True, text=True, check=False)
    assert r.returncode == 0, r.stdout + r.stderr
    out = {}
    for name in ("dish_aliases", "assert_relabel_label_names_absent_term"):
        files = list((target / "target" / "compiled").rglob(f"{name}.sql"))
        assert len(files) == 1, files
        out[name] = files[0].read_text(encoding="utf-8")
    return out


def _relations(compiled: str) -> set[tuple[str, str]]:
    """(schema, name) of every three-part relation the compiled SQL reads."""
    return {(s, n) for s, n in re.findall(r'"[^"]+"\."([^"]+)"\."([^"]+)"', compiled)}


def _create_standins(c: psycopg.Connection, compiled: dict[str, str]) -> None:
    for schema, name in sorted(set().union(*(_relations(q) for q in compiled.values()))):
        if name not in STANDIN_COLUMNS:
            continue  # raw tables written by `load`
        c.execute(sql.SQL("create schema if not exists {}").format(sql.Identifier(schema)))
        c.execute(sql.SQL("create table {}.{} (" + STANDIN_COLUMNS[name] + ")").format(
            sql.Identifier(schema), sql.Identifier(name)))
    created = {n for _, n in set().union(*(_relations(q) for q in compiled.values()))}
    assert set(STANDIN_COLUMNS) <= created, set(STANDIN_COLUMNS) - created

    def ins(name: str, rows: list[tuple]) -> None:
        schema = next(s for q in compiled.values() for s, n in _relations(q) if n == name)
        with c.cursor() as cur:
            cur.executemany(sql.SQL("insert into {}.{} values (" + ", ".join(["%s"] * len(rows[0])) + ")").format(
                sql.Identifier(schema), sql.Identifier(name)), rows)

    ins("int_dish_external_matches", [(d, "wikidata", f"Q424{i}", a, "exact", True, True)
                                      for i, (d, a) in enumerate(ALIAS_CASES.items())])
    ins("stg_catalog__dishes", [(d, "Fixture dish") for d in [*ALIAS_CASES, *LABEL_CASES]])
    ins("stg_relabel__dishes", list(LABEL_CASES.items()))
    ins("dim_dish", [(d, "catalog") for d in LABEL_CASES])
    ins("dish_ingredients", [(d, "rice") for d in LABEL_CASES])


@pytest.fixture(scope="module")
def db424(tmp_path_factory):
    """{"norm": {text: (lexicon_norm, lexicon_fold)}, "drafts": {dish_id: (grammar, draft)}, "hits": {dish_id:
    {rule_key: terms}}, "derived": {(dish_id, rule): status}, "aliases": {dish_id: [alias_norm]}, "labels":
    {dish_id: {matched_term}}} from one throwaway database."""
    admin = _admin_url()
    if not admin:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_n424"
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
        load(url, STAGING_FIXTURES)  # the real load: lexicon and seed expansion rules into raw
        assert run_dbt(["seed", "--select", "wheat_evidence", "nut_sesame_evidence"], url) == 0
        inline = SPLIT.join((
            "select t.id, {{ lexicon_norm('t.txt') }}, {{ lexicon_fold('t.txt') }} from public.fh424_texts as t",
            "select c.dish_id, c.grammar, {{ draft_expand('c.grammar', 'c.canonical_name', 'c.variant_label', "
            "'c.dish_id', 'c.version_note') }} as draft from public.fh424_names as c",
            "select h.dish_id, h.rule_key, h.matched_terms from ({{ dietary_ingredient_hits('public.fh424_dishes') }})"
            " as h",
            "select d.dish_id, d.rule, d.status::text from ({{ dietary_derived('public.fh424_labels', "
            "'public.fh424_dishes', 'public.fh424_hits', 'public.fh424_llm') }}) as d",
        ))
        tmp = Path(tempfile.mkdtemp(dir=tmp_path_factory.getbasetemp()))
        q_norm, q_drafts, q_hits, q_derived = _dbt_compiled(url, inline, tmp / "inline").split(SPLIT.strip())
        models = _compile_models(url, tmp / "models")
        texts = [*PAIR_TEXTS, *(f(s) for s in PROPERTY_TEXTS for f in (nfd, nfc)), FAIL_CLOSED_NFD, FAIL_CLOSED_NFC,
                 *(f(f"smo{x}rrebrod") for x in SPECIAL_COMPOSED for f in (nfd, nfc))]
        texts = list(dict.fromkeys(texts))
        out: dict = {}
        with psycopg.connect(url, autocommit=True) as c:
            c.execute("set jit = off")
            c.execute("create table public.fh424_texts (id integer primary key, txt text)")
            with c.cursor() as cur:
                cur.executemany("insert into public.fh424_texts values (%s, %s)", list(enumerate(texts)))
            got = dict((i, (n, f)) for i, n, f in c.execute(q_norm).fetchall())
            out["norm"] = {t: got[i] for i, t in enumerate(texts)}

            c.execute("insert into raw.draft_expansion_rules (trigger, scope, adds, exceptions, tier) "
                      "values (%s, 'description', %s, array[]::text[], 'body')", (DESC_TRIGGER, [DESC_ADDS]))
            c.execute("create table public.fh424_names (dish_id text primary key, canonical_name text, "
                      "variant_label text, version_note text, grammar jsonb)")
            with c.cursor() as cur:
                cur.executemany("insert into public.fh424_names values (%s, %s, null, %s, %s)",
                                [(d, n, note, Jsonb(GRAMMAR)) for d, (n, note) in DRAFT_CASES.items()])
            out["drafts"] = {d: (g, draft) for d, g, draft in c.execute(q_drafts).fetchall()}

            c.execute("create table public.fh424_dishes (dish_id text primary key, flavour_grammar jsonb, "
                      "hidden_ingredient_risks text); "
                      "create table public.fh424_labels (dish_id text, rule text, status public.dietary_status, "
                      "source_column text); "
                      "create table public.fh424_llm (dish_id text, rule text, status public.dietary_status, "
                      "label_version text)")
            dishes = {d: draft for d, (_, draft) in out["drafts"].items()}
            dishes |= {d: {"body": [{"ingredient": t, "prominence": 0.6, "drives": ["umami"]}]}
                       for d, t in HIT_CASES.items()}
            with c.cursor() as cur:
                cur.executemany("insert into public.fh424_dishes values (%s, %s, null)",
                                [(d, Jsonb(g)) for d, g in dishes.items()])
                cur.executemany("insert into public.fh424_labels values (%s, %s, 'unknown', %s)",
                                [(d, r, col) for d in dishes for r, col in STATUS_COLUMNS.items()])
            c.execute(sql.SQL("create table public.fh424_hits as ") + sql.SQL(
                q_hits.replace("select h.dish_id, h.rule_key, h.matched_terms from", "select h.* from", 1)))
            hits: dict[str, dict[str, set[str]]] = {}
            for d, key, terms in c.execute(q_hits).fetchall():
                hits.setdefault(d, {}).setdefault(key, set()).update(terms)
            out["hits"] = hits
            out["derived"] = {(d, r): s for d, r, s in c.execute(q_derived).fetchall()}

            _create_standins(c, models)
            aliases: dict[str, list[str]] = {}
            for row in c.execute(f"select dish_id, alias_norm from ({models['dish_aliases']}) as a").fetchall():
                aliases.setdefault(row[0], []).append(row[1])
            out["aliases"] = aliases
            labels: dict[str, set[str]] = {}
            q_labels = models["assert_relabel_label_names_absent_term"]
            for d, term in c.execute(f"select dish_id, matched_term from ({q_labels}) as x").fetchall():
                labels.setdefault(d, set()).add(term)
            out["labels"] = labels
        yield out
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


# ------------------------------------------------------------------------------- Tests 1: words


def test_424_pairs_are_nfc_and_nfd_spellings_of_each_other():
    """Premise: each pair is the NFC and the NFD spelling of one text, and the two differ."""
    for a, b in PAIRS:
        assert nfc(a) == a and nfd(a) == b and a != b, _id(a)


@pytest.mark.parametrize(("pair", "want"), list(PAIRS.items()), ids=[_id(a) for a, _ in PAIRS])
def test_424_python_norm_and_fold_read_both_spellings_alike(pair, want):
    """Tests 1, Rule [safety]: Python `norm` gives the listed words for the NFC and the NFD spelling, and `fold`
    gives one output for both."""
    a, b = pair
    assert (norm(a), norm(b)) == (want, want)
    assert fold(a) == fold(b)


@pytest.mark.parametrize(("pair", "want"), list(PAIRS.items()), ids=[_id(a) for a, _ in PAIRS])
def test_424_sql_norm_model_reads_both_spellings_alike(pair, want):
    """Where (`sql_norm_model` models the NFC step) [safety]: Python's model of SQL `lexicon_norm` gives the listed
    words for both spellings."""
    a, b = pair
    assert (uc.sql_norm_model(a), uc.sql_norm_model(b)) == (want, want)


@pytest.mark.parametrize(("pair", "want"), list(PAIRS.items()), ids=[_id(a) for a, _ in PAIRS])
def test_424_sql_lexicon_norm_reads_both_spellings_alike(db424, pair, want):
    """Tests 1, Rule [safety]: SQL `lexicon_norm` (the real macro) gives the listed words for the NFC and the NFD
    spelling, equal to Python `norm`; SQL `lexicon_fold` gives one output for both."""
    a, b = pair
    (na, fa), (nb, fb) = db424["norm"][a], db424["norm"][b]
    assert (na, nb) == (want, want), (na, nb)
    assert fa == fb, (fa, fb)


# The letters whose NFD starts with a special letter of the fold (U+00C6, U+00E6, U+00D8, U+00F8) and a mark: Python
# `fold` maps the special letters BEFORE its NFKD step, so it reads the NFD spelling as "ae" / "o" and the NFC spelling
# as U+00E6 / U+00F8 (found by the test writer of #424 on every code point; the same in TypeScript `norm`).
# AC-11-113 Rule asks fold(t) = fold(NFC(t)) for every t.
# Since spec 1f39d26 (AC-11-113 Where, test 1): the special-letter map runs after NFKD, so both spellings give `ae`
# or `o`.
SPECIAL_COMPOSED = ("\u01e2", "\u01e3", "\u01fc", "\u01fd", "\u01fe", "\u01ff")
SPECIAL_WANT = {"\u01e2": "ae", "\u01e3": "ae", "\u01fc": "ae", "\u01fd": "ae", "\u01fe": "o", "\u01ff": "o"}
# AC-11-113 Where: the five compatibility forms whose NFKD is a special letter; their fold changes too
COMPAT_WANT = {"\U00001d2d": "ae", "\U00010783": "ae", "\U0000a7f9": "oe", "\U000107a2": "o", "\U0001d6a4": "i"}
ELEVEN = (*SPECIAL_COMPOSED, *COMPAT_WANT)


@pytest.mark.parametrize("letter", SPECIAL_COMPOSED, ids=_id)
def test_424_python_reads_a_composed_special_letter_like_its_nfd(letter):
    """Rule, Tests 1 (six letters) [safety]: Python `norm` and `fold` of "smo" + X + "rrebrod" are the same for X and
    its NFD spelling (U+01E2, U+01E3, U+01FC to U+01FF: AE or O WITH STROKE plus a mark), `ae` or `o` in place of X."""
    text = f"smo{letter}rrebrod"
    assert (norm(nfd(text)), fold(nfd(text))) == (norm(text), fold(text))
    assert norm(text) == f"smo{SPECIAL_WANT[letter]}rrebrod"


@pytest.mark.parametrize("letter", SPECIAL_COMPOSED, ids=_id)
def test_424_sql_norm_model_keeps_a_special_composed_letter_in_both_spellings(letter):
    """Where (SQL keeps the six letters, the #422 gap): the model of SQL `lexicon_norm` gives the letter itself,
    lower-cased, for X and its NFD spelling."""
    text = f"smo{letter}rrebrod"
    want = f"smo{letter.lower()}rrebrod"
    assert (uc.sql_norm_model(text), uc.sql_norm_model(nfd(text))) == (want, want)


@pytest.mark.parametrize("letter", SPECIAL_COMPOSED, ids=_id)
def test_424_sql_lexicon_norm_keeps_a_special_composed_letter_in_both_spellings(db424, letter):
    """Tests 1 (six letters, SQL): the real `lexicon_norm` gives the letter itself, lower-cased, for X and its NFD
    spelling (SQL meets the Rule; SQL against Python on these letters is #422)."""
    text = f"smo{letter}rrebrod"
    want = f"smo{letter.lower()}rrebrod"
    assert (db424["norm"][text][0], db424["norm"][nfd(text)][0]) == (want, want)


@pytest.mark.parametrize(("char", "want"), list(COMPAT_WANT.items()), ids=_id)
def test_424_python_folds_the_five_compatibility_forms(char, want):
    """Tests 1, Where: U+1D2D and U+10783 give `ae`, U+A7F9 `oe`, U+107A2 `o`, U+1D6A4 `i` (their NFKD is a special
    letter, mapped after NFKD)."""
    assert norm(char) == want
    assert norm(f"egg {char} egg") == f"egg {want} egg"


def _fold_map_first(s: str) -> str:
    """Python `fold` before #424: special-letter map, then NFKD (the old order), as a reference."""
    from flavor_pipeline.normalize import _SPECIAL

    s = unicodedata.normalize("NFKD", s.translate(_SPECIAL))
    return "".join(c for c in s if not unicodedata.combining(c)).lower().replace("&", " and ").replace("'", "")


def test_424_python_fold_changes_exactly_on_the_eleven_code_points():
    """Where: the new order changes Python `fold` of exactly the six letters and the five compatibility forms;
    every other code point folds as before."""
    changed = {g for g in range(1, uc.MAX_CP + 1) if not 0xD800 <= g <= 0xDFFF
               and fold(chr(g)) != _fold_map_first(chr(g))}
    assert sorted(changed) == sorted(ord(c) for c in ELEVEN), [f"U+{g:04X}" for g in sorted(changed)]


@pytest.mark.parametrize("char", ELEVEN, ids=_id)
def test_424_the_eleven_stay_norm_gap_and_guarded(char):
    """Tests 6, Unchanged: each of the eleven code points is still a `norm_gap` character and in NORM_GUARD."""
    assert uc.norm_gap(char)
    assert not uc.guard_passes(char)


def test_424_python_norm_ignores_the_normalisation_form_on_every_code_point():
    """Rule [safety]: for every code point c (no surrogates) with an NFD different from c, Python `norm(NFD(c))`
    equals `norm(c)`."""
    bad = [g for g in range(0xA0, uc.MAX_CP + 1) if not 0xD800 <= g <= 0xDFFF
           and nfd(chr(g)) != chr(g) and norm(nfd(chr(g))) != norm(chr(g))]
    assert not bad, [f"U+{g:04X}" for g in bad]


# ------------------------------------------------------------------------------- Tests 2: SQL paths


def test_424_hidden_forms_in_names_step_reads_an_nfd_name_like_its_nfc_twin(db424):
    """Tests 2, `draft_expand` step 3 (AC-11-55) [safety]: the NFD canonical name "Bun mam tom" gives the same draft
    as its NFC twin: `shellfish` appended through the hidden form `mam tom`."""
    _, d1 = db424["drafts"]["T-424-N1/ref"]
    g2, d2 = db424["drafts"]["T-424-N2/ref"]
    assert "shellfish" in _appended(g2, d2), d2
    assert d1 == d2, (d1, d2)


def test_424_nfd_name_draft_is_not_shellfish_free(db424):
    """Tests 2 [safety]: through `dietary_derived` (every rule labelled `unknown`) both drafts are shellfish
    `not_compatible`."""
    d = db424["derived"]
    assert (d[("T-424-N1/ref", "shellfish_free")], d[("T-424-N2/ref", "shellfish_free")]) == (NC, NC)


def test_424_description_rule_fires_on_an_nfd_version_note(db424):
    """Tests 2, `description` rule (AC-11-55) [safety]: a fixture rule triggered by `creme fraiche` fires on the
    NFD `version_note` exactly as on its NFC twin (`butter` appended, so dairy `not_compatible` on both)."""
    _, d1 = db424["drafts"]["T-424-D1/ref"]
    g2, d2 = db424["drafts"]["T-424-D2/ref"]
    assert DESC_ADDS in _appended(g2, d2), d2
    assert d1 == d2, (d1, d2)
    d = db424["derived"]
    assert (d[("T-424-D1/ref", "dairy_free")], d[("T-424-D2/ref", "dairy_free")]) == (NC, NC)


def test_424_relabel_label_check_lists_an_nfd_label_like_its_nfc_twin(db424):
    """Tests 2, `assert_relabel_label_names_absent_term` (AC-11-51): an NFD label naming `mam tom` on a dish whose
    composition is rice is listed exactly as its NFC twin."""
    got = db424["labels"]
    assert "mam tom" in got.get("T-424-L2/ref", set()), got
    assert got.get("T-424-L1/ref", set()) == got["T-424-L2/ref"], got


def test_424_nfd_alias_gives_the_same_alias_norm_as_its_nfc_twin(db424):
    """Tests 2, `dish_aliases.alias_norm`: an NFD alias gives the same `alias_norm` as its NFC twin."""
    got = db424["aliases"]
    assert got.get("T-424-A2/ref") == ["bun mam tom"], got
    assert got.get("T-424-A1/ref") == got["T-424-A2/ref"], got


# ------------------------------------------------------------------------------- Tests 4: property


def test_424_property_python_norm_and_fold_ignore_the_normalisation_form():
    """Tests 4, Python side [safety]: on every seeded string, `norm` and `fold` give one output for NFD(s) and
    NFC(s)."""
    print(f"#424 property test: seed {PROPERTY_SEED}, {len(PROPERTY_TEXTS)} strings")
    assert len(PROPERTY_TEXTS) >= 20_000
    bad = [s for s in PROPERTY_TEXTS if norm(nfd(s)) != norm(nfc(s)) or fold(nfd(s)) != fold(nfc(s))]
    assert not bad, f"{len(bad)} strings differ, first: {[_id(s) for s in bad[:5]]}"


def test_424_property_sql_norm_model_ignores_the_normalisation_form():
    """Where (`sql_norm_model` models the NFC step) [safety]: on every seeded string the model gives one output for
    NFD(s) and NFC(s)."""
    bad = [s for s in PROPERTY_TEXTS if uc.sql_norm_model(nfd(s)) != uc.sql_norm_model(nfc(s))]
    assert not bad, f"{len(bad)} strings differ, first: {[_id(s) for s in bad[:5]]}"


def test_424_property_sql_lexicon_norm_ignores_the_normalisation_form(db424):
    """Tests 4, SQL side [safety]: on every seeded string, SQL `lexicon_norm(NFD(s)) = lexicon_norm(NFC(s))`."""
    print(f"#424 property test: seed {PROPERTY_SEED}, {len(PROPERTY_TEXTS)} strings")
    n = db424["norm"]
    bad = [s for s in PROPERTY_TEXTS if n[nfd(s)][0] != n[nfc(s)][0]]
    assert not bad, f"{len(bad)} strings differ, first: {[(_id(s), n[nfd(s)][0], n[nfc(s)][0]) for s in bad[:5]]}"


def test_424_property_premise_sql_nfc_equals_python_on_guarded_strings(db424):
    """Premise of the guard clause (AC-11-103 Guard, holds before #424): on the guarded strings SQL
    `lexicon_norm(NFC(s))` already equals Python `norm(s)`, so only the NFC step is missing for NFD(s)."""
    n = db424["norm"]
    bad = [s for s in PROPERTY_TEXTS if _guarded(s) and n[nfc(s)][0] != norm(s)]
    assert not bad, f"{len(bad)} strings differ, first: {[(_id(s), n[nfc(s)][0], norm(s)) for s in bad[:5]]}"


def test_424_property_sql_nfd_equals_python_on_guarded_strings(db424):
    """Tests 4, guard clause [safety]: for every seeded s whose NFC form holds only printable ASCII and
    GUARD_ALLOWED_LATIN letters, SQL `lexicon_norm(NFD(s))` equals Python `norm(s)`; the count is printed."""
    n = db424["norm"]
    guarded = [s for s in PROPERTY_TEXTS if _guarded(s)]
    print(f"#424 property test: seed {PROPERTY_SEED}, {len(guarded)} of {len(PROPERTY_TEXTS)} strings guarded")
    assert len(guarded) >= GUARDED_MIN
    bad = [s for s in guarded if n[nfd(s)][0] != norm(s)]
    assert not bad, f"{len(bad)} strings differ, first: {[(_id(s), n[nfd(s)][0], norm(s)) for s in bad[:5]]}"


# ------------------------------------------------------------------------------- Tests 5: fail closed


def test_424_python_fail_closed_text_gives_bacon_and_its_nfc_twin_does_not():
    """Tests 5, List items stay fail closed [safety]: the NFD text keeps every word its own list item, so `bacon` is a
    `pork` and `halal` hit; the NFC twin is one list item before the comma and the exception shields."""
    lex = lx.load_lexicon()
    for rule in ("pork", "halal"):
        e = lex["rules"][rule]
        assert lx._found(FAIL_CLOSED_NFD, [*e["terms"], *e["hidden_forms"]], e["exceptions"]) == ["bacon"], rule
        assert lx._found(FAIL_CLOSED_NFC, [*e["terms"], *e["hidden_forms"]], e["exceptions"]) == [], rule
    assert {"pork", "halal"} <= lx.match_rules(FAIL_CLOSED_NFD, lex)
    assert not {"pork", "halal"} & lx.match_rules(FAIL_CLOSED_NFC, lex)


def test_424_sql_fail_closed_text_gives_bacon_and_its_nfc_twin_does_not(db424):
    """Tests 5 [safety]: SQL `dietary_ingredient_hits` gives `bacon` for `pork` and `halal` on the NFD text and
    neither on the NFC twin; the statuses follow."""
    h = db424["hits"]
    assert {k: h.get("T-424-F1/ref", {}).get(k) for k in ("pork", "halal")} == {"pork": {"bacon"}, "halal": {"bacon"}}
    assert not {"pork", "halal"} & set(h.get("T-424-F2/ref", {})), h.get("T-424-F2/ref")
    d = db424["derived"]
    assert (d[("T-424-F1/ref", "pork_free")], d[("T-424-F1/ref", "halal")]) == (NC, NC)
    assert (d[("T-424-F2/ref", "pork_free")], d[("T-424-F2/ref", "halal")]) == ("unknown", "unknown")


# ------------------------------------------------------------------------------- Tests 6: unchanged


def test_424_sql_norm_model_of_nfd_jalapeno():
    """Tests 6: `sql_norm_model("jalapen" U+0303 "o")` is `jalapeno`."""
    assert uc.sql_norm_model("jalapen\u0303o") == "jalapeno"


def test_424_generated_class_files_are_unchanged():
    """Tests 6, Unchanged: regenerating the class files gives byte-identical files (`unicode_classes check` exits 0
    on the committed macro file and TypeScript table), and GUARD_ALLOWED_LATIN still holds 488 letters."""
    assert uc.main(["check"]) == 0
    assert len(uc.guard_allowed_latin()) == 488


def test_424_lexicon_version_is_unchanged():
    """Tests 6, Unchanged: the lexicon file keeps version 1.3.0."""
    assert lx.load_lexicon()["version"] == "1.3.0"


def _strings(value) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [s for k, v in value.items() for s in (*_strings(k), *_strings(v))]
    if isinstance(value, list):
        return [s for v in value for s in _strings(v)]
    return []


def _texts_of(path: Path) -> list[str]:
    raw = path.read_text(encoding="utf-8")
    if path.suffix == ".json":
        return [raw, *_strings(json.loads(raw))]
    if path.suffix == ".csv":
        return [raw, *(cell for row in csv.reader(raw.splitlines()) for cell in row)]
    return [raw]


INPUT_ROOTS = (REPO / "data" / "seed", STAGING_FIXTURES, Path(__file__).parent / "fixtures")
# matching case lists, not catalog inputs: they hold decomposed texts on purpose (AC-11-105 test 8)
CASE_LISTS = (Path(__file__).parent / "fixtures" / "lexicon_list_items",)


def test_424_seed_and_fixture_texts_are_nfc():
    """Tests 6, Unchanged [safety]: every text of the seed files (seed catalog, lexicon, expansion rules,
    corrections) and of the pipeline fixtures the builds load is NFC, so the NFC step changes no lexicon hit,
    dietary status, draft grammar, `draft_sha256` or `input_sha256` built from them."""
    files = sorted(p for root in INPUT_ROOTS for p in root.rglob("*")
                   if p.is_file() and p.suffix in (".csv", ".json")
                   and not any(p.is_relative_to(c) for c in CASE_LISTS))
    assert files
    bad = sorted({str(p.relative_to(REPO)) for p in files for t in _texts_of(p) if nfc(t) != t})
    assert not bad, bad
