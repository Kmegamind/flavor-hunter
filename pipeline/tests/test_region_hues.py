"""#235 (AC-11-41): region tile hues, from the seed file to `public.dishes.region_tile_hue`.

The seed `data/seed/places/region_hues.csv` (dbt seed `region_hues`, columns `region`, `tile_hue`, `note`) gives one
hue per cuisine region. These tests do not check any particular hue (the values are a design choice that lives only
in the seed file); they check the rules around it:

- the file: the three columns, every hue an integer 0-359, every region once;
- `dbt build` on the staging fixtures + the relabel fixture (so `relabel_pending` dishes are included) loads the seed
  and every test that reads it passes; a hue outside 0-359 or null, a null or repeated region, and a
  `marts.dim_dish.region` without a seed row (a `relabel_pending` dish included) each fail an error-severity test,
  while a seed region with no dish only warns;
- `marts.dim_dish` and, after the publish, `public.dishes` carry `region_tile_hue` (smallint, check 0-359) equal to
  the seed hue of the dish's region, with an allowed null rate of 0 (CLAUDE.md spec rule 4).

The broken cases change rows of a copy of the clean build directly (synthetic values only) and run
`dbt test --select region_hues`: dbt's default (eager) indirect selection runs every test that reads the seed,
including the check that joins `marts.dim_dish` to it, without reloading the seed from the file.
"""

import csv
import json
import os
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import make_relabel_delivery
from psycopg import sql

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt, target_dir
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

HERE = Path(__file__).parent
REPO = HERE.parents[1]
STAGING_FIXTURES = HERE / "fixtures" / "staging"
SEED_FILE = REPO / "data" / "seed" / "places" / "region_hues.csv"
SEED_NODE = "seed.flavor_hunter.region_hues"
# A region name no fixture dish and no real catalog dish has (synthetic).
NOWHERE = "Testland Synthetic Region"


def _admin_url() -> str | None:
    from flavor_pipeline.database import resolve_database_url

    if os.environ.get("FH_TEST_DATABASE_URL"):
        return os.environ["FH_TEST_DATABASE_URL"]
    try:
        return resolve_database_url()
    except LookupError:
        return None


def _results() -> dict[str, dict]:
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"]: r for r in results["results"]}


def _seed_tests(nodes: dict) -> dict[str, dict]:
    """Every dbt test that reads the region_hues seed, by unique id."""
    return {uid: n for uid, n in nodes.items()
            if n["resource_type"] == "test" and SEED_NODE in n.get("depends_on", {}).get("nodes", [])}


# ----------------------------------------------------------------------------------------------- the seed file


def test_seed_file_has_one_integer_hue_0_359_per_region():
    """AC-11-41: columns region, tile_hue, note; every hue an integer 0-359; every region once and non-empty."""
    assert SEED_FILE.exists(), f"{SEED_FILE.relative_to(REPO)} does not exist yet"
    with SEED_FILE.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        header = reader.fieldnames
        rows = list(reader)
    assert header == ["region", "tile_hue", "note"]
    assert rows, "the seed file has no rows"
    regions = [r["region"] for r in rows]
    assert all(r.strip() for r in regions), "a seed row has an empty region"
    assert len(regions) == len(set(regions)), "a region appears more than once"
    for r in rows:
        assert r["tile_hue"].strip().lstrip("-").isdigit(), f"{r['region']}: hue {r['tile_hue']!r} is not an integer"
        assert 0 <= int(r["tile_hue"]) <= 359, f"{r['region']}: hue {r['tile_hue']} is outside 0-359"


# ------------------------------------------------------------------------------------- the built fixture database


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    """(admin url, database name, dbt exit code, results, manifest nodes): staging fixtures + relabel fixture after
    one `dbt build`, then the publish (only when the build passed)."""
    from flavor_pipeline import relabel as rl
    from flavor_pipeline.database import with_dbname

    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_hues"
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
        code = run_dbt(["build"], url)
        results = _results()
        nodes = json.loads((target_dir() / "manifest.json").read_text(encoding="utf-8"))["nodes"]
        if code == 0:
            pub.publish(url, gates_exit_code=0)
        yield admin, name, code, results, nodes
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


