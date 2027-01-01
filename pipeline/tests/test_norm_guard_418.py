"""#418: the AC-11-103 guard and the generated character classes (docs/features/11-data-model.md AC-11-103 [safety],
SQL = Python (c) and its Guard sentence).

- Guard: the dbt test `norm_guard_free` (error severity) fails when a published or draft ingredient text
  (`dish_ingredients.ingredient`, `int_dish_ingredients_draft.ingredient`) or the hidden-risk text
  (`dim_dish.hidden_ingredient_risks`) holds a character of `NORM_GUARD` (U+FF07 among them), so the dbt run exits
  non-zero and `publish` refuses and writes nothing. Control: the same fixture with the ASCII apostrophe U+0027 in
  place of U+FF07 passes every gate and publishes.
- Freshness: the generated macro file `pipeline/dbt/macros/unicode_classes.sql` is what
  `python -m flavor_pipeline.unicode_classes check` expects (exit 0); a stale copy makes `check` exit 1. The stale
  case runs on a temporary copy, never on the committed file.
- SQL = Python (c), every code point: the SQL classes `norm_gap_class`, `norm_guard_class` and `list_split_class`
  classify every code point (1 to U+10FFFF without the surrogates) as `unicode_classes.norm_gap`, `NORM_GUARD` and
  `is_separator or norm_gap` do, under the database collation and under `collate "C"`; the check fails on a copy of
  the gap class that leaves out U+03A3.
- Review B2 (safety review of #418): the guard list is its definition, the code points around which Python `norm`
  joins the words while SQL `lexicon_norm` splits them (U+FF07 plus the combining marks: 926 on ICU en-US); a text
  with a combining mark (NFD "jalapen" U+0303 "o") and a text that differs from its NFC form fail the guard; the NFC
  spelling passes.
- Review B1: SQL `lexicon_norm` splits words by the database's [:alnum:], whose Unicode tables may be older than
  Python's 15.0. An error-severity dbt test `assert_database_alnum_matches_unicode` among the publish gates fails on
  a database that does not know a letter Python knows (simulated by a C-ctype throwaway database) and passes here;
  and a Unicode 15.0 letter between "kelp" and "noodles" never puts the two words side by side in one SQL list item,
  on either database.
- Review round 2, decision (b) (coordinator default 2026-12-30, #418) [safety]: the other direction of B1. A code point
  new in Unicode 15.1 (CJK extension I, U+2EBF0) is unassigned (Cn) in Python's 15.0, so Python splits words there,
  while a database with ICU 15.1 or newer counts it as [:alnum:] and SQL `lexicon_norm` joins across it ("wheat" +
  U+2EBF0 + "flour" is one SQL word, so `wheat` is missed). `NORM_GUARD` holds every Cn code point, and
  `norm_guard_free` fails on such a text in each guarded column; an assigned letter or a space there passes.
- Review round 2, R2-1 (#418) [safety]: the guard is two-way. A code point is guarded when "egg" or "noodle" is a word
  on exactly one side (Python `norm` or SQL) for "egg" + c + "noodle", plus every Cn code point: 1,929 more assigned
  code points than round 1 (e.g. U+00BD, U+338F, where Python glues; U+0140, U+037A, U+FE70, where SQL joins); 1,976
  since the NFC step of SQL `lexicon_fold` (AC-11-113, #424), all of them guarded and `norm_gap`. Five
  example texts fail `norm_guard_free` in each guarded column; the same words with a plain space pass.
- Safety re-check round 2b, R2b-1 and R2b-2 (coordinator default 2026-12-30, #418) [safety]: the guard becomes an allow
  set. A guarded text passes only when it is NFC and every character is printable ASCII (U+0020-U+007E; tab and
  newline are not) or in the generated set `GUARD_ALLOWED_LATIN`: the code points of U+00C0-U+024F and U+1E00-U+1EFF
  that are letters, whose NFD is one ASCII letter followed only by combining marks, and on which Python `norm` and SQL
  `lexicon_norm` agree in five positions ("X", "eggX", "Xegg", "egg X egg", "eggXegg") and fold "X" to the same one
  ASCII letter. `NORM_GUARD` is everything else. Each refused row of `norm_guard_free` names its dish_id, the field,
  the first refused code point (U+XXXX) and its 1-based position, and a refused publish writes the same rows into the
  data-quality report (`dq_report.json`, step `norm_guard_free`).

Database work: one throwaway `fh_test_*` database migrated, loaded from the staging fixtures and built once with the
publish gate selection; two copies of it (broken, control) whose built rows are edited as in fixtures/broken/, each
with one `dbt test` of the three guard tests and one `flavor-pipeline publish` (which runs every gate first); one
`dbt compile --inline` for the code-point query; review round 2b adds one compiled sweep of the Latin candidates and two
`dbt test` runs of the three guard tests on copies with synthetic rows. Synthetic fixture text only; non-ASCII
characters are written as Unicode escapes.
"""

from __future__ import annotations

import json
import os
import shutil
import string
import subprocess
import sys
import tempfile
import unicodedata
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import STAGING_FIXTURES, _admin_url
from psycopg import sql
from psycopg.rows import dict_row
from test_composition_draft_410 import _dbt_compiled

from flavor_pipeline import cli
from flavor_pipeline import publish as pub
from flavor_pipeline import unicode_classes as uc
from flavor_pipeline.database import with_dbname
from flavor_pipeline.dbt import run_dbt, target_dir
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate
from flavor_pipeline.normalize import norm

GUARD_CHAR = "\uff07"  # FULLWIDTH APOSTROPHE, the one NORM_GUARD character today
CONTROL_CHAR = "'"  # the ASCII apostrophe: the same fixture without U+FF07
# (model, column) -> the generic test node dbt names for norm_guard_free on it
GUARD_TESTS: dict[tuple[str, str], str] = {
    ("dish_ingredients", "ingredient"): "norm_guard_free_dish_ingredients_ingredient",
    ("int_dish_ingredients_draft", "ingredient"): "norm_guard_free_int_dish_ingredients_draft_ingredient",
    ("dim_dish", "hidden_ingredient_risks"): "norm_guard_free_dim_dish_hidden_ingredient_risks",
}


def _text(c: str) -> str:
    return f"chef{c}s pepper sauce"


FAILED = ("fail", "error")  # what stops a run; `warn` tests do not


def _results() -> dict[str, str]:
    """Test name -> status in the last dbt invocation (run_results.json of this process's dbt target)."""
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"].split(".")[2]: r["status"] for r in results["results"]
            if r["unique_id"].startswith("test.")}


# ------------------------------------------------------------------------------- the one build


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    """(admin url, template database name, manifest nodes): the marts and draft models built from the staging
    fixtures with the publish gate selection (every gate passes there)."""
    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_g418"
    try:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if required:
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        url = with_dbname(admin, name)
        migrate(url)
        load(url, STAGING_FIXTURES)
        assert run_dbt(["build", *pub.GATE_SELECT], url) == 0, "dbt build failed on the clean fixture catalog"
        manifest = json.loads((target_dir() / "manifest.json").read_text(encoding="utf-8"))
        yield admin, name, manifest["nodes"]
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _clone(admin: str, template: str, tag: str) -> str:
    name = f"fh_test_{uuid.uuid4().hex[:8]}_{tag}"
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name), sql.Identifier(template)))
    return name


def _drop(admin: str, name: str) -> None:
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _app_rows(url: str) -> int:
    with psycopg.connect(url) as c:
        return c.execute("select (select count(*) from public.dishes) + (select count(*) from public.dish_ingredients)"
                         ).fetchone()[0]


