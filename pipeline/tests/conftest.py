import contextlib
import os
import shutil
import tempfile
import uuid
from pathlib import Path

import _sharding
import pytest


def pytest_configure(config):
    """Under pytest-xdist (`-n 4` in CI) every worker gets its own dbt target and log folders, so two workers' dbt
    runs never overwrite each other's manifest.json or run_results.json (read through `dbt.target_dir()`)."""
    worker = os.environ.get("PYTEST_XDIST_WORKER")
    if worker:
        base = Path(tempfile.gettempdir()) / f"fh-dbt-{os.getpid()}-{worker}"
        os.environ["DBT_TARGET_PATH"] = str(base / "target")
        os.environ["DBT_LOG_PATH"] = str(base / "logs")
    try:
        config._fh_shard_files = _sharding.files_for_current_shard()
    except ValueError as e:
        raise pytest.UsageError(str(e)) from None


def pytest_ignore_collect(collection_path, config):
    """CI shards (`PIPELINE_SHARD=i/N`, see _sharding.py): collect only this shard's test files. Unset: collect all."""
    keep = getattr(config, "_fh_shard_files", None)
    if keep is None or not collection_path.name.startswith("test_") or collection_path.suffix != ".py":
        return None
    try:
        rel = collection_path.relative_to(_sharding.TESTS_DIR).as_posix()
    except ValueError:
        return None
    return None if rel in keep else True


FIXTURES = Path(__file__).parent / "fixtures"
# Staging CSVs built from the raw fixtures above (see test_fixture_staging.py); CI loads these into Postgres.
STAGING_FIXTURES = FIXTURES / "staging"


# #258: invented stand-in for the relabel delivery (fixtures/relabel/README.md). The loader refuses paths git would
# commit, so tests load a copy made by `make_relabel_delivery`, never these files in place.
RELABEL_FIXTURE = FIXTURES / "relabel" / "full_v24"
RELABEL_DISHES = "staged_dishes_v2.4.csv"
RELABEL_SOURCES = "staged_flavour_sources_v2.4.csv"
RELABEL_MANIFEST = "MANIFEST_outputs_v2.4.sha256"


def _sha256(path: Path) -> str:
    import hashlib

    return hashlib.sha256(path.read_bytes()).hexdigest()


def _rewrite_csv(src: Path, dest: Path, edit, crlf: bool) -> None:
    import csv

    with src.open(newline="", encoding="utf-8") as f:
        reader = csv.reader(f)
        header = next(reader)
        rows = [dict(zip(header, r, strict=True)) for r in reader]
    if edit is not None:
        out = edit(header, rows)
        if out is not None:
            header, rows = out
    with dest.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, lineterminator="\r\n" if crlf else "\n")
        w.writerow(header)
        for r in rows:
            w.writerow([r.get(h, "") for h in header])


def make_relabel_delivery(dest: Path, *, edit_dishes=None, edit_sources=None, crlf: bool = False,
                          manifest: str | None = None, omit_from_manifest: tuple[str, ...] = ()
                          ) -> tuple[Path, Path, Path]:
    """Copy the relabel fixture to `dest/full_v24/` (outside the repo) and return (dishes, sources, manifest).

    Without edits the committed CSVs and manifest are copied byte for byte (`manifest="broken"` copies the broken
    manifest). With `edit_dishes` / `edit_sources` (`(header, rows) -> None | (header, rows)`, rows are dicts) or
    `crlf`, the CSVs are rewritten and a fresh manifest in the delivery's format is written for them, so the edited
    file passes the sha256 check and the test reaches the check it is about."""
    folder = dest / "full_v24"
    folder.mkdir(parents=True, exist_ok=True)
    dishes, sources, man = folder / RELABEL_DISHES, folder / RELABEL_SOURCES, folder / RELABEL_MANIFEST
    rewrite = edit_dishes is not None or edit_sources is not None or crlf or omit_from_manifest
    if not rewrite:
        shutil.copyfile(RELABEL_FIXTURE / RELABEL_DISHES, dishes)
        shutil.copyfile(RELABEL_FIXTURE / RELABEL_SOURCES, sources)
        name = "MANIFEST_outputs_v2.4.broken.sha256" if manifest == "broken" else RELABEL_MANIFEST
        shutil.copyfile(RELABEL_FIXTURE / name, man)
        return dishes, sources, man
    _rewrite_csv(RELABEL_FIXTURE / RELABEL_DISHES, dishes, edit_dishes, crlf)
    _rewrite_csv(RELABEL_FIXTURE / RELABEL_SOURCES, sources, edit_sources, crlf)
    lines = ["1111111111111111111111111111111111111111111111111111111111111111  postrun_v24.py"]
    for p in (dishes, sources):
        if p.name not in omit_from_manifest:
            lines.append(f"{_sha256(p)}  full_v24/{p.name}")
    man.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return dishes, sources, man


@pytest.fixture
def relabel_delivery(tmp_path: Path):
    """The relabel fixture copied outside the repo: (dishes csv, flavour sources csv, manifest)."""
    return make_relabel_delivery(tmp_path / "delivery")


# #259: invented stand-in for the popularity delivery pop-v1 (fixtures/popularity/README.md). The manifest lists paths
# relative to its own folder. Tests load a copy made by `make_popularity_delivery`, never these files in place.
POPULARITY_FIXTURE = FIXTURES / "popularity" / "pop_v1"
POPULARITY_FILE = "dish_popularity.csv"
POPULARITY_MANIFEST = "MANIFEST_pop-v1.sha256"