@pytest.fixture
def built_url(built):
    from flavor_pipeline.database import with_dbname

    admin, name, code, _, _ = built
    assert code == 0, "dbt build failed on the fixture catalog + relabel fixture"
    return with_dbname(admin, name)


@pytest.fixture
def clone(built):
    from flavor_pipeline.database import with_dbname

    admin, template, code, _, _ = built
    assert code == 0, "the clean fixture build must pass before broken rows can prove anything"
    name = f"fh_test_{uuid.uuid4().hex[:8]}_huesbroken"
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name), sql.Identifier(template)))
    try:
        yield with_dbname(admin, name)
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def test_dbt_seed_region_hues_loads_the_file(built):
    """AC-11-41: the dbt seed `region_hues` is part of the build and loads every row of the file, hue as an
    integer type (a non-integer hue in the file cannot load)."""
    from flavor_pipeline.database import with_dbname

    admin, name, _, results, _ = built
    assert results.get(SEED_NODE, {}).get("status") == "success", "dbt seed region_hues did not run"
    with SEED_FILE.open(newline="", encoding="utf-8") as f:
        n_file = sum(1 for _ in csv.DictReader(f))
    with psycopg.connect(with_dbname(admin, name)) as c:
        assert c.execute("select count(*) from seeds.region_hues").fetchone()[0] == n_file
        dtype = c.execute(
            "select data_type from information_schema.columns "
            "where table_schema = 'seeds' and table_name = 'region_hues' and column_name = 'tile_hue'").fetchone()
    assert dtype is not None and dtype[0] in ("smallint", "integer", "bigint")


def test_clean_build_passes_and_runs_the_region_hue_tests(built):
    """AC-11-41: the fixture catalog (with relabel_pending dishes) builds; every error-severity test reading the seed
    passed. The fixture catalog uses only a few of the seed's regions, so the warn-only 'seed region with no dish'
    check warns there, and the build still passes (test change request 1, accepted 2026-12-26)."""
    _, _, code, results, nodes = built
    tests = _seed_tests(nodes)
    assert tests, "no dbt test reads the region_hues seed"
    expected = {uid: "warn" if n["config"]["severity"].lower() == "warn" else "pass" for uid, n in tests.items()}
    assert {uid: results.get(uid, {}).get("status", "did not run") for uid in tests} == expected
    assert code == 0


def test_region_hue_tests_are_error_severity_except_the_unused_region_warning(built):
    """AC-11-41: the checks stop the build; only the 'seed region with no dish' check warns. Exactly one warn-severity
    test reads the seed, and every other test reading it is error severity."""
    _, _, _, _, nodes = built
    severity = {uid: n["config"]["severity"].lower() for uid, n in _seed_tests(nodes).items()}
    assert sorted(severity.values()).count("warn") == 1, severity
    assert set(severity.values()) == {"error", "warn"}, severity


# Each case: SQL on a copy of the clean build (synthetic values) that must make a region-hue test fail.
BROKEN = {
    "hue_360": ["update seeds.region_hues set tile_hue = 360 "
                "where region = (select min(region) from seeds.region_hues)"],
    "hue_negative": ["update seeds.region_hues set tile_hue = -1 "
                     "where region = (select min(region) from seeds.region_hues)"],
    "hue_null": ["update seeds.region_hues set tile_hue = null "
                 "where region = (select min(region) from seeds.region_hues)"],
    "region_null": ["insert into seeds.region_hues (region, tile_hue, note) values (null, 100, 'synthetic')"],
    "region_repeated": ["insert into seeds.region_hues (region, tile_hue, note) "
                        "select region, (tile_hue + 180) % 360, 'synthetic' from seeds.region_hues "
                        "order by region limit 1"],
    "dish_region_without_seed_row": [f"update marts.dim_dish set region = '{NOWHERE}' "
                                     "where dish_id = (select min(dish_id) from marts.dim_dish "
                                     "where source = 'catalog')"],
    "used_region_seed_row_deleted": ["delete from seeds.region_hues "
                                     "where region = (select min(region) from marts.dim_dish)"],
    "relabel_pending_region_without_seed_row": [f"update marts.dim_dish set region = '{NOWHERE}' "
                                                "where source = 'relabel_pending'"],
}


