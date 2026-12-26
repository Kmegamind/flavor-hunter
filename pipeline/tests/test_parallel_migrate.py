"""Parallel test workers (pytest-xdist, `-n 4` in CI) migrating fresh databases at the same time.

The auth stub migration creates cluster-wide roles with "if not exists ... create role", which races between sessions
on a fresh cluster (pg_authid_rolname_index duplicate key). The harness in conftest.py creates those roles once under a
cluster-wide advisory lock before any test. Dropping the roles to recreate a fresh cluster is not safe on a developer's
server (other databases own objects and grants for them), so these tests prove the parts that make the fix work: the
lock never lets two holders overlap, concurrent role setup never raises, the roles match what the migration would
create, and four databases migrated at once all succeed.
"""

import os
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

import psycopg
import pytest
from conftest import CLUSTER_LOCK_KEY, STUB_ROLES, _admin_url, cluster_lock, ensure_stub_roles
from psycopg import sql

from flavor_pipeline.database import with_dbname
from flavor_pipeline.migrate import MIGRATIONS_DIR, find_migrations, migrate


@pytest.fixture
def admin() -> str:
    url = _admin_url()
    if not url:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    return url


def test_cluster_lock_never_lets_two_holders_overlap(admin):
    events: list[tuple[str, int]] = []
    guard = threading.Lock()
    start = threading.Barrier(4)

    def hold(i: int) -> None:
        start.wait()
        with cluster_lock(admin):
            with guard:
                events.append(("enter", i))
            time.sleep(0.05)
            with guard:
                events.append(("exit", i))

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(hold, range(4)))

    assert len(events) == 8
    for k in range(0, 8, 2):  # strictly enter i, exit i, enter j, exit j, ...
        assert events[k][0] == "enter" and events[k + 1] == ("exit", events[k][1]), events


def test_cluster_lock_is_released_when_the_block_raises(admin):
    with pytest.raises(RuntimeError), cluster_lock(admin):
        raise RuntimeError("boom")
    with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
        got = c.execute("select pg_try_advisory_lock(%s)", (CLUSTER_LOCK_KEY,)).fetchone()[0]
        assert got is True
        c.execute("select pg_advisory_unlock(%s)", (CLUSTER_LOCK_KEY,))


def test_concurrent_role_setup_never_raises_and_matches_the_migration(admin):
    start = threading.Barrier(4)

    def setup(_: int) -> list[str]:
        start.wait()
        return ensure_stub_roles(admin)

    with ThreadPoolExecutor(4) as pool:
        created = list(pool.map(setup, range(4)))

    names = [n for n, _ in STUB_ROLES]
    assert all(n in names for batch in created for n in batch)
    assert sum(len(batch) for batch in created) <= len(names)  # each role created at most once
    with psycopg.connect(with_dbname(admin, "postgres")) as c:
        rows = dict(
            (r[0], r[1:])
            for r in c.execute(
                "select rolname, rolcanlogin, rolinherit, rolbypassrls from pg_roles where rolname = any(%s)",
                (names,),
            ).fetchall()
        )
    assert set(rows) == set(names)
    # Same attributes as 20261218090000_auth_stub_for_plain_postgres.sql (only checked for roles the harness made;
    # an existing Supabase-style role may differ and is left alone).
    for batch in created:
        for n in batch:
            assert rows[n][:2] == (False, False)
            assert rows[n][2] is (n == "service_role")


def test_four_fresh_databases_migrate_at_once(admin):
    names = [f"fh_test_{uuid.uuid4().hex[:8]}" for _ in range(4)]
    with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
        for n in names:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(n)))
    start = threading.Barrier(4)

    def run(n: str) -> int:
        start.wait()
        return len(migrate(with_dbname(admin, n)))

    try:
        with ThreadPoolExecutor(4) as pool:
            applied = list(pool.map(run, names))
        assert applied == [len(find_migrations(MIGRATIONS_DIR))] * 4
    finally:
        with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
            for n in names:
                c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(n)))
