"""#387 (AC-11-84 Seed rows and Tests, AC-11-80 counts) [safety]: adding the 21 lexicon gluten exceptions that
contain `flour` or `couscous` to the wheat evidence seed changes nothing the build derives.

AC-11-84: "Every dietary status (catalog and draft rows) is identical before and after this change on the pipeline
fixtures and on the seed catalog, and the exception union the build uses (seed exceptions plus lexicon gluten
exceptions) has exactly the same members before and after (an assertion on the normalised set)."

"Before" is the seed without the 21 rows, "after" the seed with them. Both states are made from the committed seed
file on a throwaway database (`fh_test_*`) by deleting or inserting the 21 rows in `seeds.wheat_evidence` and
re-running the dbt models between the seed and `int_dietary_derived` / `int_dietary_derived_draft`, so the test
does not depend on which state the committed file is in. Two scenarios: the evidence fixture scenario of
test_wheat_evidence.py (staging fixtures, its catalog cases with the gluten-free flours and its pending drafts) and
the published seed catalog (as test_dietary_derived.py builds it). The file-level checks need no database.
"""

from __future__ import annotations

import csv
import os
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_relabel_catalog_safety import _admin_url, _relabel
from test_wheat_evidence import (
    EXCEPTIONS_84,
    LEXICON_FILE,
    SEED_FILE,
    _edit_dishes,
    _edit_sources,
    insert_catalog_cases,
)

from flavor_pipeline import cli
from flavor_pipeline import lexicon as lx
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate
from flavor_pipeline.normalize import norm

FIXTURES = Path(__file__).parent / "fixtures"  # raw external sources, as in test_dietary_derived.py
MODELS = ("int_dietary_derived", "int_dietary_derived_draft")


# ---------------------------------------------------------------- no database


def _seed_exceptions() -> set[str]:
    with SEED_FILE.open(newline="", encoding="utf-8") as f:
        return {r["phrase"] for r in csv.DictReader(f) if r["kind"] == "exception"}


def _lexicon_gluten_exceptions() -> set[str]:
    return set(lx.load_lexicon(LEXICON_FILE)["rules"]["gluten"]["exceptions"])


def _union(seed_exceptions: set[str]) -> set[str]:
    """The exception union the build uses (macro in composition.sql: seed `exception` rows union the lexicon's
    gluten exceptions), as a normalised set."""
    return {norm(p) for p in seed_exceptions | _lexicon_gluten_exceptions()}


def test_the_21_rows_are_the_lexicon_gluten_exceptions_with_flour_or_couscous():
    """AC-11-84 Seed rows: the 21 listed phrases are exactly the lexicon gluten exceptions that contain `flour` or
    `couscous` (so adding them adds no new member to the union)."""
    assert len(EXCEPTIONS_84) == 21
    found = {e for e in _lexicon_gluten_exceptions() if lx._found(norm(e), ["flour", "couscous"], [])}
    assert found == EXCEPTIONS_84


def test_the_committed_seed_holds_the_21_rows():
    """AC-11-84 Seed rows: each of the 21 is a seed row of kind `exception`."""
    assert sorted(EXCEPTIONS_84 - _seed_exceptions()) == []


def test_exception_union_has_the_same_members_before_and_after_in_the_files():
    """AC-11-84 Tests: the normalised exception union is the same set with and without the 21 seed rows."""
    current = _seed_exceptions()
    before, after = _union(current - EXCEPTIONS_84), _union(current | EXCEPTIONS_84)
    assert before == after
    assert after >= EXCEPTIONS_84


# ---------------------------------------------------------------- database scenarios


def _admin_or_skip() -> str:
    from flavor_pipeline.database import with_dbname

    admin = _admin_url()
    if not admin:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    return with_dbname(admin, "postgres")


def _build_fixtures(url: str, tmp) -> None:
    """The evidence fixture scenario of test_wheat_evidence.py: staging fixtures, catalog cases, pending drafts."""
    migrate(url)
    load(url, STAGING_FIXTURES)
    insert_catalog_cases(url)
    _relabel().load_relabel(url, *make_relabel_delivery(tmp, edit_dishes=_edit_dishes, edit_sources=_edit_sources))


def _build_seed_catalog(url: str, tmp) -> None:
    """The published seed catalog (config default) with the external sources from raw fixtures, as in CI."""
    staging = tmp / "seed-staging"
    assert cli.main(["stage", "--external-dir", str(FIXTURES), "--staging-dir", str(staging)]) == 0
    assert cli.main(["migrate", "--database-url", url]) == 0
    assert cli.main(["load", "--database-url", url, "--staging-dir", str(staging)]) == 0