def _run_case(admin: str, template: str, text: str, publish: bool = True, staging_dir: Path | None = None) -> dict:
    """On a copy of the built database, put `text` into each guarded column (the pattern of fixtures/broken/: the
    built rows are edited, so every other gate still sees a valid catalog), then run `flavor-pipeline dbt test` on
    the three guard tests and (when `publish`) `flavor-pipeline publish` (every gate, then the copy). Returns the
    exit codes, the test statuses, the app rows, the edited dish and the staging folder the publish ran with
    (FH_STAGING_DIR: a temporary folder, so a data-quality report never lands in the repo's data/staging)."""
    name = _clone(admin, template, "g418c")
    url = with_dbname(admin, name)
    try:
        with psycopg.connect(url, autocommit=True) as conn:
            dish = conn.execute("select min(dish_id) from marts.dish_ingredients").fetchone()[0]
            assert dish is not None, "the fixture catalog has no ingredient row"
            # the draft text: the fixture has no relabel_pending dish, so one draft ingredient row is written
            # directly (a copy of the dish's first published row; only the guard reads this table's rows)
            n = conn.execute(
                "insert into intermediate.int_dish_ingredients_draft select * from marts.dish_ingredients "
                "where dish_id = %s order by tier, position limit 1", (dish,)).rowcount
            assert n == 1
            n = conn.execute("update intermediate.int_dish_ingredients_draft set ingredient = %s",
                             (text,)).rowcount
            assert n >= 1
            # the published ingredient text: the dish's first ingredient row
            n = conn.execute(
                "update marts.dish_ingredients set ingredient = %s where (dish_id, tier, position) = "
                "(select dish_id, tier, position from marts.dish_ingredients where dish_id = %s "
                "order by tier, position limit 1)", (text, dish)).rowcount
            assert n == 1
            # the hidden-risk text of the same dish, in every built table that carries it (the staging catalog
            # table, the marts, the intermediate tables), so catalog_values_unchanged still sees one catalog value
            tables = conn.execute(
                "select c.table_schema, c.table_name from information_schema.columns as c "
                "join information_schema.tables as t using (table_schema, table_name) "
                "where c.column_name = 'hidden_ingredient_risks' and t.table_type = 'BASE TABLE' "
                "and c.table_schema in ('staging', 'intermediate', 'marts')").fetchall()
            assert ("marts", "dim_dish") in tables
            for schema, table in tables:
                n = conn.execute(sql.SQL("update {}.{} set hidden_ingredient_risks = %s where dish_id = %s").format(
                    sql.Identifier(schema), sql.Identifier(table)), ("may contain " + text, dish)).rowcount
                if (schema, table) == ("marts", "dim_dish"):
                    assert n == 1
        test_code = cli.main(["dbt", "--database-url", url, "test", "--select", *GUARD_TESTS.values()])
        out = {"test": test_code, "test_results": _results(), "dish": dish}
        if publish:
            staging = staging_dir or Path(tempfile.mkdtemp(prefix="fh418_staging_"))
            old = os.environ.get("FH_STAGING_DIR")
            os.environ["FH_STAGING_DIR"] = str(staging)
            try:
                out["publish"] = cli.main(["publish", "--database-url", url])
            finally:
                if old is None:
                    os.environ.pop("FH_STAGING_DIR", None)
                else:
                    os.environ["FH_STAGING_DIR"] = old
            out["publish_results"] = _results()
            out["app_rows"] = _app_rows(url)
            out["staging_dir"] = staging
        return out
    finally:
        _drop(admin, name)


@pytest.fixture(scope="module")
def broken(built, tmp_path_factory):
    admin, template, _ = built
    return _run_case(admin, template, _text(GUARD_CHAR), staging_dir=tmp_path_factory.mktemp("staging_broken"))


@pytest.fixture(scope="module")
def control(built, tmp_path_factory):
    admin, template, _ = built
    return _run_case(admin, template, _text(CONTROL_CHAR), staging_dir=tmp_path_factory.mktemp("staging_control"))


# review B2 (#418): more texts the guard must refuse, and one it must accept; `dbt test` only (no publish)
EXTRA_BROKEN: dict[str, str] = {
    # NFD "jalapeno" with a combining tilde (U+0303): Python norm joins "jalapeno", SQL splits "jalapen o"
    "combining-mark": "jalapen\u0303o",
    # U+212B ANGSTROM SIGN: not a mark, but the text differs from its NFC form (U+00C5)
    "not-nfc": "\u212bland cheese",
}
EXTRA_CONTROL: dict[str, str] = {
    # the same word in NFC (U+00F1): one letter, no mark, equal to its NFC form
    "nfc-tilde": "jalape\u00f1o",
}


@pytest.fixture(scope="module")
def extra_runs(built) -> dict[str, dict]:
    admin, template, _ = built
    return {k: _run_case(admin, template, t, publish=False) for k, t in {**EXTRA_BROKEN, **EXTRA_CONTROL}.items()}


# ------------------------------------------------------------------------------- guard: wiring


def test_418_norm_guard_free_is_on_the_three_columns_with_error_severity(built):
    """AC-11-103 Guard [safety]: `norm_guard_free` is attached to exactly the three guarded columns, each at error
    severity (so `dbt build` exits non-zero and `publish` refuses), and runs in the publish gate selection."""
    _, _, nodes = built
    got = {}
    for n in nodes.values():
        if n["resource_type"] == "test" and n.get("test_metadata", {}).get("name") == "norm_guard_free":
            model = n["attached_node"].split(".")[-1]
            got[(model, n["column_name"])] = (n["name"], n["config"]["severity"].lower())
    assert got == {k: (v, "error") for k, v in GUARD_TESTS.items()}


def test_418_norm_guard_list_holds_u_ff07_and_the_combining_marks():
    """AC-11-103 Guard, review B2 (#418): the one list `NORM_GUARD` holds U+FF07 and the combining marks around
    which Python `norm` joins the words while SQL splits them (e.g. U+0300, U+0303, U+0301)."""
    assert {GUARD_CHAR, "\u0300", "\u0301", "\u0303"} <= set(uc.NORM_GUARD)


# ------------------------------------------------------------------------------- guard: broken fixture


@pytest.mark.parametrize("column", list(GUARD_TESTS), ids=[f"{m}.{c}" for m, c in GUARD_TESTS])
def test_418_guard_fails_the_run_on_u_ff07_in_each_guarded_column(broken, column):
    """AC-11-103 Guard [safety]: `norm_guard_free` fails on a row of each guarded column holding U+FF07, and the
    dbt run exits non-zero (error severity: `dbt build` stops the same way, since it runs these test nodes)."""
    assert broken["test_results"].get(GUARD_TESTS[column]) == "fail"
    assert broken["test"] != 0


@pytest.mark.parametrize("column", list(GUARD_TESTS), ids=[f"{m}.{c}" for m, c in GUARD_TESTS])
def test_418_publish_gate_fails_on_u_ff07_in_each_guarded_column(broken, column):
    """AC-11-103 Guard [safety]: the publish gates run `norm_guard_free` on each of the three columns and it fails on
    the U+FF07 fixture row."""
    assert broken["publish_results"].get(GUARD_TESTS[column]) == "fail"


def test_418_publish_refuses_and_writes_nothing_when_the_guard_fails(broken):
    """AC-11-103 Guard [safety]: error severity, so `flavor-pipeline publish` exits non-zero and leaves the app
    tables as they were (empty in a fresh copy); the guard is the only failing gate, so it alone is the cause (the
    control below publishes the same edits without U+FF07)."""
    assert broken["publish"] == 1
    assert broken["app_rows"] == 0
    failing = {t for t, s in broken["publish_results"].items() if s in FAILED}
    assert failing == set(GUARD_TESTS.values())


@pytest.mark.parametrize("column", list(GUARD_TESTS), ids=[f"{m}.{c}" for m, c in GUARD_TESTS])
@pytest.mark.parametrize("case", list(EXTRA_BROKEN))
def test_418_guard_fails_on_a_combining_mark_or_a_non_nfc_text(extra_runs, case, column):
    """AC-11-103 Guard, review B2 (#418) [safety]: `norm_guard_free` fails on a text holding a combining mark (NFD
    "jalapen" U+0303 "o", which SQL splits and Python joins) and on a text that differs from its NFC form, in each
    guarded column, and the dbt run exits non-zero."""
    run = extra_runs[case]
    assert run["test_results"].get(GUARD_TESTS[column]) == "fail"
    assert run["test"] != 0


# ------------------------------------------------------------------------------- guard: control


@pytest.mark.parametrize("case", list(EXTRA_CONTROL))
def test_418_guard_passes_the_nfc_form(extra_runs, case):
    """AC-11-103 Guard: the NFC spelling of the combining-mark case passes all three guard tests."""
    run = extra_runs[case]
    assert run["test_results"] == dict.fromkeys(GUARD_TESTS.values(), "pass")
    assert run["test"] == 0



def test_418_control_without_u_ff07_builds_and_publishes(control):
    """AC-11-103 Guard: the same fixture with the ASCII apostrophe in place of U+FF07 passes the build and every
    gate, and publishes (the guard is not stricter than its list)."""
    assert control["test"] == 0
    assert control["test_results"] == dict.fromkeys(GUARD_TESTS.values(), "pass")
    assert {GUARD_TESTS[k]: control["publish_results"].get(GUARD_TESTS[k]) for k in GUARD_TESTS} == \
        dict.fromkeys(GUARD_TESTS.values(), "pass")
    assert {t: s for t, s in control["publish_results"].items() if s in FAILED} == {}
    assert control["publish"] == 0
    assert control["app_rows"] > 0


# ------------------------------------------------------------------------------- freshness of the generated macro


