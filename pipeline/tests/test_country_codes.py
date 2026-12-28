"""#264: the country codes of the new rows from the research side file (AC-11-56), CLAUDE.md spec rule 4.

`flavor-pipeline load-country-codes --file <csv> --manifest <file>` (module `flavor_pipeline.country_codes`,
`load_country_codes(url, file, manifest)`, refusals raise `CountryCodeError`) refuses the file unless: the path is
not one git would commit; its sha256 equals its manifest entry; one row per dish_id; every country_source is one of
concept, version, curated, subregion, shared; every non-blank code is in raw.countries; a blank code only with
shared. It upserts the rows into raw.relabel_country_codes. In dbt the precedence is: reviewed dish-origins row >
non-blank catalog-meta code (the dish's or its concept's catalog code) > side file > the #258 loader's rule.
The error-severity dbt test `assert_catalog_dish_has_country` fails when any `source = catalog` dish has no code and
is not `shared` (widened to every catalog dish by AC-11-61, #306).

Synthetic fixture data only (fixtures/country_codes/README.md).
"""

import csv
import hashlib
import json
import os
import shutil
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import FIXTURES, STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_relabel_catalog_safety import _admin_url, _relabel

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt, target_dir
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

CC_FIXTURE = FIXTURES / "country_codes" / "full_v24"
CC_FILE = "country_codes_v24_new.csv"
CC_MANIFEST = "MANIFEST_country_codes.sha256"
COLUMNS = ["dish_id", "country_code", "country_source", "note"]
CHECK = "assert_catalog_dish_has_country"
DRAFT_CHECKS = ("assert_composition_draft_complete", "assert_dietary_draft_never_permissive")


