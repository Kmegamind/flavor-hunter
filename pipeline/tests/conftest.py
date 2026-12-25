import os
import shutil
import tempfile
import uuid
from pathlib import Path

import pytest


def pytest_configure(config):
    """Under pytest-xdist (`-n 4` in CI) every worker gets its own dbt target and log folders, so two workers' dbt
    runs never overwrite each other's manifest.json or run_results.json (read through `dbt.target_dir()`)."""
    worker = os.environ.get("PYTEST_XDIST_WORKER")
    if worker:
        base = Path(tempfile.gettempdir()) / f"fh-dbt-{os.getpid()}-{worker}"
        os.environ["DBT_TARGET_PATH"] = str(base / "target")
        os.environ["DBT_LOG_PATH"] = str(base / "logs")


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