def test_418_unicode_classes_check_passes_on_the_committed_macro_file():
    """AC-11-103 SQL = Python (a), (c): the committed macro file is what the generator renders today;
    `python -m flavor_pipeline.unicode_classes check` exits 0 and does not touch the file."""
    before = uc.MACRO_FILE.read_bytes()
    r = subprocess.run([sys.executable, "-m", "flavor_pipeline.unicode_classes", "check"],
                       capture_output=True, text=True, check=False)
    assert r.returncode == 0, r.stdout + r.stderr
    assert uc.MACRO_FILE.read_bytes() == before


@pytest.fixture(scope="module")
def stale_copies(tmp_path_factory):
    """Temporary copies of the committed macro file, each made stale in one way; the committed file is never
    written."""
    base = tmp_path_factory.mktemp("uc418")
    src = uc.MACRO_FILE.read_text(encoding="utf-8")
    gap_at = src.index("{% macro norm_gap_class() -%}")
    guard_at = src.index("{% macro norm_guard_class() -%}")
    copies = {
        # the guard class gains U+FF08 (a list change not regenerated)
        "guard_char": src[:guard_at] + src[guard_at:].replace("'[", "'[\\uff08", 1),
        # the gap class gains a character (U+0041) the generator does not put there
        "gap_class": src[:gap_at] + src[gap_at:].replace("'[", "'[\\u0041", 1),
        # a hand edit outside the classes
        "comment": src.replace("do not edit", "do not edit!", 1),
        "missing": None,
    }
    out = {}
    for k, text in copies.items():
        p = base / f"{k}.sql"
        if text is not None:
            assert text != src, k
            p.write_text(text, encoding="utf-8")
        out[k] = p
    return out


@pytest.mark.parametrize("kind", ["guard_char", "gap_class", "comment", "missing"])
def test_418_unicode_classes_check_fails_on_a_stale_copy(stale_copies, kind, monkeypatch):
    """`check` exits 1 when the macro file differs from what the generator renders (run on a temporary copy)."""
    before = uc.MACRO_FILE
    committed = before.read_bytes()
    monkeypatch.setattr(uc, "MACRO_FILE", stale_copies[kind])
    assert uc.main(["check"]) == 1
    assert before.read_bytes() == committed


def test_418_unicode_classes_check_passes_on_an_exact_temporary_copy(tmp_path, monkeypatch):
    """The stale cases fail for being stale, not for being a copy: an exact copy passes `check`."""
    p = tmp_path / "exact.sql"
    shutil.copyfile(uc.MACRO_FILE, p)
    monkeypatch.setattr(uc, "MACRO_FILE", p)
    assert uc.main(["check"]) == 0


# ------------------------------------------------------------------------------- SQL = Python (c), every code point


def _code_points() -> list[int]:
    return [c for c in range(1, 0x110000) if not 0xD800 <= c <= 0xDFFF]


def _mismatches(bits: str, want: str, cps: list[int]) -> list[int]:
    assert len(bits) == len(want) == len(cps)
    return [cps[i] for i in range(len(bits)) if bits[i] != want[i]]


def _fmt(cps: list[int], limit: int = 20) -> str:
    return f"{len(cps)} code points, first: " + ", ".join(f"U+{c:04X}" for c in cps[:limit])


@pytest.fixture(scope="module")
def sql_classes(built, tmp_path_factory) -> dict[str, str]:
    """One bit string per SQL class over every code point (database collation and `collate "C"`), and a mutant of
    the gap class that leaves out U+03A3."""
    admin, template, _ = built
    url = with_dbname(admin, template)
    gap, guard, split = "{{ norm_gap_class() }}", "{{ norm_guard_class() }}", "{{ list_split_class() }}"

    def agg(expr: str, cls: str) -> str:
        return f"string_agg(case when {expr} ~ {cls} then '1' else '0' end, '' order by x.cp)"

    inline = (
        "select " + ", ".join([
            agg("x.c", gap), agg('(x.c collate "C")', gap),
            agg("x.c", guard), agg('(x.c collate "C")', guard),
            agg("x.c", split), agg('(x.c collate "C")', split),
            agg("x.c", "('(?!' || chr(931) || ')(?:' || " + gap + " || ')')"),
        ]) + " from (select g as cp, chr(g) as c from generate_series(1, 1114111) as g "
        "where g < 55296 or g > 57343) as x")
    compiled = _dbt_compiled(url, inline, Path(tempfile.mkdtemp(dir=tmp_path_factory.getbasetemp())))
    with psycopg.connect(url) as c:
        c.execute("set jit = off")
        row = c.execute(compiled).fetchone()
    keys = ["gap", "gap_c", "guard", "guard_c", "split", "split_c", "gap_mutant"]
    return dict(zip(keys, row, strict=True))


@pytest.fixture(scope="module")
def py_classes() -> tuple[list[int], dict[str, str]]:
    cps = _code_points()
    gap = [uc.norm_gap(chr(c)) for c in cps]
    sep = [uc.is_separator(chr(c)) for c in cps]
    return cps, {
        "gap": "".join("1" if g else "0" for g in gap),
        "guard": "".join("1" if chr(c) in uc.NORM_GUARD else "0" for c in cps),
        "split": "".join("1" if g or s else "0" for g, s in zip(gap, sep, strict=True)),
    }


@pytest.mark.parametrize("cls", ["gap", "guard", "split"])
@pytest.mark.parametrize("collation", ["", "_c"], ids=["db-collation", "collate-C"])
def test_418_sql_class_matches_python_on_every_code_point(sql_classes, py_classes, cls, collation):
    """AC-11-103 SQL = Python (c) [safety]: `norm_gap_class` equals `unicode_classes.norm_gap`, `norm_guard_class`
    equals `NORM_GUARD` and `list_split_class` equals separator-or-gap on every code point (1 to U+10FFFF, no
    surrogates), with no dependence on the database's collation."""
    cps, want = py_classes
    bad = _mismatches(sql_classes[cls + collation], want[cls], cps)
    assert not bad, _fmt(bad)


def test_418_gap_check_fails_on_a_class_without_u03a3(sql_classes, py_classes):
    """The code-point check is strong enough: a copy of the gap class without U+03A3 is reported at U+03A3 only."""
    cps, want = py_classes
    assert want["gap"][cps.index(0x3A3)] == "1", "U+03A3 is a norm_gap character (AC-11-103 (c))"
    assert _mismatches(sql_classes["gap_mutant"], want["gap"], cps) == [0x3A3]


# ------------------------------------------------------------------------------- review B2: the guard's definition


PROBES = ("egg", "noodle")


def _one_sided(py_words: list[str], sql_words: list[str]) -> bool:
    """Review round 2, R2-1 (#418): a probe word ("egg" or "noodle") is a word on exactly one side."""
    return any((w in py_words) != (w in sql_words) for w in PROBES)


@pytest.fixture(scope="module")
def guard_definition(built, tmp_path_factory) -> tuple[set[int], str]:
    """(the two-way guard definition on this database, the database's locale provider). Review round 2, R2-1 (#418):
    a code point c is in the definition when, for "egg" + c + "noodle", "egg" or "noodle" is a word on exactly one
    side, Python `norm` or this database's SQL `lexicon_norm` (round 1, B2, was the one direction "Python joins
    `eggnoodle`, SQL splits"). One compiled query over every code point (no query parameters); Python compares."""
    admin, template, _ = built
    url = with_dbname(admin, template)
    inline = ("select x.g, {{ lexicon_norm(\"'egg' || chr(x.g) || 'noodle'\") }} "
              "from generate_series(1, 1114111) as x(g) where x.g < 55296 or x.g > 57343")
    compiled = _dbt_compiled(url, inline, Path(tempfile.mkdtemp(dir=tmp_path_factory.getbasetemp())))
    with psycopg.connect(url) as c:
        c.execute("set jit = off")
        rows = c.execute(compiled).fetchall()
        provider = c.execute("select datlocprovider from pg_database where datname = current_database()"
                             ).fetchone()[0]
    want = {g for g, s in rows if _one_sided(norm("egg" + chr(g) + "noodle").split(), s.split())}
    return want, provider


def test_418_norm_guard_list_covers_its_definition(guard_definition):
    """AC-11-103 Guard, review B2 and round 2 R2-1 (#418) [safety]: `NORM_GUARD` holds every code point around which
    a probe word is a word on exactly one side, Python `norm` or this database's SQL `lexicon_norm` (U+FF07 and the
    combining marks where Python joins; U+00BD, U+338F where NFKD gives Python a letter or digit; U+0140, U+037A,
    U+FE70 where SQL keeps a letter and Python splits), so no stored text makes either side looser than the other."""
    want, _ = guard_definition
    assert {0xFF07, 0x303, 0xBD, 0x338F, 0x140, 0x37A, 0xFE70} <= want, \
        "the definition sweep lost its known members"
    missing = sorted(want - {ord(c) for c in uc.NORM_GUARD})
    assert not missing, _fmt(missing)


