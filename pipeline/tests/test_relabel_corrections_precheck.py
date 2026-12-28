"""#355 (AC-11-60 Owner gates [stop]): the user-row pre-check works on the reviewed live path.

The live step runs `flavor-pipeline all` (migrate -> load -> dbt build -> publish in one go). So the pre-check must:
- read the dish ids a correction merges away from the corrections seed file (`load_corrections()`), not from
  `raw.relabel_corrections`: it then answers before the migration (the table does not exist) and before the load
  (the table is empty), instead of raising or giving a false "clean";
- count a dish id inside `public.today_sessions.picks` (jsonb, `[{"slot","segment","dish_id","tag"}]`,
  supabase/migrations/20261218160000_user_activity_tables.sql);
- run inside `flavor-pipeline all`: when any user row names a removed dish id, `all` exits non-zero with a message
  naming the table and the count, and the app catalog tables stay exactly as they were (nothing is published);
  on a clean database `all` publishes as before.

Contract assumed by these tests (see .agent-handoff/355/tests.md):
- `flavor_pipeline.relabel_corrections.removed_dish_user_rows(url) -> dict[str, int]` takes its removed ids from
  `load_corrections()` (default `CORRECTIONS_PATH`, the versioned seed file);
- `flavor-pipeline all` calls it (looked up on the module at call time) before `publish`; a non-empty result stops
  the run with a non-zero exit before anything is published.

Synthetic rows only; the removed dish id comes from the real seed file (EA-CN-003/overseas).
"""

import os
import shutil
import uuid
from pathlib import Path

import psycopg
import pytest
from psycopg import sql

from flavor_pipeline import cli
from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import MIGRATIONS_DIR, migrate

HERE = Path(__file__).parent
STAGING_FIXTURES = HERE / "fixtures" / "staging"
CORRECTIONS_MIGRATION = "20261228100000"
REMOVED = "EA-CN-003/overseas"
OTHER = "T-PRE/other"


def _admin_or_skip() -> str:
    from flavor_pipeline.database import resolve_database_url, with_dbname

    admin = os.environ.get("FH_TEST_DATABASE_URL")
    if not admin:
        try:
            admin = resolve_database_url()
        except LookupError:
            admin = None
    if not admin:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    return with_dbname(admin, "postgres")


def _new_db(admin: str, suffix: str, template: str | None = None) -> tuple[str, str]:
    from flavor_pipeline.database import with_dbname

    name = f"fh_test_{uuid.uuid4().hex[:8]}_{suffix}"
    try:
        with psycopg.connect(admin, autocommit=True) as c:
            if template:
                c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name),
                                                                          sql.Identifier(template)))
            else:
                c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    return name, with_dbname(admin, name)


def _drop(admin: str, name: str) -> None:
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _rows(url: str, query, params=()) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(query, params).fetchall()


def _precheck():
    from flavor_pipeline import relabel_corrections

    return relabel_corrections.removed_dish_user_rows


def _user(c: psycopg.Connection) -> str:
    uid = str(uuid.uuid4())
    c.execute("insert into auth.users (id) values (%s)", (uid,))
    return uid


def _swipe_naming(url: str, dish_id: str) -> None:
    """One swipe answer naming `dish_id`; its batch lists another dish only, so only swipe_actions names it."""
    with psycopg.connect(url, autocommit=True) as c:
        uid = _user(c)
        batch = c.execute("insert into public.swipe_batches (user_id, dish_ids) values (%s, %s) returning id",
                          (uid, [OTHER])).fetchone()[0]  # type: ignore[index]
        c.execute("insert into public.swipe_actions (user_id, batch_id, position, dish_id, action, input) "
                  "values (%s, %s, 1, %s, 'would_order', 'button')", (uid, batch, dish_id))


def _table_exists(url: str, qualified: str) -> bool:
    return _rows(url, "select to_regclass(%s) is not null", (qualified,)) == [(True,)]