@pytest.fixture(scope="module", params=["fixtures", "seed_catalog"])
def scenario(request, tmp_path_factory):
    """(name, url): a throwaway database with the scenario loaded, the seeds built and the dietary models run."""
    from flavor_pipeline.database import with_dbname

    admin = _admin_or_skip()
    name = f"fh_test_{uuid.uuid4().hex[:8]}_ac84"
    try:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    url = with_dbname(admin, name)
    try:
        tmp = tmp_path_factory.mktemp(f"ac84-{request.param}")
        (_build_fixtures if request.param == "fixtures" else _build_seed_catalog)(url, tmp)
        assert run_dbt(["seed"], url) == 0
        assert run_dbt(["run", "--select", *(f"+{m}" for m in MODELS)], url) == 0
        yield request.param, url
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _set_state(url: str, with_rows: bool) -> None:
    """Insert (after) or delete (before) the 21 seed rows, then re-run the models between the seed and the two
    dietary models."""
    with psycopg.connect(url, autocommit=True) as c:
        if with_rows:
            for p in sorted(EXCEPTIONS_84):
                c.execute("insert into seeds.wheat_evidence (kind, phrase, note) select 'exception', %s, "
                          "'AC-11-84 seed row (test)' where not exists (select 1 from seeds.wheat_evidence "
                          "where kind = 'exception' and phrase = %s)", (p, p))
        else:
            c.execute("delete from seeds.wheat_evidence where kind = 'exception' and phrase = any(%s)",
                      (sorted(EXCEPTIONS_84),))
        n = c.execute("select count(*)::int from seeds.wheat_evidence where kind = 'exception' and phrase = any(%s)",
                      (sorted(EXCEPTIONS_84),)).fetchone()[0]
    assert n == (21 if with_rows else 0)
    assert run_dbt(["run", "--select", *(f"wheat_evidence+,+{m}" for m in MODELS)], url) == 0


def _statuses(url: str) -> dict[str, dict[tuple[str, str], tuple]]:
    """Every catalog and draft dietary row: (dish_id, rule) -> (status, source, derived_from)."""
    out = {}
    with psycopg.connect(url) as c:
        for m in MODELS:
            out[m] = {(d, r): (s, src, df) for d, r, s, src, df in c.execute(
                sql.SQL("select dish_id, rule, status::text, source, derived_from from intermediate.{}").format(
                    sql.Identifier(m))).fetchall()}
    return out


def _db_union(url: str) -> set[str]:
    with psycopg.connect(url) as c:
        rows = c.execute("select phrase from seeds.wheat_evidence where kind = 'exception' union "
                         "select term from raw.ingredient_lexicon where key = 'gluten' and kind = 'exception'"
                         ).fetchall()
    return {norm(p) for (p,) in rows}


def test_every_dietary_status_is_identical_before_and_after_the_21_seed_rows(scenario):
    """AC-11-84 Tests [safety]: every catalog and draft dietary row (status, source, derived_from) is identical with
    and without the 21 seed rows, on the pipeline fixtures and on the seed catalog."""
    name, url = scenario
    _set_state(url, with_rows=False)
    before = _statuses(url)
    _set_state(url, with_rows=True)
    after = _statuses(url)
    assert before["int_dietary_derived"], f"{name}: no catalog dietary rows"
    if name == "fixtures":
        assert before["int_dietary_derived_draft"], "fixtures: no draft dietary rows"
    for m in MODELS:
        changed = sorted(k for k in before[m].keys() | after[m].keys() if before[m].get(k) != after[m].get(k))
        assert changed == [], f"{name} {m}: {len(changed)} rows differ, first {changed[:10]}"


def test_exception_union_has_the_same_members_before_and_after_in_the_database(scenario):
    """AC-11-84 Tests: the exception union the build uses (seed `exception` rows union the lexicon's gluten
    exceptions, normalised) has exactly the same members with and without the 21 seed rows."""
    name, url = scenario
    _set_state(url, with_rows=False)
    before = _db_union(url)
    _set_state(url, with_rows=True)
    after = _db_union(url)
    assert before == after, f"{name}: only before {sorted(before - after)}, only after {sorted(after - before)}"
    assert {norm(p) for p in EXCEPTIONS_84} <= after