def test_418_norm_guard_list_holds_the_two_way_definition_and_cn_on_this_database(guard_definition):
    """AC-11-103 Guard, review B2 and round 2 R2-1 (#418) [safety]; since round 2b the list is the complement of the
    allow set (test_418_r2b_norm_guard_is_everything_outside_printable_ascii_and_the_allow_set), so the old equality
    "nothing beyond the two-way definition" no longer holds; what stays is that the real-SQL two-way definition and
    every unassigned (Cn) code point are refused, and that none of them is printable ASCII."""
    want, _ = guard_definition
    refused = want | _cn_code_points()
    missing = sorted(refused - {ord(c) for c in uc.NORM_GUARD})
    assert not missing, _fmt(missing)
    assert not refused & set(range(0x20, 0x7F))


# ------------------------------------------------------------------------------- review B1: the database's [:alnum:]

ALNUM_CHECK = "assert_database_alnum_matches_unicode"
# letters assigned by Unicode 15.0 or earlier (a Han letter; CJK extension H, Kawi: new in 15.0; Latin extended-G,
# 14.0), each between the words of the `noodle` exception "kelp noodle"
LETTER_TEXTS: tuple[str, ...] = ("kelp \u6d77 noodles", "kelp \U00031350 noodles", "kelp \U00011f04 noodles",
                                 "kelp \U0001df00 noodles")


@pytest.fixture(scope="module")
def c_ctype_db(built):
    """A throwaway database whose ctype is C (libc): its [:alnum:] knows no letter outside ASCII, the way a server
    with Unicode tables older than 15.0 does not know the newer letters."""
    admin, _, _ = built
    name = f"fh_test_{uuid.uuid4().hex[:8]}_cctype"
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("create database {} template template0 encoding 'UTF8' locale_provider libc "
                          "locale 'C'").format(sql.Identifier(name)))
    try:
        yield with_dbname(admin, name)
    finally:
        _drop(admin, name)


def test_418_alnum_check_is_an_error_severity_publish_gate_that_passes_here(built, control):
    """Review B1 (#418) [safety]: a dbt test `assert_database_alnum_matches_unicode` at error severity compares the
    database's letter/digit class ([:alnum:], which SQL `lexicon_norm` splits words by) with Python `unicodedata`;
    it runs among the publish gates and passes on this database."""
    _, _, nodes = built
    found = [n for n in nodes.values() if n["resource_type"] == "test" and n["name"] == ALNUM_CHECK]
    assert [n["config"]["severity"].lower() for n in found] == ["error"]
    assert control["publish_results"].get(ALNUM_CHECK) == "pass"


def test_418_alnum_check_fails_on_a_database_that_does_not_know_the_letters(c_ctype_db):
    """Review B1 (#418) [safety]: on a database whose [:alnum:] misses letters Python's Unicode 15.0 knows, the check
    fails (not errors) and the dbt run exits non-zero, so `dbt build` and `publish` stop there."""
    code = cli.main(["dbt", "--database-url", c_ctype_db, "test", "--select", ALNUM_CHECK])
    assert _results().get(ALNUM_CHECK) == "fail"
    assert code != 0


@pytest.fixture(scope="module")
def letter_ids(built, c_ctype_db, tmp_path_factory) -> dict[str, dict[str, tuple[list[str], list[int]]]]:
    """{database: {text: (SQL words, SQL list_item_ids)}} for LETTER_TEXTS on the built (ICU) and the C-ctype
    database: one compiled query, run on a temporary table in each."""
    admin, template, _ = built
    url = with_dbname(admin, template)
    inline = ("select t.x, string_to_array({{ lexicon_norm('t.x') }}, ' '), {{ list_item_ids('t.x') }} "
              "from fh418_letters as t")
    compiled = _dbt_compiled(url, inline, Path(tempfile.mkdtemp(dir=tmp_path_factory.getbasetemp())))
    out = {}
    for db, u in (("default", url), ("c-ctype", c_ctype_db)):
        with psycopg.connect(u) as c:
            c.execute("create temp table fh418_letters (x text not null)")
            with c.cursor() as cur:
                cur.executemany("insert into fh418_letters values (%s)", [(t,) for t in LETTER_TEXTS])
            out[db] = {x: (list(w), list(ids or [])) for x, w, ids in c.execute(compiled).fetchall()}
    return out


@pytest.mark.parametrize("db", ["default", "c-ctype"])
@pytest.mark.parametrize("text", LETTER_TEXTS, ids=[f"U+{ord(t[5]):04X}" for t in LETTER_TEXTS])
def test_418_a_unicode_15_letter_never_joins_two_words_into_one_item(letter_ids, db, text):
    """Review B1 (#418) [safety]: a letter assigned by Unicode 15.0 between "kelp" and "noodles" never lets SQL
    `list_item_ids` put "kelp" and "noodles" side by side in one list item (where the exception "kelp noodle" would
    shield its trigger), also on a database whose [:alnum:] does not know the letter (fail closed)."""
    words, ids = letter_ids[db][text]
    assert len(ids) == len(words)
    joined = [i for i in range(len(words) - 1)
              if words[i] == "kelp" and words[i + 1] == "noodles" and ids[i] == ids[i + 1]]
    assert not joined, f"{db}: words {words}, ids {ids}"


# ------------------------------------------------------------------------------- review round 2 (b): unassigned

# U+2EBF0, the first letter of CJK Unified Ideographs Extension I (new in Unicode 15.1): unassigned (Cn) in Python
# 3.12's Unicode 15.0, a letter ([:alnum:]) on a database whose ICU knows Unicode 15.1 (live: ICU 15.1)
NEW_15_1_CP = "\U0002ebf0"
CN_BROKEN: dict[str, str] = {
    # Python `norm` splits "wheat flour" here; SQL `lexicon_norm` on ICU 15.1+ reads one word "wheat<cp>flour"
    "cn-15.1-letter": "wheat" + NEW_15_1_CP + "flour",
}
CN_CONTROL: dict[str, str] = {
    # review round 2b (allow set): an assigned Han letter (U+6D77) there is now refused (R2B_REFUSED "cjk-between");
    # an allowed Latin letter (U+00EA) between the words is one word on both sides and passes
    "allowed-latin-letter": "wheat\u00eaflour",
    # the same text with a space in place of the code point
    "space": "wheat flour",
}


def _cn_code_points() -> set[int]:
    return {g for g in _code_points() if unicodedata.category(chr(g)) == "Cn"}


@pytest.fixture(scope="module")
def cn_runs(built) -> dict[str, dict]:
    admin, template, _ = built
    return {k: _run_case(admin, template, t, publish=False) for k, t in {**CN_BROKEN, **CN_CONTROL}.items()}


def test_418_the_fixture_code_point_is_unassigned_in_python():
    """Review round 2 (b), #418: the fixture code point is new in Unicode 15.1, so Python's 15.0 calls it Cn (a word
    break for Python `norm`), and the assigned control letter is a letter."""
    assert unicodedata.unidata_version == "15.0.0"
    assert unicodedata.category(NEW_15_1_CP) == "Cn"
    assert unicodedata.category("\u6d77") == "Lo"
    assert "wheat" in norm(CN_BROKEN["cn-15.1-letter"]).split()


def test_418_the_fixture_code_point_is_a_letter_on_this_database(built):
    """Review round 2 (b), #418: the hazard is real here: this database (ICU 15.1 or newer, as live) counts the code
    point as [:alnum:], so SQL `lexicon_norm` would join "wheat" and "flour" across it. Skipped on a database whose
    Unicode tables predate 15.1 (the guard tests below still run there)."""
    admin, template, _ = built
    with psycopg.connect(with_dbname(admin, template)) as c:
        alnum = c.execute("select chr(%s) ~ '[[:alnum:]]'", (ord(NEW_15_1_CP),)).fetchone()[0]
    if not alnum:
        pytest.skip("this database's Unicode tables predate 15.1: U+2EBF0 is not [:alnum:] here")
    assert alnum


def test_418_norm_guard_holds_every_unassigned_code_point():
    """Review round 2, decision (b) (#418) [safety]: the definition of `NORM_GUARD` includes every code point that
    Python's `unicodedata` calls unassigned (category Cn), U+2EBF0 among them, so `norm_guard_class` (equal to
    `NORM_GUARD` on every code point, test_418_sql_class_matches_python_on_every_code_point) refuses a text holding one
    whatever the database's Unicode tables say."""
    cn = _cn_code_points()
    assert ord(NEW_15_1_CP) in cn and 0x378 in cn
    guard = {ord(c) for c in uc.NORM_GUARD}
    missing = sorted(cn - guard)
    assert not missing, _fmt(missing)