# ------------------------------------------------------------------------------- the seed file is the source


def test_the_seed_file_merges_away_ea_cn_003_overseas():
    """AC-11-60: the removed id these tests use is the one the versioned corrections file merges away."""
    from flavor_pipeline.relabel_corrections import load_corrections

    assert REMOVED in {c.dish_id for c in load_corrections() if c.merged_into}


@pytest.fixture
def premigration(tmp_path):
    """A database with every migration before the corrections migration: raw.relabel_corrections does not exist."""
    admin = _admin_or_skip()
    folder = tmp_path / "migrations"
    folder.mkdir()
    for p in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if p.name[:14] < CORRECTIONS_MIGRATION:
            shutil.copy(p, folder / p.name)
    name, url = _new_db(admin, "pre355")
    try:
        migrate(url, folder)
        yield url
    finally:
        _drop(admin, name)


def test_precheck_counts_a_user_row_before_the_corrections_migration(premigration):
    """AC-11-60 Owner gates: before the migration the pre-check still finds the swipe answer naming the removed
    dish (it reads the seed file), instead of failing on the missing raw.relabel_corrections table."""
    assert not _table_exists(premigration, "raw.relabel_corrections")
    _swipe_naming(premigration, REMOVED)
    assert _precheck()(premigration) == {"public.swipe_actions": 1}
    assert _rows(premigration, "select count(*) from public.swipe_actions") == [(1,)]  # read-only


def test_precheck_counts_a_user_row_after_the_migration_but_before_the_load(premigration):
    """AC-11-60 Owner gates: after the migration raw.relabel_corrections exists but is empty (no load yet); the
    pre-check must not read that as "clean"."""
    _swipe_naming(premigration, REMOVED)
    migrate(premigration)
    assert _table_exists(premigration, "raw.relabel_corrections")
    assert _rows(premigration, "select count(*) from raw.relabel_corrections") == [(0,)]
    assert _precheck()(premigration) == {"public.swipe_actions": 1}


def test_precheck_counts_a_today_pick_naming_a_removed_dish(premigration):
    """AC-11-60 Owner gates ("every public table with a dish id"): a Today session whose picks (jsonb) name the
    removed dish counts once for public.today_sessions; a session whose picks name other dishes does not."""
    with psycopg.connect(premigration, autocommit=True) as c:
        uid = _user(c)
        for dish in (REMOVED, OTHER):
            picks = (f'[{{"slot": 1, "segment": "cook", "dish_id": "{OTHER}", "tag": null}}, '
                     f'{{"slot": 2, "segment": "eat_out", "dish_id": "{dish}", "tag": "new_for_you"}}]')
            c.execute("insert into public.today_sessions (user_id, hunger, mode, picks) "
                      "values (%s, 'hungry', 'cook', %s::jsonb)", (uid, picks))
    assert _precheck()(premigration) == {"public.today_sessions": 1}


def test_precheck_reports_nothing_on_a_clean_premigration_database(premigration):
    """AC-11-60: no user row names a removed dish id, so the pre-check reports nothing (and does not raise)."""
    _swipe_naming(premigration, OTHER)
    assert _precheck()(premigration) == {}


# ------------------------------------------------------------------------------- `flavor-pipeline all` stops


@pytest.fixture(scope="module")
def published():
    """(admin, name) of a database with every migration and the fixture catalog built and published."""
    admin = _admin_or_skip()
    name, url = _new_db(admin, "all355")
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        assert run_dbt(["build", *pub.GATE_SELECT], url) == 0, "dbt build failed on the fixture catalog"
        pub.publish(url, gates_exit_code=0)
        yield admin, name
    finally:
        _drop(admin, name)


@pytest.fixture
def copy(published):
    admin, template = published
    name, url = _new_db(admin, "all355c", template=template)
    try:
        yield url
    finally:
        _drop(admin, name)