@pytest.mark.parametrize("case", list(BROKEN))
def test_broken_region_hue_rows_fail_an_error_severity_test(clone, case):
    """AC-11-41: each break stops the build (exit code non-zero, at least one region-hue test failed)."""
    with psycopg.connect(clone, autocommit=True) as c:
        for stmt in BROKEN[case]:
            assert c.execute(stmt).rowcount > 0, f"{case}: statement changed no row: {stmt[:80]}"
    code = run_dbt(["test", "--select", "region_hues"], clone)
    results = _results()
    failed = [uid for uid, r in results.items() if r["status"] in ("fail", "error")]
    assert failed, f"{case}: no region-hue test failed"
    assert code != 0, f"{case}: dbt test exited 0"


def test_a_seed_region_with_no_dish_only_warns(clone):
    """AC-11-41: a seed row whose region no dish has is a warning, not a stop."""
    with psycopg.connect(clone, autocommit=True) as c:
        c.execute("insert into seeds.region_hues (region, tile_hue, note) values (%s, 123, 'synthetic')", (NOWHERE,))
    code = run_dbt(["test", "--select", "region_hues"], clone)
    statuses = [r["status"] for r in _results().values()]
    assert "warn" in statuses, statuses
    assert not any(s in ("fail", "error") for s in statuses), statuses
    assert code == 0


# ---------------------------------------------------------------------------------- marts and the published table


def _hue_mismatches(conn: psycopg.Connection, table: str) -> list[tuple]:
    return conn.execute(sql.SQL(
        "select d.dish_id, d.region, d.region_tile_hue, s.tile_hue from {} d "
        "left join seeds.region_hues s on s.region = d.region "
        "where d.region_tile_hue is null or s.tile_hue is null or d.region_tile_hue <> s.tile_hue "
        "order by d.dish_id").format(table)).fetchall()


def test_dim_dish_carries_the_seed_hue_for_every_dish_including_relabel_pending(built_url):
    """AC-11-41: marts.dim_dish.region_tile_hue = the seed hue of the dish's region; null rate 0."""
    with psycopg.connect(built_url) as c:
        n, n_pending = c.execute(
            "select count(*), count(*) filter (where source = 'relabel_pending') from marts.dim_dish").fetchone()
        assert n > 0 and n_pending > 0, "the fixture build should have catalog and relabel_pending dishes"
        assert _hue_mismatches(c, sql.Identifier("marts", "dim_dish")) == []


def test_published_dishes_have_a_non_null_region_tile_hue_equal_to_the_seed(built_url):
    """AC-11-41 + CLAUDE.md spec rule 4: after the publish every public.dishes row has region_tile_hue (allowed null
    rate 0), equal to the seed hue of its region; the column is a smallint."""
    with psycopg.connect(built_url) as c:
        n = c.execute("select count(*) from public.dishes").fetchone()[0]
        assert n > 0, "the publish wrote no dishes"
        nulls = c.execute("select count(*) from public.dishes where region_tile_hue is null").fetchone()[0]
        assert nulls == 0, f"{nulls} of {n} published dishes have no region_tile_hue"
        assert _hue_mismatches(c, sql.Identifier("public", "dishes")) == []
        dtype = c.execute(
            "select data_type from information_schema.columns "
            "where table_schema = 'public' and table_name = 'dishes' and column_name = 'region_tile_hue'").fetchone()
    assert dtype == ("smallint",)


@pytest.mark.parametrize("bad", [360, -1])
def test_public_dishes_rejects_a_hue_outside_0_359(built_url, bad):
    """AC-11-41: the migration's check constraint keeps the app table in 0-359."""
    with psycopg.connect(built_url) as c:
        dish_id = c.execute("select min(dish_id) from public.dishes").fetchone()[0]
        assert dish_id is not None
        with pytest.raises(psycopg.errors.CheckViolation):
            c.execute("update public.dishes set region_tile_hue = %s where dish_id = %s", (bad, dish_id))
        c.rollback()