@pytest.mark.parametrize("column", list(GUARD_TESTS), ids=[f"{m}.{c}" for m, c in GUARD_TESTS])
@pytest.mark.parametrize("case", list(CN_BROKEN))
def test_418_guard_fails_on_an_unassigned_code_point(cn_runs, case, column):
    """Review round 2, decision (b) (#418) [safety]: `norm_guard_free` fails on "wheat" + U+2EBF0 + "flour" in each
    guarded column (the published and draft ingredient texts and `dim_dish.hidden_ingredient_risks`), and the dbt run
    exits non-zero (error severity, so `dbt build` and `publish` stop)."""
    run = cn_runs[case]
    assert run["test_results"].get(GUARD_TESTS[column]) == "fail"
    assert run["test"] != 0


@pytest.mark.parametrize("case", list(CN_CONTROL))
def test_418_guard_passes_an_allowed_latin_letter_or_a_space(cn_runs, case):
    """Review round 2 (b), control: the same text with an allowed Latin letter (U+00EA; round 2b: an assigned Han
    letter is refused now) or a space in place of the unassigned code point passes all three guard tests."""
    run = cn_runs[case]
    assert run["test_results"] == dict.fromkeys(GUARD_TESTS.values(), "pass")
    assert run["test"] == 0


# ------------------------------------------------------------------------------- review round 2, R2-1: two-way guard

# (example code point, text the guard must refuse, the same words separated by a plain space)
R2_1_CASES: dict[str, tuple[int, str, str]] = {
    # VULGAR FRACTION ONE HALF: NFKD gives Python digits that glue to "eggs"; SQL splits there (Python looser)
    "U+00BD": (0xBD, "2\u00bdeggs", "2 eggs"),
    # SQUARE KG: NFKD gives Python "kg", glued to "flour"; SQL splits there (Python looser)
    "U+338F": (0x338F, "500\u338fflour", "500 flour"),
    # LATIN SMALL LETTER L WITH MIDDLE DOT: SQL keeps one letter and joins "wheat" + "flour"; Python splits there
    "U+0140": (0x140, "wheat\u0140flour", "wheat flour"),
    # GREEK YPOGEGRAMMENI: SQL keeps a letter and joins; Python's NFKD gives a non-word character and splits
    "U+037A": (0x37A, "egg\u037anoodles", "egg noodles"),
    # ARABIC FATHATAN ISOLATED FORM: SQL keeps a letter and joins; Python splits
    "U+FE70": (0xFE70, "shrimp\ufe70paste", "shrimp paste"),
}


def _two_way_model() -> set[int]:
    """The two-way definition (R2-1) computed with Python `norm` and the Python model of SQL `lexicon_norm`
    (`unicode_classes.sql_norm_model`); the database sweep (guard_definition) checks the same set against the real
    SQL."""
    out = set()
    for g in _code_points():
        t = "egg" + chr(g) + "noodle"
        if _one_sided(norm(t).split(), uc.sql_norm_model(t).split()):
            out.add(g)
    return out


def _one_way_model() -> set[int]:
    """Round 1 (B2) definition, for the premise count only: Python joins `eggnoodle`, SQL splits."""
    out = set()
    for g in _code_points():
        t = "egg" + chr(g) + "noodle"
        if "eggnoodle" in norm(t).split() and {"egg", "noodle"} <= set(uc.sql_norm_model(t).split()):
            out.add(g)
    return out


def test_418_r2_1_premise_the_example_texts_differ_between_python_and_sql():
    """Review round 2, R2-1 (#418): each example text gives a different word list in Python `norm` and the SQL model,
    and its plain-space control gives the same; the two-way definition adds 1,976 assigned code points to round 1's
    one-way set (computed here, independent of the implementation of the guard). It was 1,929 before the NFC step of
    `sql_norm_model` (AC-11-113, #424): +53 code points whose NFC differs from themselves because Unicode never
    composes them (composition exclusions: Devanagari U+0958-U+095F, Bengali, Gurmukhi, Oriya, Hebrew U+FB1D-U+FB4E)
    and -6 Tibetan; every one of the 1,976 is in `NORM_GUARD` and is a `norm_gap` character (fail closed)."""
    for cp, bad, ok in R2_1_CASES.values():
        assert chr(cp) in bad
        assert norm(bad).split() != uc.sql_norm_model(bad).split(), bad
        assert norm(ok).split() == uc.sql_norm_model(ok).split() == ok.split(), ok
    cn = _cn_code_points()
    new = _two_way_model() - cn - _one_way_model()
    assert {cp for cp, _, _ in R2_1_CASES.values()} <= new
    assert len(new) == 1976
    guard = {ord(c) for c in uc.NORM_GUARD}
    assert not sorted(new - guard), "not guarded " + _fmt(sorted(new - guard))
    assert not [g for g in new if not uc.norm_gap(chr(g))], "not norm_gap"


@pytest.mark.parametrize("case", list(R2_1_CASES))
def test_418_norm_guard_holds_the_r2_1_examples(case):
    """Review round 2, R2-1 (#418) [safety]: `NORM_GUARD` holds U+00BD and U+338F (NFKD turns them into digits or
    letters, so Python glues the words while SQL splits) and U+0140, U+037A and U+FE70 (SQL keeps a letter and joins,
    Python splits)."""
    cp, _, _ = R2_1_CASES[case]
    assert chr(cp) in uc.NORM_GUARD, f"U+{cp:04X} {unicodedata.name(chr(cp), '?')} is not guarded"


def test_418_norm_guard_holds_the_two_way_definition_and_cn():
    """Review round 2, R2-1 (#418) [safety]: `NORM_GUARD` holds the two-way definition (a probe word "egg" or
    "noodle" is a word on exactly one side of Python `norm` and `sql_norm_model` for "egg" + c + "noodle") and every
    unassigned (Cn) code point (decision (b)), the 1,976 assigned code points round 1 left out among them (1,929
    before the NFC step of AC-11-113, #424). Since round
    2b (allow set) it holds more: the exact set is pinned by
    test_418_r2b_norm_guard_is_everything_outside_printable_ascii_and_the_allow_set."""
    want = _two_way_model() | _cn_code_points()
    got = {ord(c) for c in uc.NORM_GUARD}
    missing = sorted(want - got)
    assert not missing, "missing " + _fmt(missing)


def _guard_offenders(url: str) -> dict[str, set[str]]:
    """Test name -> the offending texts each guard test returns on `url`, from the compiled SQL dbt ran (the
    `compiled_code` of the last run_results.json)."""
    return {k: {row["offending_text"] for row in v} for k, v in _guard_rows(url).items()}


def _guard_rows(url: str) -> dict[str, list[dict]]:
    """Test name -> the rows (column name -> value) each guard test returns on `url`, from the compiled SQL dbt ran."""
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))["results"]
    out: dict[str, list[dict]] = {}
    with psycopg.connect(url, row_factory=dict_row) as c:
        for r in results:
            name = r["unique_id"].split(".")[2]
            if name in GUARD_TESTS.values():
                out[name] = list(c.execute(r["compiled_code"]).fetchall())
    return out