def make_popularity_delivery(dest: Path, *, edit=None, crlf: bool = False, manifest: str | None = None,
                             omit_from_manifest: bool = False) -> tuple[Path, Path]:
    """Copy the popularity fixture to `dest/pop_v1/` (outside the repo) and return (csv, manifest).

    Without edits the committed CSV and manifest are copied byte for byte (`manifest="broken"` copies the broken
    manifest). With `edit` (`(header, rows) -> None | (header, rows)`, rows are dicts) or `crlf` the CSV is rewritten
    and a fresh manifest in the delivery's format is written, so the edited file passes the sha256 check and the
    test reaches the check it is about; `omit_from_manifest` leaves the CSV out of that manifest."""
    folder = dest / "pop_v1"
    folder.mkdir(parents=True, exist_ok=True)
    csv_path, man = folder / POPULARITY_FILE, folder / POPULARITY_MANIFEST
    if edit is None and not crlf and not omit_from_manifest:
        shutil.copyfile(POPULARITY_FIXTURE / POPULARITY_FILE, csv_path)
        name = "MANIFEST_pop-v1.broken.sha256" if manifest == "broken" else POPULARITY_MANIFEST
        shutil.copyfile(POPULARITY_FIXTURE / name, man)
        return csv_path, man
    _rewrite_csv(POPULARITY_FIXTURE / POPULARITY_FILE, csv_path, edit, crlf)
    lines = ["3333333333333333333333333333333333333333333333333333333333333333  compute.py",
             "5555555555555555555555555555555555555555555555555555555555555555  ../fixture-scratch/tiers.py"]
    if not omit_from_manifest:
        lines.insert(0, f"{_sha256(csv_path)}  {POPULARITY_FILE}")
    man.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return csv_path, man


@pytest.fixture
def popularity_delivery(tmp_path: Path):
    """The popularity fixture copied outside the repo: (csv, manifest)."""
    return make_popularity_delivery(tmp_path / "popdelivery")


def block_database_url(monkeypatch, tmp_path: Path) -> None:
    """#420 (AC-11-104 When it happens (1)): no database URL is configured from here on in this test: DATABASE_URL is
    unset and the repo's `.env` is replaced by a file that does not exist. CI sets DATABASE_URL in the pipeline jobs
    and a developer's checkout can hold a `.env`, so a test of the no-URL path (`status` reads both, like the gate)
    must block both."""
    monkeypatch.delenv("DATABASE_URL", raising=False)
    missing = tmp_path / "no-database-url.env"
    assert not missing.exists()
    monkeypatch.setattr("flavor_pipeline.database.DOTENV", missing)


@pytest.fixture
def no_database_url(monkeypatch, tmp_path):
    """`block_database_url` for the whole test."""
    block_database_url(monkeypatch, tmp_path)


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


# Under pytest-xdist several workers migrate fresh fh_test_* databases at the same moment. The auth stub migration
# (20261218090000) creates the cluster-wide roles anon, authenticated and service_role with "if not exists ... create
# role", which is a check-then-act race between sessions: on a fresh cluster two workers can both see the role missing
# and the second fails with "duplicate key value violates unique constraint pg_authid_rolname_index". Migrations are
# immutable, so the harness creates the roles once, under a cluster-wide advisory lock, before any test runs; every
# later migration then finds them and skips the create.
CLUSTER_LOCK_KEY = 7_180_292_001  # fixed advisory lock key shared by every test worker
STUB_ROLES = (
    ("anon", "nologin noinherit"),
    ("authenticated", "nologin noinherit"),
    ("service_role", "nologin noinherit bypassrls"),
)


@contextlib.contextmanager
def cluster_lock(admin: str):
    """Hold a session advisory lock on the maintenance database `postgres` for the duration of the block.

    Advisory lock keys are per database, so every caller locks on the same database. The lock is released on exit,
    also when the block raises, and Postgres drops it anyway if the connection dies."""
    import psycopg

    from flavor_pipeline.database import with_dbname

    with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
        c.execute("select pg_advisory_lock(%s)", (CLUSTER_LOCK_KEY,))
        try:
            yield
        finally:
            c.execute("select pg_advisory_unlock(%s)", (CLUSTER_LOCK_KEY,))


def ensure_stub_roles(admin: str) -> list[str]:
    """Create the auth stub roles that are missing, under `cluster_lock`; return the names created."""
    import psycopg
    from psycopg import sql

    from flavor_pipeline.database import with_dbname

    created = []
    with cluster_lock(admin), psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
        for name, attrs in STUB_ROLES:
            if c.execute("select 1 from pg_roles where rolname = %s", (name,)).fetchone():
                continue
            c.execute(sql.SQL("create role {} " + attrs).format(sql.Identifier(name)))
            created.append(name)
    return created


@pytest.fixture(scope="session", autouse=True)
def _stub_roles_once():
    """Before any test: make sure the auth stub roles exist on the test server (no-op without a reachable server;
    the database tests then skip or fail on their own)."""
    import psycopg

    admin = _admin_url()
    if admin:
        # unreachable server or no CREATEROLE right: the database tests and test_parallel_migrate.py report it
        with contextlib.suppress(psycopg.Error):
            ensure_stub_roles(admin)
    yield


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
