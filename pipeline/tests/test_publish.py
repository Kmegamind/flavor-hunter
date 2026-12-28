"""#28: `flavor-pipeline publish` copies the marts into the app catalog tables, gated (AC-11-08).

The marts are built once from the staging fixtures; every test runs on its own copy of that database
(`create database ... template ...`). What must hold:

- the copy happens only when the error-severity gates passed; a failed gate writes nothing;
- the copy is one transaction: any error (a check, a deferred foreign key, a missing mart) leaves the rows of the
  previous publish exactly as they were;
- after a publish every app table holds as many rows as its mart;
- `flavor-pipeline all` ends with the data-quality report and `publish`, and never publishes after a failed build.
"""

import os
import uuid
from pathlib import Path

import psycopg
import pytest
from psycopg import sql

from flavor_pipeline import cli
from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

HERE = Path(__file__).parent
STAGING_FIXTURES = HERE / "fixtures" / "staging"
BROKEN = HERE / "fixtures" / "broken"


def _admin_url() -> str | None:
    from flavor_pipeline.database import resolve_database_url

    if os.environ.get("FH_TEST_DATABASE_URL"):
        return os.environ["FH_TEST_DATABASE_URL"]
    try:
        return resolve_database_url()
    except LookupError:
        return None


@pytest.fixture(scope="module")
def built():
    """(admin url, name of a database with every migration and the published marts built from the fixtures)."""
    from flavor_pipeline.database import with_dbname

    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_publish"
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
        assert run_dbt(["build", *pub.GATE_SELECT], url) == 0, "dbt build failed on the fixture catalog"
        yield admin, name
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


@pytest.fixture
def db(built):
    """A fresh copy of the built database; dropped afterwards."""
    from flavor_pipeline.database import with_dbname

    admin, template = built
    name = f"fh_test_{uuid.uuid4().hex[:8]}_pubcopy"
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name), sql.Identifier(template)))
    try:
        yield with_dbname(admin, name)
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _snapshot(url: str) -> dict[str, tuple[int, str | None]]:
    """Per app table: (rows, md5 of every row in a stable order), to prove a table did not change at all."""
    with psycopg.connect(url) as c:
        return {
            t: c.execute(
                sql.SQL("select count(*), md5(string_agg(x::text, '|' order by x::text)) from public.{} x").format(
                    sql.Identifier(t)
                )
            ).fetchone()
            for t in pub.MART_OF
        }


def _mart_counts(url: str) -> dict[str, int]:
    with psycopg.connect(url) as c:
        return {
            t: c.execute(sql.SQL("select count(*) from marts.{}").format(sql.Identifier(m))).fetchone()[0]
            for t, m in pub.MART_OF.items()
        }


def _run(url: str, *stmts: str) -> None:
    with psycopg.connect(url, autocommit=True) as c:
        for s in stmts:
            c.execute(s)


def _drop_dish(url: str, pick: str) -> None:
    """Remove the min / max dish from dim_dish and every mart that refers to it (a smaller, still valid catalog)."""
    children = [m for m in pub.MART_OF.values() if m not in ("dim_place", "region_priors", "dim_dish")]
    _run(url, *(f"delete from marts.{m} where dish_id = (select {pick}(dish_id) from marts.dim_dish)"
                for m in [*children, "dim_dish"]))


def test_publish_covers_every_catalog_mart_in_load_order():
    assert list(pub.MART_OF) == ["places", "region_priors", "dishes", "dish_dietary", "dish_ingredients",
                                 "dish_aliases", "dish_search_names", "dish_external_refs"]


def test_publish_copies_every_mart_and_row_counts_match(db):
    counts = pub.publish(db, gates_exit_code=0)
    assert counts == _mart_counts(db)
    assert {t: n for t, (n, _) in _snapshot(db).items()} == counts
    assert counts["dishes"] > 0 and counts["dish_dietary"] == 13 * counts["dishes"]


def test_publish_activates_the_seed_engine_config_in_the_same_load(db):
    """#43 + #28: publishing the catalog also makes data/seed/engine_config.json the one active configuration."""
    from flavor_pipeline.engine_config import read_seed

    pub.publish(db, gates_exit_code=0)
    pub.publish(db, gates_exit_code=0)  # publishing again is a no-op for the configuration
    with psycopg.connect(db) as c:
        active = c.execute("select version from public.engine_config where is_active").fetchall()
    assert active == [(read_seed()["version"],)]


def test_publish_replaces_the_previous_rows(db):
    pub.publish(db, gates_exit_code=0)
    _drop_dish(db, "max")
    counts = pub.publish(db, gates_exit_code=0)
    assert counts == _mart_counts(db)
    assert {t: n for t, (n, _) in _snapshot(db).items()} == counts