@pytest.fixture
def run_all(monkeypatch, tmp_path):
    """Run `flavor-pipeline all` on a database whose marts are already built: fetch + stage, `dbt build` and the
    reports are replaced (no network, no rebuild); migrate, load, the pre-check and publish are real. Returns
    (exit code, stdout + stderr, number of publish calls)."""
    calls: list[str] = []
    monkeypatch.setattr(cli, "_stage", lambda cfg, args, skip_fetch: True)
    monkeypatch.setattr("flavor_pipeline.dbt.run_dbt", lambda args, url: 0)
    monkeypatch.setattr("flavor_pipeline.report.write_dq_report", lambda url, out: tmp_path / "dq_summary.md")
    monkeypatch.setattr("flavor_pipeline.report.export_marts", lambda url, out: {})
    monkeypatch.setattr("flavor_pipeline.report.write_run_report", lambda cfg, **kw: tmp_path / "run_report.md")
    real_publish = pub.publish

    def spy(url, gates_exit_code):
        calls.append("publish")
        return real_publish(url, gates_exit_code=gates_exit_code)

    monkeypatch.setattr(pub, "publish", spy)

    def go(url: str, capsys) -> tuple[int, str, int]:
        code = cli.main(["all", "--skip-fetch", "--database-url", url, "--staging-dir", str(STAGING_FIXTURES)])
        out = capsys.readouterr()
        return code, out.out + out.err, len(calls)

    return go


CATALOG = ("dishes", "dish_dietary", "dish_ingredients", "dish_aliases", "dish_search_names")


def _catalog_snapshot(url: str) -> dict[str, list[tuple]]:
    with psycopg.connect(url) as c:
        return {t: c.execute(sql.SQL("select t::text from {} as t order by 1").format(
            sql.Identifier("public", t))).fetchall() for t in CATALOG}


def _stale_one_dish(url: str) -> str:
    """Change one published dish name by hand, so a publish (which copies the marts again) is visible."""
    with psycopg.connect(url, autocommit=True) as c:
        dish = c.execute("select min(dish_id) from public.dishes").fetchone()[0]  # type: ignore[index]
        c.execute("update public.dishes set canonical_name = canonical_name || ' (stale)' where dish_id = %s",
                  (dish,))
    return dish


def test_all_refuses_to_publish_when_a_user_row_names_a_removed_dish(copy, run_all, capsys):
    """AC-11-60 Owner gates [stop]: `flavor-pipeline all` (the live path) stops before publish when a user row names
    a dish id a correction merges away: non-zero exit, a message naming the table and the count, the app catalog
    tables unchanged, the user row kept."""
    dish = _stale_one_dish(copy)
    _swipe_naming(copy, REMOVED)
    before = _catalog_snapshot(copy)
    code, out, n_publish = run_all(copy, capsys)
    assert code != 0, out
    assert n_publish == 0, "publish ran although a user row names a removed dish"
    assert "public.swipe_actions" in out and "1" in out.split("public.swipe_actions", 1)[1][:40], out
    assert REMOVED in out or "removed" in out.lower(), out
    assert "all steps passed" not in out
    assert _catalog_snapshot(copy) == before
    assert _rows(copy, "select canonical_name like '%%(stale)' from public.dishes where dish_id = %s",
                 (dish,)) == [(True,)]
    assert _rows(copy, "select count(*) from public.swipe_actions where dish_id = %s", (REMOVED,)) == [(1,)]


def test_all_publishes_on_a_clean_database(copy, run_all, capsys):
    """AC-11-60: with no user row naming a removed dish, `all` runs to the end and publishes (the hand-changed name
    is replaced by the mart's again)."""
    dish = _stale_one_dish(copy)
    _swipe_naming(copy, OTHER)
    code, out, n_publish = run_all(copy, capsys)
    assert code == 0, out
    assert n_publish == 1
    assert "all steps passed" in out
    assert _rows(copy, "select canonical_name like '%%(stale)' from public.dishes where dish_id = %s",
                 (dish,)) == [(False,)]