def _run_rows(admin: str, template: str, texts: list[str]) -> dict:
    """On one copy of the built database, put each of `texts` into its own row of each guarded column (one dish per
    text: its first published ingredient row, one draft ingredient row copied from it, and its hidden-risk text in
    every built table carrying it), then run `flavor-pipeline dbt test` once on the three guard tests. Returns the exit
    code, the test statuses and, per test, the offending texts (hidden-risk texts without their "may contain "
    prefix)."""
    name = _clone(admin, template, "g418r")
    url = with_dbname(admin, name)
    try:
        with psycopg.connect(url, autocommit=True) as conn:
            dishes = [r[0] for r in conn.execute(
                "select distinct dish_id from marts.dish_ingredients order by dish_id limit %s", (len(texts),))]
            assert len(dishes) == len(texts), f"the fixture catalog has only {len(dishes)} dishes with ingredients"
            tables = conn.execute(
                "select c.table_schema, c.table_name from information_schema.columns as c "
                "join information_schema.tables as t using (table_schema, table_name) "
                "where c.column_name = 'hidden_ingredient_risks' and t.table_type = 'BASE TABLE' "
                "and c.table_schema in ('staging', 'intermediate', 'marts')").fetchall()
            assert ("marts", "dim_dish") in tables
            for dish, text in zip(dishes, texts, strict=True):
                key = conn.execute("select tier, position from marts.dish_ingredients where dish_id = %s "
                                   "order by tier, position limit 1", (dish,)).fetchone()
                n = conn.execute(
                    "insert into intermediate.int_dish_ingredients_draft select * from marts.dish_ingredients "
                    "where (dish_id, tier, position) = (%s, %s, %s)", (dish, *key)).rowcount
                assert n == 1
                n = conn.execute("update intermediate.int_dish_ingredients_draft set ingredient = %s "
                                 "where (dish_id, tier, position) = (%s, %s, %s)", (text, dish, *key)).rowcount
                assert n >= 1
                n = conn.execute("update marts.dish_ingredients set ingredient = %s "
                                 "where (dish_id, tier, position) = (%s, %s, %s)", (text, dish, *key)).rowcount
                assert n == 1
                for schema, table in tables:
                    n = conn.execute(sql.SQL("update {}.{} set hidden_ingredient_risks = %s where dish_id = %s").format(
                        sql.Identifier(schema), sql.Identifier(table)), ("may contain " + text, dish)).rowcount
                    if (schema, table) == ("marts", "dim_dish"):
                        assert n == 1
        code = cli.main(["dbt", "--database-url", url, "test", "--select", *GUARD_TESTS.values()])
        statuses = _results()
        offenders = {k: {t.removeprefix("may contain ") for t in v} for k, v in _guard_offenders(url).items()}
        return {"test": code, "test_results": statuses, "offenders": offenders}
    finally:
        _drop(admin, name)


@pytest.fixture(scope="module")
def r2_1_runs(built) -> dict[str, dict]:
    """Two dbt test runs on copies of the one build: "mixed" holds the five R2-1 texts and their five plain-space
    controls (one row each per column), "controls" holds only the controls."""
    admin, template, _ = built
    bad = [b for _, b, _ in R2_1_CASES.values()]
    ok = [o for _, _, o in R2_1_CASES.values()]
    return {"mixed": _run_rows(admin, template, bad + ok), "controls": _run_rows(admin, template, ok)}


@pytest.mark.parametrize("column", list(GUARD_TESTS), ids=[f"{m}.{c}" for m, c in GUARD_TESTS])
@pytest.mark.parametrize("case", list(R2_1_CASES))
def test_418_guard_fails_on_each_r2_1_text(r2_1_runs, case, column):
    """Review round 2, R2-1 (#418) [safety]: `norm_guard_free` returns each of the five example texts as an offending
    row in each guarded column (the published and draft ingredient texts and `dim_dish.hidden_ingredient_risks`),
    so the test fails and the dbt run exits non-zero (error severity: `dbt build` and `publish` stop)."""
    _, bad, _ = R2_1_CASES[case]
    run = r2_1_runs["mixed"]
    test = GUARD_TESTS[column]
    assert bad in run["offenders"].get(test, set()), f"{bad!r} passed {test}"
    assert run["test_results"].get(test) == "fail"
    assert run["test"] != 0


@pytest.mark.parametrize("column", list(GUARD_TESTS), ids=[f"{m}.{c}" for m, c in GUARD_TESTS])
def test_418_guard_passes_the_r2_1_plain_space_controls(r2_1_runs, column):
    """Review round 2, R2-1 (#418), controls: the same words separated by a plain space are never offending rows
    (in the mixed run the guard returns exactly the five example texts), and a run holding only the controls passes
    all three guard tests."""
    test = GUARD_TESTS[column]
    bad = {b for _, b, _ in R2_1_CASES.values()}
    ok = {o for _, _, o in R2_1_CASES.values()}
    assert not (r2_1_runs["mixed"]["offenders"].get(test, set()) & ok)
    assert not r2_1_runs["controls"]["offenders"].get(test, {"<missing>"})
    assert r2_1_runs["controls"]["test_results"].get(test) == "pass"
    assert r2_1_runs["controls"]["test"] == 0
    assert bad.isdisjoint(ok)


# ------------------------------------------------------------------------------- review round 2b: the allow set

# Safety re-check round 2b (#418, coordinator default 2026-12-30): the two-way probe only saw characters between two
# letters (R2b-1: U+FF9E/U+FF9F next to a space or at either end) and only word breaks, not the letters of a word
# (R2b-2: 971 lookalikes such as ligatures, fullwidth and mathematical letters). The guard becomes an allow set.

LATIN_RANGES: tuple[tuple[int, int], ...] = ((0x00C0, 0x024F), (0x1E00, 0x1EFF))
# where X stands in the probe "egg": alone, at the end, at the start, between spaces, between letters
POSITIONS: tuple[str, ...] = ("{x}", "egg{x}", "{x}egg", "egg {x} egg", "egg{x}egg")
PRINTABLE_ASCII = frozenset(range(0x20, 0x7F))
HIDDEN_PREFIX = "may contain "  # what the guard runs put in front of each text in dim_dish.hidden_ingredient_risks

# letters found in live ingredient and hidden-risk texts: each must stay allowed, or a live text holding it is refused
LIVE_LETTERS = ("\u00ed\u00e8\u00ea\u1eaf\u00e9\u00e4\u0101\u00e2\u1ed1\u00e7\u00ee\u00e1\u00f9\u0219\u00f3\u00f1"
                "\u00f6\u1edb\u1edf\u1ea1\u0103\u01b0\u00f2\u1ea3\u1ecd\u1ea5")
# Latin letters whose NFD is not an ASCII letter plus marks: refused (fail closed) although both folds know them
FAIL_CLOSED_LETTERS = ("\u0111", "\u00df", "\u00e6", "\u00f8", "\u0142")
# characters of R2b-1 and R2b-2 (and the controls the allow set adds), each refused
R2B_REFUSED_CHARS: tuple[str, ...] = (
    "\uff9e", "\uff9f",  # R2b-1: halfwidth (semi-)voiced sound marks
    "\ufb02", "\ufb00", "\u0132", "\u01c4",  # R2b-2: ligatures
    "\uff57", "\uff10",  # fullwidth Latin letter and digit
    "\U0001d430",  # mathematical bold small w
    "\u249c", "\u2474",  # parenthesized letter and digit
    "\ufe60", "\uff06",  # small and fullwidth ampersand
    "\u00aa", "\u00ba",  # ordinal indicators
    "\t", "\n", "\r", "\x7f", "\x01",  # control characters: not printable ASCII
    "\u00a0",  # no-break space
    "\u00d7", "\u00f7",  # the two non-letters inside U+00C0-U+024F
    "\u0300",  # a combining mark on its own
    "\u6d77",  # CJK
)

# name -> text the guard must refuse in each guarded column
R2B_REFUSED: dict[str, str] = {
    # R2b-1: SQL keeps U+FF9E as a letter ("shrimp\uff9e paste"), Python's NFKD drops it ("shrimp paste")
    "r2b1-shrimp-ff9e-space": "shrimp\uff9e paste",
    "r2b1-ff9e-start": "\uff9eshrimp",
    "r2b1-egg-ff9f-space": "egg\uff9f noodles",
    # R2b-2: SQL keeps the lookalike, Python folds it to ASCII (SQL looser)
    "r2b2-fl-ligature": "plain \ufb02our",
    "r2b2-fullwidth-wheat": "\uff57\uff48\uff45\uff41\uff54 noodles",
    "r2b2-math-bold-w": "\U0001d430heat flour",
    # R2b-2: SQL drops it, Python folds it to letters or "and" (Python looser)
    "r2b2-parenthesized-a": "bean\u249ccurd",
    "r2b2-small-ampersand": "a \ufe60 b",
    "r2b2-fullwidth-ampersand": "fried bean\uff06curd",
    # coordinator 2026-12-30: Latin letters outside the NFD shape rule fail closed
    "latin-d-stroke": "\u0111\u1eadu ph\u1ee5",
    "latin-sharp-s": "wei\u00dfwurst",
    "latin-ae": "\u00e6bleskiver",
    "latin-o-stroke": "sm\u00f8rrebr\u00f8d",
    "latin-l-stroke": "\u0142oso\u015b",
    # CJK
    "cjk": "\u6d77\u9bae",
    "cjk-between": "wheat\u6d77flour",
    # control characters (tab and newline are not printable ASCII; none occurs in the local catalog export)
    "tab": "egg\tnoodles",
    "newline": "egg\nnoodles",
    # every text refused before round 2b stays refused
    "u-ff07": _text(GUARD_CHAR),
    "cn-15.1-letter": CN_BROKEN["cn-15.1-letter"],
    "nfd-combining-mark": EXTRA_BROKEN["combining-mark"],
    "not-nfc": EXTRA_BROKEN["not-nfc"],
    **{f"r2-1-{k}": bad for k, (_, bad, _) in R2_1_CASES.items()},
}
# name -> live-like text the guard must pass in each guarded column
R2B_PASS: dict[str, str] = {
    "jalapeno": "jalape\u00f1o and serrano",
    "gruyere": "gruy\u00e8re gratin",
    "pimenton": "piment\u00f3n",
    # Vietnamese with U+1EDB, U+01B0, U+1EAF and U+1EA1: "nuoc mam va lac rang"
    "vietnamese": "n\u01b0\u1edbc m\u1eafm v\u00e0 l\u1ea1c rang",
    "printable-ascii": "salt & pepper (50/50) ~ #1, 'chef's' \"best\"!",
    "ascii-words": "plain flour, wheat noodles, bean curd, shrimp paste",
}


