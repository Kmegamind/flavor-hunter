"""#393: the database ends a session left idle inside a transaction after 5 minutes (migration
20261229200100_idle_tx_timeout.sql, a database-level default; coordinator default 2026-12-29, owner yes).

A throwaway `fh_test_*` database: after `migrate`, a new session shows idle_in_transaction_session_timeout = 5min,
and a second `migrate` applies nothing.
"""

from __future__ import annotations

import os
import uuid

import psycopg
import pytest
from psycopg import sql
from test_relabel_catalog_safety import _admin_url

from flavor_pipeline.migrate import MIGRATIONS_DIR, migrate

MIGRATION_FILE = "20261229200100_idle_tx_timeout.sql"


@pytest.fixture
def db():
    from flavor_pipeline.database import with_dbname

    admin = _admin_url()
    if not admin:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_idletx"
    try:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        yield with_dbname(admin, name)
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def test_migration_file_exists():
    """#393: the timeout is set by a migration in supabase/migrations (no hand edit of a database)."""
    assert (MIGRATIONS_DIR / MIGRATION_FILE).is_file()


def test_new_session_has_the_5min_timeout_and_a_second_migrate_applies_nothing(db):
    """#393: after migrating, a new session shows idle_in_transaction_session_timeout = 5min; a second migrate
    applies nothing, and the setting stays."""
    with psycopg.connect(db) as c:
        before = c.execute("show idle_in_transaction_session_timeout").fetchone()[0]
    assert before != "5min", "a fresh database must not have the setting before the migration"
    applied = migrate(db)
    assert MIGRATION_FILE in {m.path.name for m in applied}, "the first migrate applies the timeout migration"
    with psycopg.connect(db) as c:  # a new session picks up the database-level default
        assert c.execute("show idle_in_transaction_session_timeout").fetchone()[0] == "5min"
    assert migrate(db) == []
    with psycopg.connect(db) as c:
        assert c.execute("show idle_in_transaction_session_timeout").fetchone()[0] == "5min"
