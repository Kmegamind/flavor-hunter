import os
import shutil
import uuid
from pathlib import Path

import pytest

FIXTURES = Path(__file__).parent / "fixtures"
# Staging CSVs built from the raw fixtures above (see test_fixture_staging.py); CI loads these into Postgres.
STAGING_FIXTURES = FIXTURES / "staging"


@pytest.fixture
def fixtures() -> Path:
    return FIXTURES


@pytest.fixture
def staging_fixtures() -> Path:
    return STAGING_FIXTURES


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    """A throwaway repo layout: raw files copied from fixtures, plus a config.toml pointing at them."""
    ext = tmp_path / "data" / "external"
    shutil.copytree(FIXTURES / "worldcuisines", ext / "worldcuisines")
    shutil.copytree(FIXTURES / "wikidata", ext / "wikidata")
    shutil.copytree(FIXTURES / "llm_origins", ext / "llm_origins")  # #210: approved origin drafts
    (tmp_path / "pipeline").mkdir()
    (tmp_path / "pipeline" / "config.toml").write_text(
        "[catalog]\n"
        f'csv = "{(FIXTURES / "catalog" / "dishes.csv").as_posix()}"\n'
        f'countries_json = "{(FIXTURES / "catalog" / "fh-data.json").as_posix()}"\n'
        "[paths]\n"
        'external = "data/external"\n'
        'staging = "data/staging"\n',
        encoding="utf-8",
    )
    return tmp_path


# ---------------------------------------------------------------- database tests (phase 2)
# Tests that use `test_db` need a Postgres server. They create a throwaway database (fh_test_<random>) on the
# server named by FH_TEST_DATABASE_URL or DATABASE_URL (environment, or the repo's .env) and drop it afterwards,
# so they never touch the data you loaded. No server configured -> skipped; with FH_REQUIRE_DB_TESTS=1 (CI)
# they fail instead of skipping.


def _admin_url() -> str | None:
    from flavor_pipeline.database import resolve_database_url

    if os.environ.get("FH_TEST_DATABASE_URL"):
        return os.environ["FH_TEST_DATABASE_URL"]
    try:
        return resolve_database_url()
    except LookupError:
        return None


@pytest.fixture
def test_db():
    """URL of a fresh, empty database; dropped after the test."""
    import psycopg
    from psycopg import sql

    from flavor_pipeline.database import with_dbname

    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    name = f"fh_test_{uuid.uuid4().hex[:8]}"
    try:
        with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if required:
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        yield with_dbname(admin, name)
    finally:
        with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))
