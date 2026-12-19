"""Apply supabase/migrations/*.sql in order, each once, each in its own transaction.

Applied versions are recorded in `supabase_migrations.schema_migrations` (version, name, statements): the same
table the Supabase CLI uses, so a database migrated here and one migrated with `supabase db push` agree on what
has run. A failing file rolls back completely and is not recorded.
"""

import logging
import re
from dataclasses import dataclass
from pathlib import Path

import psycopg

from flavor_pipeline.database import REPO_ROOT

log = logging.getLogger(__name__)

MIGRATIONS_DIR = REPO_ROOT / "supabase" / "migrations"
NAME_RE = re.compile(r"^(?P<version>\d{14})_(?P<name>[a-z0-9_]+)\.sql$")

TRACKING_DDL = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (
    version text primary key,
    statements text[],
    name text
);
"""


class MigrationError(RuntimeError):
    pass


@dataclass(frozen=True)
class Migration:
    version: str
    name: str
    path: Path


def find_migrations(folder: Path = MIGRATIONS_DIR) -> list[Migration]:
    """Every .sql file, sorted by version. Names follow the Supabase CLI: YYYYMMDDHHMMSS_description.sql."""
    out: list[Migration] = []
    for p in sorted(folder.glob("*.sql")):
        m = NAME_RE.match(p.name)
        if not m:
            raise MigrationError(f"{p.name}: migration files must be named YYYYMMDDHHMMSS_description.sql "
                                 "(lower-case letters, digits, underscores)")
        out.append(Migration(m["version"], m["name"], p))
    versions = [m.version for m in out]
    dup = {v for v in versions if versions.count(v) > 1}
    if dup:
        raise MigrationError(f"duplicate migration version(s): {sorted(dup)}")
    return sorted(out, key=lambda m: m.version)


def applied_versions(conn: psycopg.Connection) -> set[str]:
    exists = conn.execute("select to_regclass('supabase_migrations.schema_migrations')").fetchone()[0]
    if exists is None:
        return set()
    return {r[0] for r in conn.execute("select version from supabase_migrations.schema_migrations")}


def pending_migrations(url: str, folder: Path = MIGRATIONS_DIR) -> list[Migration]:
    """Migration files not yet recorded in the database, oldest first. Read-only: creates nothing."""
    migrations = find_migrations(folder)
    with psycopg.connect(url) as conn:
        applied = applied_versions(conn)
    return [m for m in migrations if m.version not in applied]


def migrate(url: str, folder: Path = MIGRATIONS_DIR) -> list[Migration]:
    """Apply pending migrations; return the ones applied (empty list = database already up to date)."""
    migrations = find_migrations(folder)
    done: list[Migration] = []
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute(TRACKING_DDL)
        applied = applied_versions(conn)
        pending = [m for m in migrations if m.version not in applied]
        if pending and applied and pending[0].version < max(applied):
            raise MigrationError(
                f"{pending[0].path.name} is older than the last applied migration ({max(applied)}). "
                "Give it a newer timestamp; migrations already applied are never re-ordered.")
        for m in pending:
            sql_text = m.path.read_text(encoding="utf-8")
            try:
                with conn.transaction():
                    conn.execute(sql_text)  # type: ignore[arg-type]  # whole file, simple query protocol
                    conn.execute("insert into supabase_migrations.schema_migrations (version, name, statements)"
                                 " values (%s, %s, %s)", (m.version, m.name, [sql_text]))
            except psycopg.Error as e:
                raise MigrationError(f"{m.path.name} failed and was rolled back: {e}") from e
            log.info("applied %s", m.path.name)
            done.append(m)
    return done