def _latin_candidates() -> list[int]:
    return [g for a, b in LATIN_RANGES for g in range(a, b + 1)]


def _nfd_shape(c: str) -> bool:
    """NFD is exactly one ASCII letter followed only by combining marks."""
    d = unicodedata.normalize("NFD", c)
    return d[0] in string.ascii_letters and all(unicodedata.category(m).startswith("M") for m in d[1:])


def _py_outputs(c: str) -> list[str]:
    return [norm(p.format(x=c)) for p in POSITIONS]


def _agree(py: list[str], sq: list[str]) -> bool:
    """Same output in every position, and "X" alone folds to one and the same ASCII letter on both sides."""
    return py == sq and len(py[0]) == 1 and py[0] in string.ascii_lowercase


def _allowed_definition(sql_outputs) -> set[int]:
    """GUARD_ALLOWED_LATIN by its definition, with `sql_outputs(c)` giving SQL `lexicon_norm` of the five positions."""
    out = set()
    for g in _latin_candidates():
        c = chr(g)
        if unicodedata.category(c).startswith("L") and _nfd_shape(c) and _agree(_py_outputs(c), sql_outputs(c)):
            out.add(g)
    return out


def _model_outputs(c: str) -> list[str]:
    return [uc.sql_norm_model(p.format(x=c)) for p in POSITIONS]


@pytest.fixture(scope="module")
def allowed_model() -> set[int]:
    return _allowed_definition(_model_outputs)


def _first_refused(text: str, allowed: set[int]) -> tuple[int, int]:
    """(code point, 1-based position) of the first character that is neither printable ASCII nor allowed."""
    for i, c in enumerate(text):
        if ord(c) not in PRINTABLE_ASCII and ord(c) not in allowed:
            return ord(c), i + 1
    raise AssertionError(f"{text!r} holds no refused character")


def _allowed_got() -> set[int]:
    got = list(uc.GUARD_ALLOWED_LATIN)
    assert all(isinstance(c, str) and len(c) == 1 for c in got), "GUARD_ALLOWED_LATIN holds single characters"
    return {ord(c) for c in got}


# ---- Python: the definition


def test_418_r2b_premise_the_definition_holds_488_letters_and_the_texts_differ(allowed_model):
    """Review round 2b (#418): with today's fold table the definition holds 488 code points, and every R2b text gives
    a different output in Python `norm` and the SQL model (the hazard), while each pass text gives the same."""
    assert len(allowed_model) == 488, f"{len(allowed_model)} code points"
    for k in ("r2b1-shrimp-ff9e-space", "r2b1-ff9e-start", "r2b2-fl-ligature", "r2b2-fullwidth-wheat",
              "r2b2-parenthesized-a", "r2b2-small-ampersand"):
        t = R2B_REFUSED[k]
        assert norm(t) != uc.sql_norm_model(t), k
    for k, t in R2B_PASS.items():
        assert norm(t) == uc.sql_norm_model(t), k
    for t in R2B_REFUSED.values():
        _first_refused(t, allowed_model)


def test_418_r2b_guard_allowed_latin_is_its_definition(allowed_model):
    """Review round 2b (#418) [safety]: `GUARD_ALLOWED_LATIN` is exactly the code points of U+00C0-U+024F and
    U+1E00-U+1EFF that are letters, whose NFD is one ASCII letter followed only by combining marks, and on which Python
    `norm` and `sql_norm_model` give the same output for "X", "eggX", "Xegg", "egg X egg" and "eggXegg", "X" folding
    to the same one ASCII letter."""
    got = _allowed_got()
    missing, extra = sorted(allowed_model - got), sorted(got - allowed_model)
    assert not missing, "missing " + _fmt(missing)
    assert not extra, "extra " + _fmt(extra)


@pytest.mark.parametrize("letter", list(LIVE_LETTERS), ids=[f"U+{ord(c):04X}" for c in LIVE_LETTERS])
def test_418_r2b_live_letters_are_allowed(allowed_model, letter):
    """Review round 2b (#418): every Latin letter seen in live texts is in the allow set; an excluded one would make
    the guard refuse the live text holding it (and so stop the next publish)."""
    g = ord(letter)
    assert g in allowed_model, (f"U+{g:04X} is excluded by the definition (shape {_nfd_shape(letter)}, Python "
                                f"{_py_outputs(letter)}, SQL model {_model_outputs(letter)}): a live text holding "
                                f"it would be refused")
    assert g in _allowed_got(), f"U+{g:04X} is missing from GUARD_ALLOWED_LATIN: a live text holding it is refused"


@pytest.mark.parametrize("letter", FAIL_CLOSED_LETTERS, ids=[f"U+{ord(c):04X}" for c in FAIL_CLOSED_LETTERS])
def test_418_r2b_latin_letters_outside_the_nfd_shape_fail_closed(allowed_model, letter):
    """Coordinator 2026-12-30 (#418) [safety]: U+0111, U+00DF, U+00E6, U+00F8 and U+0142 are letters both folds map
    (to d, ss, ae, o, l), but their NFD is not an ASCII letter plus marks, so they are not allowed and are refused."""
    g = ord(letter)
    assert unicodedata.category(letter).startswith("L") and not _nfd_shape(letter)
    assert g not in allowed_model
    assert g not in _allowed_got()
    assert letter in uc.NORM_GUARD


@pytest.mark.parametrize("char", R2B_REFUSED_CHARS, ids=[f"U+{ord(c):04X}" for c in R2B_REFUSED_CHARS])
def test_418_r2b_characters_are_refused(char):
    """Review round 2b, R2b-1 and R2b-2 (#418) [safety]: the halfwidth sound marks, ligatures, fullwidth and
    mathematical letters, parenthesized letters, lookalike ampersands, ordinal indicators, control characters (tab and
    newline included), the no-break space, the two non-letters of U+00C0-U+00FF, a lone combining mark and CJK are in
    `NORM_GUARD`."""
    assert char in uc.NORM_GUARD, f"U+{ord(char):04X} {unicodedata.name(char, '?')} is not refused"
    assert char not in set(uc.GUARD_ALLOWED_LATIN)


def test_418_r2b_norm_guard_is_everything_outside_printable_ascii_and_the_allow_set(allowed_model):
    """Review round 2b (#418) [safety]: `NORM_GUARD` (the characters `norm_guard_free` refuses, and through
    test_418_sql_class_matches_python_on_every_code_point the SQL `norm_guard_class`) is every code point (1 to
    U+10FFFF, no surrogates) except printable ASCII U+0020-U+007E and the allow set."""
    want = set(_code_points()) - PRINTABLE_ASCII - allowed_model
    got = {ord(c) for c in uc.NORM_GUARD}
    missing, extra = sorted(want - got), sorted(got - want)
    assert not missing, "missing " + _fmt(missing)
    assert not extra, "extra " + _fmt(extra)


# ---- the real SQL


@pytest.fixture(scope="module")
def latin_sql(built, tmp_path_factory) -> dict[int, list[str]]:
    """Code point -> this database's SQL `lexicon_norm` of the five positions, for every Latin candidate (one compiled
    query)."""
    admin, template, _ = built
    url = with_dbname(admin, template)
    exprs = ["chr(x.g)", "'egg' || chr(x.g)", "chr(x.g) || 'egg'", "'egg ' || chr(x.g) || ' egg'",
             "'egg' || chr(x.g) || 'egg'"]
    cols = ", ".join("{{ lexicon_norm(\"" + e + "\") }}" for e in exprs)
    where = " or ".join(f"x.g between {a} and {b}" for a, b in LATIN_RANGES)
    inline = f"select x.g, {cols} from generate_series(1, 1114111) as x(g) where {where}"
    compiled = _dbt_compiled(url, inline, Path(tempfile.mkdtemp(dir=tmp_path_factory.getbasetemp())))
    with psycopg.connect(url) as c:
        rows = c.execute(compiled).fetchall()
    out = {r[0]: list(r[1:]) for r in rows}
    assert sorted(out) == _latin_candidates()
    return out