def test_publish_refuses_when_a_gate_failed(db):
    """A failed gate stops the load: an empty app database stays empty, a published one keeps its rows."""
    with pytest.raises(pub.PublishError, match="gate"):
        pub.publish(db, gates_exit_code=1)
    assert all(n == 0 for n, _ in _snapshot(db).values())
    pub.publish(db, gates_exit_code=0)
    before = _snapshot(db)
    _drop_dish(db, "max")
    with pytest.raises(pub.PublishError, match="gate"):
        pub.publish(db, gates_exit_code=2)
    assert _snapshot(db) == before


@pytest.mark.parametrize(
    "breakage",
    [
        # fails a check while inserting dishes, after places and region_priors were already replaced
        "update marts.dim_dish set sweet = 1.5 where dish_id = (select max(dish_id) from marts.dim_dish)",
        # fails the deferred foreign key, only at commit
        "update marts.dim_dish set country_code = 'ZZ' where dish_id = (select max(dish_id) from marts.dim_dish)",
        # a mart is missing
        "drop table marts.dish_aliases",
    ],
    ids=["check", "deferred_fk", "missing_mart"],
)
def test_a_failed_publish_rolls_back_and_leaves_the_previous_rows(db, breakage):
    pub.publish(db, gates_exit_code=0)
    before = _snapshot(db)
    _drop_dish(db, "min")  # so a wrongly committed publish would show in the snapshot
    _run(db, breakage)
    with pytest.raises(pub.PublishError):
        pub.publish(db, gates_exit_code=0)
    assert _snapshot(db) == before


def test_publish_refuses_when_a_non_catalog_table_references_a_catalog_table(db):
    """Replacing the catalog would cascade into (or be blocked by) user rows; that needs its own design."""
    pub.publish(db, gates_exit_code=0)
    before = _snapshot(db)
    _run(db, "create table public.fh_test_refs (dish_id text references public.dishes (dish_id) on delete cascade)")
    with pytest.raises(pub.PublishError, match="fh_test_refs"):
        pub.publish(db, gates_exit_code=0)
    assert _snapshot(db) == before


def test_cli_publish_runs_the_gates_then_publishes(db, capsys):
    assert cli.main(["publish", "--database-url", db]) == 0
    out = capsys.readouterr().out
    assert "publish" in out and "dish_dietary" in out
    assert {t: n for t, (n, _) in _snapshot(db).items()} == _mart_counts(db)


def test_cli_publish_exits_non_zero_and_writes_nothing_when_a_gate_fails(db, capsys):
    pub.publish(db, gates_exit_code=0)
    before = _snapshot(db)
    stmts = [s for s in (BROKEN / "dietary_rule_missing.sql").read_text(encoding="utf-8").splitlines()
             if s and not s.startswith("--")]
    _run(db, *stmts)
    assert cli.main(["publish", "--database-url", db]) == 1
    assert "gate" in capsys.readouterr().err
    assert _snapshot(db) == before


# ---------------------------------------------------------------- `all` (no database: each step is replaced)


@pytest.fixture
def steps(monkeypatch):
    calls: list[str] = []
    monkeypatch.setattr(cli, "_stage", lambda cfg, args, skip_fetch: calls.append("stage") or True)
    monkeypatch.setattr(cli, "_migrate", lambda url: calls.append("migrate"))
    monkeypatch.setattr(cli, "_load", lambda url, cfg: calls.append("load"))
    # #355 (AC-11-60): the user-row pre-check of `all` finds nothing here (no database)
    monkeypatch.setattr("flavor_pipeline.relabel_corrections.removed_dish_user_rows", lambda *a, **k: {})
    monkeypatch.setattr("flavor_pipeline.report.write_dq_report",
                        lambda url, out: calls.append("report") or out / "dq_summary.md")
    monkeypatch.setattr("flavor_pipeline.report.export_marts", lambda url, out: calls.append("export marts") or {})
    monkeypatch.setattr("flavor_pipeline.report.write_run_report",
                        lambda cfg, **kw: calls.append(f"run report(dbt={kw['dbt_build_exit_code']})")
                        or cfg.staging_dir / "run_report.md")

    def fake_publish(url, gates_exit_code):
        calls.append(f"publish({gates_exit_code})")
        return dict.fromkeys(pub.MART_OF, 1)

    monkeypatch.setattr(pub, "publish", fake_publish)
    return calls


def test_all_ends_with_the_report_and_publish(steps, monkeypatch):
    monkeypatch.setattr("flavor_pipeline.dbt.run_dbt", lambda args, url: steps.append("dbt " + " ".join(args)) or 0)
    assert cli.main(["all", "--skip-fetch", "--database-url", "postgresql://u@h/d"]) == 0
    assert steps == ["stage", "migrate", "load", "dbt build", "report", "export marts", "publish(0)",
                     "run report(dbt=0)"]


def test_all_does_not_publish_after_a_failed_build(steps, monkeypatch):
    monkeypatch.setattr("flavor_pipeline.dbt.run_dbt", lambda args, url: steps.append("dbt " + " ".join(args)) or 1)
    assert cli.main(["all", "--skip-fetch", "--database-url", "postgresql://u@h/d"]) == 1
    assert steps == ["stage", "migrate", "load", "dbt build", "run report(dbt=1)"]
