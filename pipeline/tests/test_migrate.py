"""Migrations: file discovery (no server) and applying them to a throwaway database."""

import psycopg
import pytest

from flavor_pipeline import load as ld
from flavor_pipeline.migrate import MIGRATIONS_DIR, MigrationError, applied_versions, find_migrations, migrate


def test_repo_migrations_are_named_and_ordered():
    ms = find_migrations(MIGRATIONS_DIR)
    assert len(ms) >= 2
    assert [m.version for m in ms] == sorted(m.version for m in ms)
    assert all(len(m.version) == 14 for m in ms)


# AC-08-28 / AC-11-66 (#306 Phase B): the migration that takes delete and update on ai_calls away from users.
NEWEST_ON_MAIN_BEFORE = "20261228100000"  # PR #362 (fix/355-composition-gaps)
AI_CALLS_MIGRATION = "20261218120000_ai_calls.sql"
AI_CALLS_SHA256 = "c4a8b57ac6e6a0d912d7efa4b2b94350a7e468cf00fcf7a2bffc19dd8512a43c"


def _normalised_sql(path) -> str:
    import re

    text = re.sub(r"--[^\n]*", "", path.read_text(encoding="utf-8")).lower()
    return re.sub(r"\s+", " ", text)


def test_ai_calls_no_user_write_migration_is_new_and_complete():
    """AC-08-28, AC-11-66: exactly one migration drops ai_calls_delete_own; its version is newer than 20261228100000;
    it also drops ai_calls_update_own and revokes delete and update on public.ai_calls from authenticated."""
    import re

    hits = [m for m in find_migrations(MIGRATIONS_DIR)
            if re.search(r"drop policy (if exists )?ai_calls_delete_own", _normalised_sql(m.path))]
    assert len(hits) == 1, f"expected one migration dropping ai_calls_delete_own, found {[m.path.name for m in hits]}"
    m = hits[0]
    assert m.version > NEWEST_ON_MAIN_BEFORE
    text = _normalised_sql(m.path)
    assert re.search(r"drop policy (if exists )?ai_calls_update_own on public\.ai_calls", text)
    revoke = re.search(r"revoke ([a-z, ]+) on (table )?public\.ai_calls from ([a-z_, ]+);", text)
    assert revoke, "no revoke on public.ai_calls"
    privileges = {p.strip() for p in revoke.group(1).split(",")}
    assert {"delete", "update"} <= privileges or "all" in privileges
    assert "authenticated" in revoke.group(3)
    assert not re.search(r"grant [a-z, ]*(delete|update)[a-z, ]* on (table )?public\.ai_calls to authenticated", text)


def test_the_original_ai_calls_migration_is_not_edited():
    """AC-08-28, AC-11-66: earlier migration files are never edited (the change is a new migration)."""
    import hashlib

    assert hashlib.sha256((MIGRATIONS_DIR / AI_CALLS_MIGRATION).read_bytes()).hexdigest() == AI_CALLS_SHA256


def test_bad_file_name_is_an_error(tmp_path):
    (tmp_path / "20260101000000_ok.sql").write_text("select 1;")
    (tmp_path / "2026_bad.sql").write_text("select 1;")
    with pytest.raises(MigrationError, match=r"2026_bad\.sql"):
        find_migrations(tmp_path)


def test_duplicate_version_is_an_error(tmp_path):
    (tmp_path / "20260101000000_a.sql").write_text("select 1;")
    (tmp_path / "20260101000000_b.sql").write_text("select 1;")
    with pytest.raises(MigrationError, match="duplicate"):
        find_migrations(tmp_path)


def test_apply_once_then_nothing_to_do(test_db):
    first = migrate(test_db)
    assert [m.version for m in first] == [m.version for m in find_migrations(MIGRATIONS_DIR)]
    assert migrate(test_db) == []
    with psycopg.connect(test_db) as c:
        assert len(applied_versions(c)) == len(first)
        assert c.execute("select extname from pg_extension where extname = 'vector'").fetchone()


def test_failed_migration_rolls_back_and_is_not_recorded(test_db, tmp_path):
    (tmp_path / "20260101000000_good.sql").write_text("create table t_good (id int);")
    (tmp_path / "20260101000001_bad.sql").write_text("create table t_bad (id int); select * from nope;")
    with pytest.raises(MigrationError, match=r"20260101000001_bad\.sql"):
        migrate(test_db, tmp_path)
    with psycopg.connect(test_db) as c:
        assert applied_versions(c) == {"20260101000000"}
        assert c.execute("select to_regclass('t_bad')").fetchone()[0] is None


def test_pending_migration_older_than_applied_is_refused(test_db, tmp_path):
    (tmp_path / "20260101000005_new.sql").write_text("select 1;")
    migrate(test_db, tmp_path)
    (tmp_path / "20260101000001_late.sql").write_text("select 1;")
    with pytest.raises(MigrationError, match="older than"):
        migrate(test_db, tmp_path)


def test_raw_tables_match_staging_columns(test_db):
    """Every staging CSV column has a raw column of the same name, in the same order."""
    migrate(test_db)
    with psycopg.connect(test_db) as c:
        for t in ld.TABLES:
            cols = [r[0] for r in c.execute(
                "select column_name from information_schema.columns where table_schema = 'raw' "
                "and table_name = %s and column_name <> '_loaded_at' order by ordinal_position",
                (t.table,))]
            assert cols == list(t.columns), t.table


def test_constraints_reject_bad_values(test_db):
    migrate(test_db)
    with psycopg.connect(test_db) as c:
        c.execute("insert into raw.countries (iso2, display_name, n_catalog, n_worldcuisines, n_wikidata) "
                  "values ('JP', 'Japan', 1, 0, 0)")
        with pytest.raises(psycopg.errors.InvalidTextRepresentation):
            c.execute("select 'maybe'::public.dietary_status")
        c.rollback()
        with pytest.raises(psycopg.errors.CheckViolation):
            c.execute("insert into raw.wd_items (qid, source, label, sitelinks, well_known, aliases, alias_count,"
                      " countries_raw, country_codes, country_names, country_region_hints, countries_unmapped,"
                      " cuisines, materials, categories, course_group) values ('Q1', 'wikidata', 'x', 0, false,"
                      " '[]', 0, '[]', '[]', '[]', '[]', '[]', '[]', '[]', '[]', 'brunch')")
