"""#61, owner decision 2026-12-19: the weekly run refreshes data only and never changes the database schema.

`flavor-pipeline all --no-migrate` checks, before anything else, that every file in supabase/migrations/ is
recorded in `supabase_migrations.schema_migrations`. If one is pending it stops with the pending versions and
writes nothing; if none is pending it runs every other step. Without the flag `all` still applies migrations.
"""

import psycopg
import pytest

from flavor_pipeline import cli
from flavor_pipeline import migrate as mig
from flavor_pipeline import publish as pub


def _write(folder, *names):
    for n in names:
        (folder / n).write_text("create table if not exists t_" + n[:14] + " (id int);", encoding="utf-8")


# ---------------------------------------------------------------- pending_migrations (database)


def test_pending_migrations_lists_unrecorded_files_and_writes_nothing(test_db, tmp_path):
    _write(tmp_path, "20260101000000_a.sql", "20260102000000_b.sql")
    assert [m.version for m in mig.pending_migrations(test_db, tmp_path)] == ["20260101000000", "20260102000000"]
    with psycopg.connect(test_db) as c:  # read-only: not even the tracking schema was created
        assert c.execute("select to_regnamespace('supabase_migrations')").fetchone()[0] is None
    mig.migrate(test_db, tmp_path)
    assert mig.pending_migrations(test_db, tmp_path) == []
    _write(tmp_path, "20260103000000_c.sql")
    assert [m.version for m in mig.pending_migrations(test_db, tmp_path)] == ["20260103000000"]


# ---------------------------------------------------------------- `all --no-migrate` (each step replaced)


@pytest.fixture
def steps(monkeypatch):
    calls: list[str] = []
    monkeypatch.setattr(cli, "_stage", lambda cfg, args, skip_fetch: calls.append("stage") or True)
    monkeypatch.setattr(cli, "_migrate", lambda url: calls.append("migrate"))
    monkeypatch.setattr(cli, "_load", lambda url, cfg: calls.append("load"))
    # #355 (AC-11-60): the user-row pre-check of `all` finds nothing here (no database)
    monkeypatch.setattr("flavor_pipeline.relabel_corrections.removed_dish_user_rows", lambda *a, **k: {})
    monkeypatch.setattr("flavor_pipeline.dbt.run_dbt", lambda args, url: calls.append("dbt " + " ".join(args)) or 0)
    monkeypatch.setattr("flavor_pipeline.report.write_dq_report",
                        lambda url, out: calls.append("report") or out / "dq_summary.md")
    monkeypatch.setattr("flavor_pipeline.report.export_marts", lambda url, out: calls.append("export marts") or {})
    monkeypatch.setattr("flavor_pipeline.report.write_run_report",
                        lambda cfg, **kw: calls.append("run report") or cfg.staging_dir / "run_report.md")
    monkeypatch.setattr(pub, "publish",
                        lambda url, gates_exit_code: calls.append("publish") or dict.fromkeys(pub.MART_OF, 1))
    return calls


def _pending(monkeypatch, versions):
    found = [mig.Migration(v, "x", mig.MIGRATIONS_DIR / f"{v}_x.sql") for v in versions]
    monkeypatch.setattr(mig, "pending_migrations", lambda url, folder=mig.MIGRATIONS_DIR: found)


ARGS = ["all", "--skip-fetch", "--no-migrate", "--database-url", "postgresql://u@h/d"]


def test_no_migrate_stops_before_anything_when_a_migration_is_pending(steps, monkeypatch, capsys):
    _pending(monkeypatch, ["20261219170000", "20261219171000"])
    assert cli.main(ARGS) == 1
    assert steps == []  # no fetch, no load, no dbt, no publish
    err = capsys.readouterr().err
    assert "20261219170000_x.sql" in err and "20261219171000_x.sql" in err
    assert "owner-approved manual run" in err and "nothing was written" in err.lower()


def test_no_migrate_runs_every_other_step_when_none_is_pending(steps, monkeypatch, capsys):
    _pending(monkeypatch, [])
    assert cli.main(ARGS) == 0
    assert steps == ["stage", "load", "dbt build", "report", "export marts", "publish", "run report"]
    assert "migrate: skipped" in capsys.readouterr().out


def test_all_without_the_flag_still_migrates(steps, monkeypatch):
    monkeypatch.setattr(mig, "pending_migrations", lambda *a, **k: pytest.fail("not checked without the flag"))
    assert cli.main(["all", "--skip-fetch", "--database-url", "postgresql://u@h/d"]) == 0
    assert steps[:3] == ["stage", "migrate", "load"]


def test_no_migrate_on_a_real_database_with_pending_migrations_writes_nothing(test_db, tmp_path, capsys):
    """An empty database has every repo migration pending: the run stops and the database stays empty."""
    code = cli.main(["all", "--skip-fetch", "--no-migrate", "--database-url", test_db,
                     "--staging-dir", str(tmp_path / "staging")])
    assert code == 1
    assert "pending" in capsys.readouterr().err
    with psycopg.connect(test_db) as c:
        schemas = {r[0] for r in c.execute("select nspname from pg_namespace")}
    assert not schemas & {"raw", "staging", "marts", "supabase_migrations"}
    assert not (tmp_path / "staging").exists()
