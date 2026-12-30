"""#387 (AC-11-84, rewritten 2026-12-29) [safety]: a gluten lexicon exception that contains a gluten evidence term
must also be a seed exception.

The error-severity dbt test `assert_gluten_lexicon_exception_no_wheat` reads the `exception` rows of key `gluten` in
`raw.ingredient_lexicon` and the `term` and `exception` rows of the seed `wheat_evidence` (AC-11-80), and returns one
row per gluten exception that contains a seed `term` as whole words with the plural endings (lexicon matching rules 1
and 2) and is not, as the same exact text, a seed `exception` row. It passes on today's lexicon and seed, fails on a
fixture lexicon with an added gluten exception `wheat starch noodle` (or `wheat free noodle`) that is not a seed row,
and fails when `buckwheat flour` is removed from the seed copy. Since #399 (AC-11-84 rewritten) it also reads the
seed's `sauce_term` rows (`soy`, `soya`): `soy glaze`, `soya sauce`, `soy noodle` and `wheaten starch` fail unless
they are seed rows, removing `soy flour` from the seed copy fails, and `soybean paste` passes.

One throwaway database per test (`fh_test_*`): migrate, load the staging fixtures (which loads the lexicon file),
`dbt seed` the wheat evidence seed, then `dbt test` on the one test. The full `dbt build` of test_wheat_evidence.py
(test_clean_build_passes) also runs it on the seed build. The file-level check is in test_lexicon.py.
"""

from __future__ import annotations

import json
import time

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


def _offending(url: str, timeout: str | None = None) -> list[tuple]:
    """Run the compiled SQL of the dbt test: its rows (one per offending exception)."""
    compiled = next((target_dir() / "compiled").rglob(f"{TEST}.sql"), None)
    assert compiled is not None, f"no compiled SQL for {TEST}"
    with psycopg.connect(url) as c:
        if timeout:
            c.execute(f"set statement_timeout = '{timeout}'")
        return c.execute(compiled.read_text(encoding="utf-8")).fetchall()


def _exceptions_of(rows: list[tuple]) -> list[str]:
    """The offending exception of each row (the first column)."""
    return sorted(r[0] for r in rows)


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


def _add_seed_rows(url: str, kind: str, *phrases: str) -> None:
    with psycopg.connect(url, autocommit=True) as c:
        for p in phrases:
            c.execute("insert into seeds.wheat_evidence (kind, phrase, note) values (%s, %s, 'synthetic')",
                      (kind, p))


def _run(url: str) -> tuple[int, str | None]:
    code = run_dbt(["test", "--select", TEST], url)
    return code, (_by_name(TEST) or {}).get("status")


def test_dbt_test_exists_with_error_severity():
    """AC-11-84: an error-severity singular dbt test `assert_gluten_lexicon_exception_no_wheat`, so the build and the
    publish stop on it (AC-11-08)."""
    text = _test_file().read_text(encoding="utf-8")
    assert "severity='error'" in text.replace('"', "'").replace(" ", ""), "the test must be error severity"
    assert "ref('wheat_evidence')" in text.replace('"', "'").replace(" ", ""), "it reads the wheat evidence seed"
    assert "ingredient_lexicon" in text


def test_passes_on_the_seed_build(lexdb):
    """AC-11-84 Tests: today's lexicon and seed pass (every gluten exception with an evidence term, the 21 flour and
    couscous ones, is a seed `exception` row)."""
    _test_file()
    code, status = _run(lexdb)
    assert status == "pass", (_by_name(TEST), _offending(lexdb))
    assert code == 0


def test_runs_fast_on_the_seed_build(lexdb):
    """AC-11-84: the test SQL runs well under 10 s on the seed build with statement_timeout 2min."""
    _test_file()
    run_dbt(["test", "--select", TEST], lexdb)  # compiles the SQL
    start = time.monotonic()
    _offending(lexdb, timeout="2min")
    assert time.monotonic() - start < 10


@pytest.mark.parametrize("phrase", ["wheat starch noodle", "wheat free noodle", "puffed wheats", "barley noodle",
                                    "semolina free pasta"])
def test_fails_on_a_fixture_lexicon_with_an_unlisted_evidence_exception(lexdb, phrase):
    """AC-11-84 [safety]: a fixture lexicon with an added gluten exception that contains a seed `term` (whole word,
    plural endings included) and is not a seed `exception` row fails the test with one row for that exception.
    `wheat free noodle` fails although `wheat free` is a seed exception: only the exact text counts."""
    _test_file()
    _add_gluten_exceptions(lexdb, phrase)
    code, status = _run(lexdb)
    assert status == "fail", _by_name(TEST)
    assert code != 0
    assert _exceptions_of(_offending(lexdb)) == [phrase]


def test_passes_when_the_exception_is_a_seed_exception_row(lexdb):
    """AC-11-84: the same `wheat starch noodle` exception passes once it is, as the same exact text, a seed
    `exception` row (a deliberate, visible shield)."""
    _test_file()
    _add_gluten_exceptions(lexdb, "wheat starch noodle")
    _add_seed_rows(lexdb, "exception", "wheat starch noodle")
    code, status = _run(lexdb)
    assert status == "pass", (_by_name(TEST), _offending(lexdb))
    assert code == 0