def test_418_r2b_every_allowed_letter_agrees_with_the_real_sql(latin_sql):
    """Review round 2b (#418) [safety]: for every member of `GUARD_ALLOWED_LATIN`, this database's SQL `lexicon_norm`
    gives the same output as Python `norm` in all five positions, and both fold "X" to the same one ASCII letter."""
    bad = [f"U+{g:04X} py {_py_outputs(chr(g))} sql {latin_sql[g]}" for g in sorted(_allowed_got())
           if not _agree(_py_outputs(chr(g)), latin_sql[g])]
    assert not bad, f"{len(bad)} members disagree: " + "; ".join(bad[:10])


def test_418_r2b_every_left_out_candidate_fails_the_definition_on_the_real_sql(latin_sql):
    """Review round 2b (#418): every code point of U+00C0-U+024F and U+1E00-U+1EFF left out of the allow set is not a
    letter, fails the NFD shape rule, or disagrees with this database's SQL somewhere (the set is complete)."""
    got = _allowed_got()
    real = _allowed_definition(lambda c: latin_sql[ord(c)])
    wrongly_out = sorted(real - got)
    assert not wrongly_out, _fmt(wrongly_out)
    assert got <= real


@pytest.mark.parametrize("letter", list(LIVE_LETTERS), ids=[f"U+{ord(c):04X}" for c in LIVE_LETTERS])
def test_418_r2b_live_letters_agree_with_the_real_sql(latin_sql, letter):
    """Review round 2b (#418): each live letter agrees with this database's SQL in all five positions; if one did
    not, the definition would exclude it and the guard would refuse the live text holding it."""
    g = ord(letter)
    assert _agree(_py_outputs(letter), latin_sql[g]), \
        (f"U+{g:04X}: Python {_py_outputs(letter)} vs SQL {latin_sql[g]}: it is excluded and a live text holding it "
         "would be refused")


# ---- the guard on the three columns


def _run_many(admin: str, template: str, texts: list[str]) -> dict:
    """On one copy of the built database, add one synthetic row per text to each guarded table (a copy of a fixture
    row with dish_id `fh418_NNN`; the hidden-risk text is HIDDEN_PREFIX + text), then run `flavor-pipeline dbt test`
    once on the three guard tests. Returns the exit code, the statuses, the rows each guard test returns and the
    dish id of each text."""
    name = _clone(admin, template, "g418b")
    url = with_dbname(admin, name)
    ids = {t: f"fh418_{i:03d}" for i, t in enumerate(texts)}
    assert len(ids) == len(texts), "texts must be distinct"
    try:
        with psycopg.connect(url, autocommit=True) as conn:
            conn.execute("create temp table t_ing as select * from marts.dish_ingredients "
                         "order by dish_id, tier, position limit 1")
            conn.execute("create temp table t_dim as select * from marts.dim_dish order by dish_id limit 1")
            for t, d in ids.items():
                conn.execute("update t_ing set dish_id = %s, ingredient = %s", (d, t))
                conn.execute("insert into marts.dish_ingredients select * from t_ing")
                conn.execute("insert into intermediate.int_dish_ingredients_draft select * from t_ing")
                conn.execute("update t_dim set dish_id = %s, hidden_ingredient_risks = %s", (d, HIDDEN_PREFIX + t))
                conn.execute("insert into marts.dim_dish select * from t_dim")
        code = cli.main(["dbt", "--database-url", url, "test", "--select", *GUARD_TESTS.values()])
        return {"test": code, "test_results": _results(), "rows": _guard_rows(url), "ids": ids}
    finally:
        _drop(admin, name)


@pytest.fixture(scope="module")
def r2b_runs(built) -> dict[str, dict]:
    """"mixed": every refused and every pass text; "pass": the pass texts only."""
    admin, template, _ = built
    return {"mixed": _run_many(admin, template, [*R2B_REFUSED.values(), *R2B_PASS.values()]),
            "pass": _run_many(admin, template, list(R2B_PASS.values()))}


def _stored(column: tuple[str, str], text: str) -> str:
    return HIDDEN_PREFIX + text if column[1] == "hidden_ingredient_risks" else text


@pytest.mark.parametrize("column", list(GUARD_TESTS), ids=[f"{m}.{c}" for m, c in GUARD_TESTS])
@pytest.mark.parametrize("case", list(R2B_REFUSED))
def test_418_r2b_guard_refuses_each_text(r2b_runs, case, column):
    """Review round 2b, R2b-1 and R2b-2 (#418) [safety]: `norm_guard_free` returns each refused text (R2b-1, R2b-2,
    the fail-closed Latin letters, CJK, tab, newline and every text refused before) as a failing row in each guarded
    column, so the test fails and the dbt run exits non-zero."""
    run = r2b_runs["mixed"]
    test = GUARD_TESTS[column]
    texts = {r.get("offending_text") for r in run["rows"].get(test, [])}
    assert _stored(column, R2B_REFUSED[case]) in texts, f"{R2B_REFUSED[case]!r} passed {test}"
    assert run["test_results"].get(test) == "fail"
    assert run["test"] != 0


@pytest.mark.parametrize("column", list(GUARD_TESTS), ids=[f"{m}.{c}" for m, c in GUARD_TESTS])
@pytest.mark.parametrize("case", list(R2B_REFUSED))
def test_418_r2b_failing_row_names_dish_field_code_point_and_position(r2b_runs, allowed_model, case, column):
    """Coordinator 2026-12-30 (#418): each failing row of `norm_guard_free` names the dish_id, the field (the column
    name), the first refused code point as `U+XXXX` (at least four upper-case hex digits) and its 1-based character
    position in the stored text; one row per refused table row."""
    run = r2b_runs["mixed"]
    test = GUARD_TESTS[column]
    stored = _stored(column, R2B_REFUSED[case])
    rows = [r for r in run["rows"].get(test, []) if r.get("offending_text") == stored]
    assert len(rows) == 1, f"{len(rows)} rows for {stored!r}"
    cp, pos = _first_refused(stored, allowed_model)
    r = rows[0]
    assert {k: r.get(k) for k in ("dish_id", "field", "code_point", "position")} == \
        {"dish_id": run["ids"][R2B_REFUSED[case]], "field": column[1], "code_point": f"U+{cp:04X}", "position": pos}


@pytest.mark.parametrize("column", list(GUARD_TESTS), ids=[f"{m}.{c}" for m, c in GUARD_TESTS])
def test_418_r2b_guard_passes_live_like_texts(r2b_runs, column):
    """Review round 2b (#418): live-like texts ("jalape\\u00f1o and serrano", "gruy\\u00e8re gratin",
    "piment\\u00f3n", Vietnamese with U+1EDB, U+01B0, U+1EA1, printable ASCII) are never failing rows, and a run holding
    only them passes all three guard tests."""
    test = GUARD_TESTS[column]
    mixed = {r.get("offending_text") for r in r2b_runs["mixed"]["rows"].get(test, [])}
    assert not mixed & {_stored(column, t) for t in R2B_PASS.values()}
    run = r2b_runs["pass"]
    assert run["rows"].get(test, ["<missing>"]) == []
    assert run["test_results"].get(test) == "pass"
    assert run["test"] == 0


def test_418_r2b_failed_publish_names_each_guard_failure_in_the_dq_report(broken):
    """Coordinator 2026-12-30 (#418): a publish refused by the guard writes the guard's failing rows into the
    data-quality report (`dq_report.json` in the staging folder, a step named `norm_guard_free` whose notes hold
    `failures`), each naming the dish_id, the field, the first refused code point and its 1-based position: here
    U+FF07 at position 5 of "chef\\uff07s pepper sauce" in both ingredient columns and at position 17 of the
    hidden-risk text."""
    path = broken["staging_dir"] / "dq_report.json"
    assert path.exists(), f"no data-quality report at {path}"
    report = json.loads(path.read_text(encoding="utf-8"))
    steps = [s for s in report.get("steps", []) if s.get("step") == "norm_guard_free"]
    assert len(steps) == 1, [s.get("step") for s in report.get("steps", [])]
    got = sorted((f.get("dish_id"), f.get("field"), f.get("code_point"), f.get("position"))
                 for f in steps[0]["notes"]["failures"])
    d = broken["dish"]
    assert got == sorted([(d, "ingredient", "U+FF07", 5), (d, "ingredient", "U+FF07", 5),
                          (d, "hidden_ingredient_risks", "U+FF07", 17)])
