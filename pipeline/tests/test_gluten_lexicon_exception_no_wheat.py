"""#387 (AC-11-84) [safety]: no gluten lexicon exception shields wheat.

The error-severity dbt test `assert_gluten_lexicon_exception_no_wheat` reads the `exception` rows of key `gluten` in
`raw.ingredient_lexicon` and the `term` rows of the wheat evidence seed (`seeds.wheat_evidence`, AC-11-80), and
returns one row per gluten exception that contains such a term as whole words with the plural endings (lexicon
matching rules 1 and 2). It passes on the seed build and fails when a fixture lexicon gains a gluten exception such
as `wheat free noodle`; `buckwheat flour` and `wheatgrass` contain no such occurrence and pass.

One throwaway database per test (`fh_test_*`): migrate, load the staging fixtures (which loads the lexicon file),
`dbt seed` the wheat evidence seed, then `dbt test` on the one test. The full `dbt build` of test_wheat_evidence.py
(test_clean_build_passes) also runs it on the seed build. The file-level check is in test_lexicon.py.
"""

from __future__ import annotations

import json

import psycopg
import pytest
from conftest import STAGING_FIXTURES

from flavor_pipeline.dbt import DBT_DIR, run_dbt, target_dir
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

TEST = "assert_gluten_lexicon_exception_no_wheat"
SEED = "wheat_evidence"


def _results() -> dict[str, dict]:
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"]: r for r in results["results"]}


def _by_name(name: str) -> dict | None:
    return next((r for uid, r in _results().items() if uid.split(".")[-1] == name), None)


def _test_file():
    files = sorted((DBT_DIR / "tests").rglob(f"{TEST}.sql"))
    assert len(files) == 1, f"expected one dbt test {TEST}.sql under pipeline/dbt/tests (AC-11-84), found {files}"
    return files[0]


def _offending(url: str) -> list[tuple]:
    """Run the compiled SQL of the dbt test: its rows (one per offending exception)."""
    compiled = next((target_dir() / "compiled").rglob(f"{TEST}.sql"), None)
    assert compiled is not None, f"no compiled SQL for {TEST}"
    with psycopg.connect(url) as c:
        return c.execute(compiled.read_text(encoding="utf-8")).fetchall()


@pytest.fixture
def lexdb(test_db):
    """A database with the lexicon file loaded into raw.ingredient_lexicon and the wheat evidence seed built."""
    migrate(test_db)
    load(test_db, STAGING_FIXTURES)
    assert run_dbt(["seed", "--select", SEED], test_db) == 0, "dbt seed wheat_evidence failed"
    return test_db


def _add_gluten_exceptions(url: str, *phrases: str) -> None:
    with psycopg.connect(url, autocommit=True) as c:
        for p in phrases:
            c.execute("insert into raw.ingredient_lexicon (lexicon_version, kind, key, term, source) "
                      "select min(lexicon_version), 'exception', 'gluten', %s, 'synthetic test row (AC-11-84)' "
                      "from raw.ingredient_lexicon on conflict do nothing", (p,))


def test_dbt_test_exists_with_error_severity():
    """AC-11-84: an error-severity singular dbt test `assert_gluten_lexicon_exception_no_wheat`, so the build and the
    publish stop on it (AC-11-08)."""
    text = _test_file().read_text(encoding="utf-8")
    assert "severity='error'" in text.replace('"', "'").replace(" ", ""), "the test must be error severity"
    assert "ref('wheat_evidence')" in text.replace('"', "'").replace(" ", ""), "it reads the wheat evidence seed"
    assert "ingredient_lexicon" in text


def test_passes_on_the_seed_build(lexdb):
    """AC-11-84: today's lexicon passes (none of its gluten exceptions contains the word `wheat`)."""
    _test_file()
    code = run_dbt(["test", "--select", TEST], lexdb)
    assert (_by_name(TEST) or {}).get("status") == "pass", _by_name(TEST)
    assert code == 0


@pytest.mark.parametrize("phrase", ["wheat free noodle", "wheat starch noodle", "puffed wheats"])
def test_fails_on_a_fixture_lexicon_with_a_wheat_exception(lexdb, phrase):
    """AC-11-84 [safety]: a fixture lexicon with an added gluten exception that contains `wheat` (as a whole word,
    plural endings included) fails the test with one row for that exception."""
    _test_file()
    _add_gluten_exceptions(lexdb, phrase)
    code = run_dbt(["test", "--select", TEST], lexdb)
    assert (_by_name(TEST) or {}).get("status") == "fail", _by_name(TEST)
    assert code != 0
    rows = _offending(lexdb)
    assert len(rows) == 1 and phrase in rows[0], rows


def test_one_row_per_offending_exception(lexdb):
    """AC-11-84: one row per offending exception."""
    _test_file()
    _add_gluten_exceptions(lexdb, "wheat free noodle", "wheat starch noodle", "buckwheat noodle")
    run_dbt(["test", "--select", TEST], lexdb)
    rows = _offending(lexdb)
    assert sorted(next(v for v in r if v in ("wheat free noodle", "wheat starch noodle")) for r in rows) == [
        "wheat free noodle", "wheat starch noodle"], rows


@pytest.mark.parametrize("phrase", ["buckwheat flour", "wheatgrass"])
def test_passes_with_an_exception_that_only_contains_wheat_inside_a_word(lexdb, phrase):
    """AC-11-84: `buckwheat flour` and `wheatgrass` contain no whole-word occurrence of `wheat` and are allowed."""
    _test_file()
    _add_gluten_exceptions(lexdb, phrase)
    code = run_dbt(["test", "--select", TEST], lexdb)
    assert (_by_name(TEST) or {}).get("status") == "pass", _by_name(TEST)
    assert code == 0


def test_reads_the_seed_terms_not_a_fixed_word(lexdb):
    """AC-11-84: the dbt test reads the `term` rows of the wheat evidence seed, so a second seed term is checked with
    no change to the test (here an invented term `zorbgrain`)."""
    _test_file()
    _add_gluten_exceptions(lexdb, "zorbgrain free noodle")
    assert run_dbt(["test", "--select", TEST], lexdb) == 0, "control: zorbgrain is not a seed term yet"
    with psycopg.connect(lexdb, autocommit=True) as c:
        c.execute("insert into seeds.wheat_evidence (kind, phrase, note) values ('term', 'zorbgrain', 'synthetic')")
    assert run_dbt(["test", "--select", TEST], lexdb) != 0
    assert (_by_name(TEST) or {}).get("status") == "fail", _by_name(TEST)