def test_a_seed_term_row_does_not_cover_an_exception(lexdb):
    """AC-11-84: only a seed row of kind `exception` covers a lexicon exception, not one of another kind."""
    _test_file()
    _add_gluten_exceptions(lexdb, "wheat starch noodle")
    _add_seed_rows(lexdb, "sauce_context", "wheat starch noodle")
    code, status = _run(lexdb)
    assert status == "fail", _by_name(TEST)
    assert code != 0
    assert _exceptions_of(_offending(lexdb)) == ["wheat starch noodle"]


def test_fails_when_buckwheat_flour_is_removed_from_the_seed_copy(lexdb):
    """AC-11-84 Tests [safety]: removing the seed row `buckwheat flour` fails the test with one row, `buckwheat flour`
    (it contains the term `flour` and is a lexicon gluten exception)."""
    _test_file()
    with psycopg.connect(lexdb, autocommit=True) as c:
        removed = c.execute("delete from seeds.wheat_evidence where kind = 'exception' and phrase = 'buckwheat flour'"
                            ).rowcount
    assert removed == 1, "`buckwheat flour` must be a seed exception row (AC-11-84 Seed rows)"
    code, status = _run(lexdb)
    assert status == "fail", _by_name(TEST)
    assert code != 0
    assert _exceptions_of(_offending(lexdb)) == ["buckwheat flour"]


def test_one_row_per_offending_exception(lexdb):
    """AC-11-84: one row per offending exception."""
    _test_file()
    _add_gluten_exceptions(lexdb, "wheat free noodle", "wheat starch noodle", "buckwheat noodle")
    run_dbt(["test", "--select", TEST], lexdb)
    assert _exceptions_of(_offending(lexdb)) == ["wheat free noodle", "wheat starch noodle"]


@pytest.mark.parametrize("phrase", ["wheatgrass", "taro noodle", "soybean paste"])
def test_passes_with_an_exception_that_has_no_evidence_term(lexdb, phrase):
    """AC-11-84: an exception with no seed `term` or `sauce_term` as a whole word passes without a seed row (`wheat`
    inside `wheatgrass` is not the word; the one word `soybean` is not the sauce term `soy`, #399). Before #399 this
    list held `soy noodle`; since AC-11-84 covers sauce terms it is refused (test below)."""
    _test_file()
    _add_gluten_exceptions(lexdb, phrase)
    code, status = _run(lexdb)
    assert status == "pass", (_by_name(TEST), _offending(lexdb))
    assert code == 0


# ---------------------------------------------------------------- #399: sauce terms and `wheaten` (AC-11-84, AC-11-93)


@pytest.mark.parametrize("phrase", ["soy glaze", "soya sauce", "soy noodle", "wheaten starch"])
def test_fails_on_a_fixture_lexicon_with_an_unlisted_sauce_term_or_wheaten_exception(lexdb, phrase):
    """AC-11-84 Tests (#399) [safety]: a fixture lexicon with an added gluten exception that contains a `sauce_term`
    (`soy`, `soya`) or the `wheaten` term of AC-11-93, and is not a seed `exception` row, fails the test with one row
    for that exception. `soy glaze` would hide a soy-sauce match from the evidence of AC-11-81 and the warn test of
    AC-11-85; `wheaten starch` is covered like every other `term` once `wheaten` is a seed term."""
    _test_file()
    _add_gluten_exceptions(lexdb, phrase)
    code, status = _run(lexdb)
    assert status == "fail", (phrase, _by_name(TEST))
    assert code != 0
    assert _exceptions_of(_offending(lexdb)) == [phrase]


def test_fails_when_soy_flour_is_removed_from_the_seed_copy(lexdb):
    """AC-11-84 Tests (#399) [safety]: removing the seed row `soy flour` fails the test with one row, `soy flour` (it
    shields the sauce term `soy`, and the term `flour`, without a seed row)."""
    _test_file()
    with psycopg.connect(lexdb, autocommit=True) as c:
        removed = c.execute("delete from seeds.wheat_evidence where kind = 'exception' and phrase = 'soy flour'"
                            ).rowcount
    assert removed == 1, "`soy flour` must be a seed exception row (AC-11-84 Seed rows)"
    code, status = _run(lexdb)
    assert status == "fail", _by_name(TEST)
    assert code != 0
    assert _exceptions_of(_offending(lexdb)) == ["soy flour"]


def test_reads_the_seed_terms_not_a_fixed_word(lexdb):
    """AC-11-84: the dbt test reads the `term` rows of the wheat evidence seed, so a new seed term is checked with
    no change to the test (here an invented term `zorbgrain`)."""
    _test_file()
    _add_gluten_exceptions(lexdb, "zorbgrain free noodle")
    assert _offending_or_none(lexdb) == [], "control: zorbgrain is not a seed term yet"
    _add_seed_rows(lexdb, "term", "zorbgrain")
    code, status = _run(lexdb)
    assert status == "fail", _by_name(TEST)
    assert code != 0
    assert "zorbgrain free noodle" in _exceptions_of(_offending(lexdb))


def _offending_or_none(url: str) -> list[str]:
    """The offending exceptions other than those of the committed seed (the control step of the test above)."""
    run_dbt(["test", "--select", TEST], url)
    return [e for e in _exceptions_of(_offending(url)) if "zorbgrain" in e]