def _cc():
    try:
        from flavor_pipeline import country_codes
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.country_codes (#264 load-country-codes) does not exist yet: {e}")
    return country_codes


def make_delivery(dest: Path, edit=None, manifest_sha: str | None = None) -> tuple[Path, Path]:
    """Copy the fixture outside the repo; with `edit(rows)` rewrite the CSV and a fresh manifest for it."""
    folder = dest / "full_v24"
    folder.mkdir(parents=True, exist_ok=True)
    f, m = folder / CC_FILE, folder / CC_MANIFEST
    if edit is None:
        shutil.copyfile(CC_FIXTURE / CC_FILE, f)
    else:
        with (CC_FIXTURE / CC_FILE).open(newline="", encoding="utf-8") as src:
            rows = list(csv.DictReader(src))
        edit(rows)
        with f.open("w", newline="", encoding="utf-8") as out:
            w = csv.DictWriter(out, fieldnames=COLUMNS, lineterminator="\n")
            w.writeheader()
            w.writerows(rows)
    sha = manifest_sha or hashlib.sha256(f.read_bytes()).hexdigest()
    m.write_text(f"{sha}  full_v24/{CC_FILE}\n", encoding="utf-8")
    return f, m


def _raw(url: str) -> dict[str, tuple]:
    with psycopg.connect(url) as c:
        return {r[0]: r[1:] for r in c.execute(
            "select dish_id, country_code, country_source from raw.relabel_country_codes").fetchall()}


# ------------------------------------------------------------------------------- fixture guard and CLI


def test_fixture_manifest_matches_the_committed_file():
    sha = hashlib.sha256((CC_FIXTURE / CC_FILE).read_bytes()).hexdigest()
    assert (CC_FIXTURE / CC_MANIFEST).read_text(encoding="utf-8").split()[0] == sha


def test_cli_has_a_load_country_codes_command():
    from flavor_pipeline import cli

    sub = next(a for a in cli.build_parser()._actions if a.dest == "cmd")
    assert "load-country-codes" in sub.choices, "flavor-pipeline load-country-codes (#264) is missing"
    opts = {o for a in sub.choices["load-country-codes"]._actions for o in a.option_strings}
    assert {"--file", "--manifest", "--database-url"} <= opts


def test_cli_refuses_a_committable_path(capsys):
    """AC-11-56: the side file is passed from outside the repo; a path git would commit is refused."""
    from flavor_pipeline import cli

    test_cli_has_a_load_country_codes_command()
    code = cli.main(["load-country-codes", "--database-url", "postgresql://127.0.0.1:1/none",
                     "--file", str(CC_FIXTURE / CC_FILE), "--manifest", str(CC_FIXTURE / CC_MANIFEST)])
    assert code != 0
    err = capsys.readouterr().err.lower()
    assert "git" in err or "commit" in err


# ------------------------------------------------------------------------------- the loader


@pytest.fixture
def db_with_countries(test_db):
    migrate(test_db)
    load(test_db, STAGING_FIXTURES)
    return test_db


def test_load_upserts_the_rows(db_with_countries, tmp_path):
    cc = _cc()
    f, m = make_delivery(tmp_path / "ok")
    cc.load_country_codes(db_with_countries, f, m)
    cc.load_country_codes(db_with_countries, f, m)  # loading twice changes nothing
    got = _raw(db_with_countries)
    assert got == {"T-7/egg": ("JP", "version"), "T-N1/ref": ("HK", "curated"), "T-N2/ref": (None, "shared"),
                   "T-6/ref": (None, "shared"), "T-1/ref": ("CN", "curated")}


def _dup(rows):
    rows.append(dict(rows[0]))


def _bad_source(rows):
    rows[0]["country_source"] = "guessed"


def _unknown_code(rows):
    rows[0]["country_code"] = "ZZ"


def _blank_not_shared(rows):
    rows[0]["country_code"] = ""
    rows[0]["country_source"] = "concept"


REFUSED = {"duplicate_id": _dup, "unknown_country_source": _bad_source, "unknown_code": _unknown_code,
           "blank_code_not_shared": _blank_not_shared}


@pytest.mark.parametrize("case", sorted(REFUSED))
def test_load_refuses_a_bad_file_and_writes_nothing(db_with_countries, tmp_path, case):
    """AC-11-56: one row per dish_id, country_source enum, code in raw.countries, blank only with shared."""
    cc = _cc()
    f, m = make_delivery(tmp_path / case, edit=REFUSED[case])
    with pytest.raises(cc.CountryCodeError):
        cc.load_country_codes(db_with_countries, f, m)
    assert _raw(db_with_countries) == {}


def test_load_refuses_a_sha256_mismatch(db_with_countries, tmp_path):
    cc = _cc()
    f, m = make_delivery(tmp_path / "sha", manifest_sha="1" * 64)
    with pytest.raises(cc.CountryCodeError):
        cc.load_country_codes(db_with_countries, f, m)
    assert _raw(db_with_countries) == {}


def test_load_refuses_a_file_missing_from_the_manifest(db_with_countries, tmp_path):
    cc = _cc()
    f, m = make_delivery(tmp_path / "unlisted")
    m.write_text("2" * 64 + "  full_v24/other.csv\n", encoding="utf-8")
    with pytest.raises(cc.CountryCodeError):
        cc.load_country_codes(db_with_countries, f, m)


# ------------------------------------------------------------------------------- precedence in dbt


def _results() -> dict[str, str]:
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"].split(".")[2]: r["status"] for r in results["results"]}


@pytest.fixture(scope="module")
def placed(tmp_path_factory):
    """The fixture catalog + the plain relabel fixture + the side file, built and published; the check run alone."""
    from flavor_pipeline.database import with_dbname

    rl = _relabel()
    cc = _cc()
    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_country"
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
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel")))
        assert run_dbt(["build", "--exclude", CHECK, *DRAFT_CHECKS], url) == 0
        with psycopg.connect(url) as c:
            before = {r[0]: r[1:] for r in c.execute(
                "select dish_id, country_code, source from marts.dim_dish").fetchall()}
        cc.load_country_codes(url, *make_delivery(tmp_path_factory.mktemp("cc")))
        assert run_dbt(["build", "--exclude", CHECK, *DRAFT_CHECKS], url) == 0
        code = run_dbt(["test", "--select", CHECK], url)
        results = _results()
        pub.publish(url, gates_exit_code=0)
        yield {"admin": admin, "name": name, "url": url, "before": before, "check": results.get(CHECK, "did not run"),
               "check_code": code}
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _place(url: str, schema: str = "marts", table: str = "dim_dish") -> dict[str, tuple]:
    with psycopg.connect(url) as c:
        cols = "dish_id, country_code, country_source" if schema == "marts" else "dish_id, country_code"
        return {r[0]: r[1:] for r in c.execute(
            sql.SQL("select " + cols + " from {}").format(sql.Identifier(schema, table))).fetchall()}


def test_side_file_never_overwrites_a_non_blank_catalog_code(placed):
    """AC-11-56: T-1/ref keeps its catalog code JP; T-7/egg keeps its concept's catalog code TW (source concept)."""
    got = _place(placed["url"])
    assert got["T-1/ref"][0] == "JP"
    assert got["T-7/egg"] == ("TW", "concept")
    assert _place(placed["url"], "public", "dishes")["T-1/ref"] == ("JP",)


def test_side_file_replaces_the_loader_rule_for_new_rows(placed):
    """AC-11-56: T-N1/ref had the loader's rule code (TW: the relabel fixture gives it subregion Taiwan, and the #258
    loader rule takes the subregion first); the side file's HK (curated) replaces it."""
    assert placed["before"]["T-N1/ref"][0] == "TW"
    assert _place(placed["url"])["T-N1/ref"] == ("HK", "curated")
    assert _place(placed["url"], "public", "dishes")["T-N1/ref"] == ("HK",)


def test_side_file_fills_a_blank_catalog_code_and_keeps_shared_null(placed):
    """AC-11-56: T-6/ref (catalog, no code) takes the side file's shared row: code null, source shared; T-N2/ref the
    same."""
    got = _place(placed["url"])
    assert placed["before"]["T-6/ref"][0] is None
    assert got["T-6/ref"] == (None, "shared")
    assert got["T-N2/ref"] == (None, "shared")


def test_dishes_without_a_side_file_row_keep_their_place(placed):
    """AC-11-56: every dish the side file does not list keeps the code it had before the load."""
    got = _place(placed["url"])
    listed = {"T-7/egg", "T-N1/ref", "T-N2/ref", "T-6/ref", "T-1/ref"}
    assert {d: v[0] for d, v in got.items() if d not in listed} == \
        {d: v[0] for d, v in placed["before"].items() if d not in listed}


def test_dim_dish_has_country_source(placed):
    """AC-11-56, spec rule 4: dim_dish carries country_source next to country_code."""
    with psycopg.connect(placed["url"]) as c:
        cols = [r[0] for r in c.execute("select column_name from information_schema.columns "
                                        "where table_schema = 'marts' and table_name = 'dim_dish'").fetchall()]
    assert "country_source" in cols


def test_country_check_is_error_severity_and_passes_after_the_side_file(placed):
    """AC-11-56: `assert_catalog_dish_has_country` passes when every catalog dish has a code or is shared."""
    assert placed["check"] == "pass"
    assert placed["check_code"] == 0
    manifest = json.loads((target_dir() / "manifest.json").read_text(encoding="utf-8"))
    node = next(n for n in manifest["nodes"].values() if n["resource_type"] == "test" and n["name"] == CHECK)
    assert node["config"]["severity"].lower() == "error"


@pytest.fixture
def country_clone(placed):
    from flavor_pipeline.database import with_dbname

    name = f"fh_test_{uuid.uuid4().hex[:8]}_cbroken"
    with psycopg.connect(placed["admin"], autocommit=True) as c:
        c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name),
                                                                    sql.Identifier(placed["name"])))
    try:
        yield with_dbname(placed["admin"], name)
    finally:
        with psycopg.connect(placed["admin"], autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def test_country_check_fails_on_a_listed_catalog_dish_without_a_code(country_clone):
    """AC-11-56: a catalog dish the side file lists (T-1/ref) with a null code that is not shared fails the check."""
    with psycopg.connect(country_clone, autocommit=True) as c:
        assert c.execute("update marts.dim_dish set country_code = null, country_source = 'concept' "
                         "where dish_id = 'T-1/ref'").rowcount == 1
    code = run_dbt(["test", "--select", CHECK], country_clone)
    assert _results().get(CHECK) == "fail"
    assert code != 0


def test_country_check_fails_on_a_switched_dish_without_a_code(country_clone):
    """AC-11-56 (coordinator 2026-12-26): a dish that was relabel_pending and is now `source = catalog` (switched),
    not listed in the side file, with no code and a non-shared source fails the check."""
    with psycopg.connect(country_clone, autocommit=True) as c:
        c.execute("delete from raw.relabel_country_codes where dish_id = 'T-7/egg'")
        assert c.execute("update marts.dim_dish set source = 'catalog', country_code = null, "
                         "country_source = 'region' where dish_id = 'T-7/egg'").rowcount == 1
    code = run_dbt(["test", "--select", CHECK], country_clone)
    assert _results().get(CHECK) == "fail"
    assert code != 0


def test_country_check_fails_on_an_older_catalog_dish_not_in_the_side_file(country_clone):
    """AC-11-56 widened by AC-11-61 (#306, coordinator default 2026-12-28): the check covers every `source = catalog`
    dish, so an older catalog dish the side file does not list (T-6/ref) with a null code and no `shared` source now
    fails it, and the publish stops (AC-11-08). Old rule (2026-12-26): such a dish was exempt."""
    with psycopg.connect(country_clone, autocommit=True) as c:
        assert c.execute("delete from raw.relabel_country_codes where dish_id = 'T-6/ref'").rowcount == 1
        assert c.execute("update marts.dim_dish set country_code = null, country_source = null "
                         "where dish_id = 'T-6/ref'").rowcount == 1
    code = run_dbt(["test", "--select", CHECK], country_clone)
    assert _results().get(CHECK) == "fail"
    assert code != 0
    with pytest.raises(pub.PublishError):
        pub.publish(country_clone, gates_exit_code=code)


def test_country_check_fails_on_a_blank_code_catalog_dish(country_clone):
    """AC-11-56 widened: a blank (spaces only) country_code on any catalog dish without `shared` fails the check."""
    with psycopg.connect(country_clone, autocommit=True) as c:
        c.execute("delete from raw.relabel_country_codes where dish_id = 'T-2/ref'")
        assert c.execute("update marts.dim_dish set country_code = '  ', country_source = 'prototype' "
                         "where dish_id = 'T-2/ref'").rowcount == 1
    code = run_dbt(["test", "--select", CHECK], country_clone)
    assert _results().get(CHECK) == "fail"
    assert code != 0


def test_country_check_still_passes_a_shared_catalog_dish_without_a_code(country_clone):
    """AC-11-56 widened: a catalog dish not in the side file with a null code and `country_source = shared` passes."""
    with psycopg.connect(country_clone, autocommit=True) as c:
        assert c.execute("delete from raw.relabel_country_codes where dish_id = 'T-6/ref'").rowcount == 1
        assert c.execute("update marts.dim_dish set country_code = null, country_source = 'shared' "
                         "where dish_id = 'T-6/ref'").rowcount == 1
    code = run_dbt(["test", "--select", CHECK], country_clone)
    assert _results().get(CHECK) == "pass"
    assert code == 0


def test_country_check_ignores_a_pending_dish_without_a_code(country_clone):
    """AC-11-56: the check covers `source = catalog` dishes only (a pending dish is hidden and the gate refuses it)."""
    with psycopg.connect(country_clone, autocommit=True) as c:
        assert c.execute("update marts.dim_dish set country_code = null, country_source = null "
                         "where source = 'relabel_pending' and dish_id = 'T-7/egg'").rowcount == 1
    code = run_dbt(["test", "--select", CHECK], country_clone)
    assert _results().get(CHECK) == "pass"
    assert code == 0
