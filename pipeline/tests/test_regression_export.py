"""#280 (AC-12-21): the catalog file for `npm run eval:regression`, written by the pipeline.

`flavor-pipeline export-regression-catalog --benchmarks <file> --benchmarks-sha256 <hex> [--out <file>]` writes one
`flavor-hunter-regression-catalog/1` JSON document, the format apps/web/scripts/taste-regression.ts reads:

  {"format": "flavor-hunter-regression-catalog/1",
   "rows": [ {TodayRow fields (apps/web/src/engine/today/slots.ts), "eligibility": Dish (src/engine/types.ts)}, ...],
   "benchmarks": {"<version_id>": {"<slot>": ["<value>", ...], ...}, ...}}

What these tests pin (interface of flavor_pipeline.regression_export):
- EXPORT_FORMAT, RegressionExportError, DEFAULT_OUT (inside the repo, git-ignored), check_output_path(out) (refuses a
  path git would commit, like export-study), export_regression_catalog(url, out, benchmarks=<path>,
  benchmarks_sha256=<hex>) returning a summary with no dish rows.
- rows come from the published catalog (`public.dishes`, the table the app reads, AC-11-42), one per version row,
  with the layer-3 slots as AC-12-13 defines them: pattern = pattern; carrier = carrier; main = main_ingredient;
  main_plain = main_ingredient|main_seasoned; pattern_carrier = pattern|carrier; texture = crisp_element;
  format = eat_format (the "|" join is the engine's, tests/taste/fixtures.ts); aroma is read by the engine from
  flavour_sources; family = eat_format + "\u00b7" + main_ingredient, or eat_format alone for `varies` (AC-12-23).
- A published dish with a null layer-3 slot input stops the export, and the error names the count
  (coordinator default 2026-12-25, .agent-handoff/280/owner-answers.md answer 3).
- Dietary statuses reach `eligibility.dietary` unchanged (07: the export never makes a dish look safer).
- The benchmark slot values come from a separate file, never from the current catalog (otherwise check (c) would
  always pass). The benchmarks are PRIVATE (answer 5, final: they likely come from the owner's own taste test): the
  file is a required path argument, outside what git would commit (a committable path is refused), its sha256 must
  equal the hex given with `--benchmarks-sha256`, and it holds format `flavor-hunter-regression-benchmarks/1` with
  exactly 7 benchmarks of the 8 slots each. Every one of these input checks runs before the database is touched.
  No benchmark file lives in the repo; these tests write a synthetic one to a temp folder.

The database tests use a throwaway fh_test_* database with every migration, the staging fixture catalog and the
synthetic relabel fixture (fixtures/relabel/full_v24, invented `T-*` dishes) published. Expected values are written
by hand from those fixture rows.
"""

import hashlib
import json
import os
import subprocess
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql

from flavor_pipeline import cli
from flavor_pipeline.database import REPO_ROOT

SLOT_NAMES = ("pattern_carrier", "main_plain", "pattern", "carrier", "main", "aroma", "texture", "format")
FLAVOUR_DIMENSIONS = ("sweet", "salty", "sour_citrus", "sour_ferment", "umami", "richness", "chili_heat",
                      "warm_earthy_spice", "herbaceous_green", "allium_pungent", "hardness", "elasticity",
                      "fracturability", "adhesiveness_viscosity", "serving_temp", "funky_ferment", "bitter")
SOURCE_FAMILIES = ("citrusy", "fruity", "herbal", "roasted_smoky", "spicy_warm", "nutty", "mushroom", "caramel",
                   "cheesy", "dairy_cream", "coconut", "numbing", "marine", "fermented_bean", "pickled", "pungent_funk")
DIETARY_RULES = ("vegetarian", "vegan", "halal", "pork_free", "dairy_free", "egg_free", "fish_free",
                 "shellfish_free", "tree_nut_free", "peanut_free", "gluten_free", "soy_free", "sesame_free")
DOT = "\u00b7"  # the family separator of AC-12-23
NO_SERVER = "postgresql://nobody@127.0.0.1:1/none"  # reaching it would be a connection error, not a refusal


def _rx():
    try:
        from flavor_pipeline import regression_export
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.regression_export (the #280 exporter) does not exist yet: {e}")
    return regression_export


def _slots(pattern_carrier, main_plain, pattern, carrier, main, aroma, texture, fmt) -> dict:
    return {"pattern_carrier": pattern_carrier, "main_plain": main_plain, "pattern": pattern, "carrier": carrier,
            "main": main, "aroma": aroma, "texture": texture, "format": fmt}


# 7 synthetic benchmarks. The values deliberately differ from what the fixture catalog holds for T-7/ref and
# T-3/ref, so a test can tell a value copied from the file from a value read from the catalog.
RECORDED = {
    "T-7/ref": _slots(["recorded_pattern|recorded_carrier"], ["recorded_main|plain"], ["recorded_pattern"],
                      ["recorded_carrier"], ["recorded_main"], ["fruity"], ["recorded_texture"], ["recorded_format"]),
    "T-3/ref": _slots(["p|c"], ["m|carried"], ["p"], ["c"], ["m"], [], ["t"], ["f"]),
    **{f"XB-{i}/ref": _slots([f"p{i}|c{i}"], [f"m{i}|carried"], [f"p{i}"], [f"c{i}"], [f"m{i}"], ["herbal"], ["none"],
                             [f"f{i}"]) for i in range(1, 6)},
}
assert len(RECORDED) == 7


def _write_benchmarks(path: Path, benchmarks: dict | None = None, fmt: str = "flavor-hunter-regression-benchmarks/1"):
    """Write a benchmark file; return its sha256 hex."""
    path.write_text(json.dumps({"format": fmt, "benchmarks": RECORDED if benchmarks is None else benchmarks}),
                    encoding="utf-8")
    return hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.fixture
def recorded(tmp_path) -> tuple[Path, str]:
    p = tmp_path / "benchmarks.json"
    return p, _write_benchmarks(p)


# ------------------------------------------------------------------------------------------------ no database


def test_format_name_matches_the_runner():
    assert _rx().EXPORT_FORMAT == "flavor-hunter-regression-catalog/1"
    runner = (REPO_ROOT / "apps" / "web" / "scripts" / "taste-regression.ts").read_text(encoding="utf-8")
    assert f'"{_rx().EXPORT_FORMAT}"' in runner


def test_default_output_is_inside_the_repo_and_git_ignored():
    out = Path(_rx().DEFAULT_OUT)
    assert out.is_relative_to(REPO_ROOT)
    assert subprocess.run(["git", "check-ignore", "-q", str(out)], cwd=REPO_ROOT, check=False).returncode == 0


def test_output_path_guard_refuses_a_path_git_would_commit(tmp_path):
    rx = _rx()
    rx.check_output_path(REPO_ROOT / "data" / "staging" / "regression" / "catalog.json")  # git-ignored
    rx.check_output_path(tmp_path / "catalog.json")  # outside the repo
    with pytest.raises(rx.RegressionExportError, match="git-ignored"):
        rx.check_output_path(REPO_ROOT / "docs" / "regression-catalog.json")
    # an in-repo name that starts with ".." is inside the repo, not outside it
    with pytest.raises(rx.RegressionExportError, match="git-ignored"):
        rx.check_output_path(REPO_ROOT / "..notes" / "regression-catalog.json")


def test_no_benchmark_file_is_kept_in_the_repo():
    """Answer 5 (final): the benchmarks are private; the module names no default benchmark file."""
    assert not hasattr(_rx(), "DEFAULT_BENCHMARKS")
    tracked = subprocess.run(["git", "ls-files"], cwd=REPO_ROOT, capture_output=True, text=True, check=True).stdout
    for f in tracked.splitlines():
        p = REPO_ROOT / f
        if f.endswith(".json") and p.is_file():
            assert "flavor-hunter-regression-benchmarks/1" not in p.read_text(encoding="utf-8", errors="replace"), f


def test_cli_requires_the_benchmark_path_and_its_sha256(tmp_path, recorded):
    _rx()
    path, digest = recorded
    out = str(tmp_path / "c.json")
    with pytest.raises(SystemExit) as e:
        cli.main(["export-regression-catalog", "--database-url", NO_SERVER, "--out", out,
                  "--benchmarks-sha256", digest])
    assert e.value.code == 2
    with pytest.raises(SystemExit) as e:
        cli.main(["export-regression-catalog", "--database-url", NO_SERVER, "--out", out, "--benchmarks", str(path)])
    assert e.value.code == 2


def test_cli_refuses_a_tracked_output_path_before_reading_the_database(recorded, capsys):
    path, digest = recorded
    _rx()
    out = REPO_ROOT / "docs" / "regression-catalog.json"
    code = cli.main(["export-regression-catalog", "--database-url", NO_SERVER, "--out", str(out),
                     "--benchmarks", str(path), "--benchmarks-sha256", digest])
    assert code == 1
    assert not out.exists()
    err = capsys.readouterr().err
    assert "git-ignored" in err and "cannot connect" not in err


def test_cli_refuses_a_committable_benchmark_path_before_reading_it_or_the_database(tmp_path, capsys):
    _rx()
    bench = REPO_ROOT / "docs" / "regression-benchmarks.json"  # committable; the file does not exist
    code = cli.main(["export-regression-catalog", "--database-url", NO_SERVER, "--out", str(tmp_path / "c.json"),
                     "--benchmarks", str(bench), "--benchmarks-sha256", "0" * 64])
    assert code == 1
    err = capsys.readouterr().err
    assert "git-ignored" in err and "cannot connect" not in err
    assert not (tmp_path / "c.json").exists()


def test_cli_stops_on_a_benchmark_sha256_mismatch_before_the_database(tmp_path, recorded, capsys):
    path, digest = recorded
    _rx()
    wrong = ("0" if digest[0] != "0" else "1") + digest[1:]
    code = cli.main(["export-regression-catalog", "--database-url", NO_SERVER, "--out", str(tmp_path / "c.json"),
                     "--benchmarks", str(path), "--benchmarks-sha256", wrong])
    assert code == 1
    err = capsys.readouterr().err
    assert "sha256" in err and "cannot connect" not in err
    assert not (tmp_path / "c.json").exists()


@pytest.mark.parametrize("case", ["wrong_format", "six_benchmarks", "eight_benchmarks", "missing_slot",
                                  "slot_not_a_list"])
def test_a_malformed_benchmark_file_stops_the_export_before_the_database(tmp_path, case):
    rx = _rx()
    bench = dict(RECORDED)
    fmt = "flavor-hunter-regression-benchmarks/1"
    if case == "wrong_format":
        fmt = "something-else/1"
    elif case == "six_benchmarks":
        bench.pop("XB-5/ref")
    elif case == "eight_benchmarks":
        bench["XB-6/ref"] = RECORDED["XB-1/ref"]
    elif case == "missing_slot":
        bench["XB-1/ref"] = {k: v for k, v in RECORDED["XB-1/ref"].items() if k != "texture"}
    elif case == "slot_not_a_list":
        bench["XB-1/ref"] = {**RECORDED["XB-1/ref"], "pattern": "p1"}
    path = tmp_path / "benchmarks.json"
    digest = _write_benchmarks(path, bench, fmt)
    out = tmp_path / "c.json"
    with pytest.raises(rx.RegressionExportError):
        rx.export_regression_catalog(NO_SERVER, out, benchmarks=path, benchmarks_sha256=digest)
    assert not out.exists()


def test_a_missing_benchmark_file_stops_the_export_before_the_database(tmp_path):
    rx = _rx()
    out = tmp_path / "c.json"
    with pytest.raises(rx.RegressionExportError):
        rx.export_regression_catalog(NO_SERVER, out, benchmarks=tmp_path / "no-such-file.json",
                                     benchmarks_sha256="0" * 64)
    assert not out.exists()


# ------------------------------------------------------------------------------------------------ database


def _admin_url() -> str | None:
    from flavor_pipeline.database import resolve_database_url

    if os.environ.get("FH_TEST_DATABASE_URL"):
        return os.environ["FH_TEST_DATABASE_URL"]
    try:
        return resolve_database_url()
    except LookupError:
        return None


@pytest.fixture(scope="module")
def catalog_db(tmp_path_factory):
    """Every migration; the fixture catalog loaded, built and published; then the synthetic relabel delivery loaded,
    built and published (the layer-3 slots in public.dishes)."""
    from flavor_pipeline import publish as pub
    from flavor_pipeline import relabel as rl
    from flavor_pipeline.database import with_dbname
    from flavor_pipeline.dbt import run_dbt
    from flavor_pipeline.load import load
    from flavor_pipeline.migrate import migrate

    _rx()  # a missing exporter fails fast, before the dbt builds
    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_regexport"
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
        assert run_dbt(["build"], url) == 0, "dbt build failed on the fixture catalog"
        pub.publish(url, gates_exit_code=0)
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("relabel")))
        assert run_dbt(["build"], url) == 0, "dbt build failed after the relabel load"
        pub.publish(url, gates_exit_code=0)
        yield url
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _export(url: str, out: Path, recorded: tuple[Path, str]) -> tuple[dict, dict]:
    path, digest = recorded
    summary = _rx().export_regression_catalog(url, out, benchmarks=path, benchmarks_sha256=digest)
    return json.loads(out.read_text(encoding="utf-8")), summary


def _rows(doc: dict) -> dict[str, dict]:
    return {r["version_id"]: r for r in doc["rows"]}


def test_export_writes_every_published_version_row(catalog_db, tmp_path, recorded):
    doc, summary = _export(catalog_db, tmp_path / "catalog.json", recorded)
    assert doc["format"] == "flavor-hunter-regression-catalog/1"
    with psycopg.connect(catalog_db) as c:
        ids = [r[0] for r in c.execute("select dish_id from public.dishes order by dish_id").fetchall()]
    rows = _rows(doc)
    assert len(doc["rows"]) == len(rows), "two rows share a version_id"
    # Compare as sets of ids in one order: Postgres's `order by` follows the database collation, Python's sorted() does not.
    assert sorted(rows) == sorted(ids)
    # the summary carries counts, never dish rows
    assert summary["n_rows"] == len(ids) and summary["n_benchmarks"] == 7
    assert "rows" not in summary


def test_layer3_slots_follow_ac_12_13(catalog_db, tmp_path, recorded):
    """Hand-mapped from fixtures/relabel/full_v24/staged_dishes_v2.4.csv."""
    rows = _rows(_export(catalog_db, tmp_path / "catalog.json", recorded)[0])
    t7 = rows["T-7/ref"]["slots"]
    assert {s: t7[s] for s in SLOT_NAMES if s != "aroma"} == {
        "pattern_carrier": "sweet_salty|thick_sauce", "main_plain": "pork|carried", "pattern": "sweet_salty",
        "carrier": "thick_sauce", "main": "pork", "texture": "none", "format": "rice_plate"}
    t3 = rows["T-3/ref"]["slots"]
    assert (t3["texture"], t3["main"], t3["format"]) == ("crisp_flatbread", "cheese_dairy", "plate")
    assert rows["T-N1/ref"]["slots"]["main_plain"] == "insect|plain"
    assert rows["T-N2/ref"]["slots"]["main_plain"] == "varies|carried"


def test_flavour_sources_dims_and_version_fields(catalog_db, tmp_path, recorded):
    rows = _rows(_export(catalog_db, tmp_path / "catalog.json", recorded)[0])
    t7 = rows["T-7/ref"]
    # flavour sources as delivered: caramel 0.4, spicy_warm 0.2 (the engine's aroma is then [caramel])
    assert set(t7["flavour_sources"]) <= set(SOURCE_FAMILIES)
    assert {k: v for k, v in t7["flavour_sources"].items() if v} == {"caramel": 0.4, "spicy_warm": 0.2}
    assert rows["T-3/ref"]["flavour_sources"]["cheesy"] == 0.6
    # layer 1 as delivered by the relabel
    assert set(t7["dims"]) == set(FLAVOUR_DIMENSIONS)
    assert (t7["dims"]["sweet"], t7["dims"]["salty"], t7["dims"]["umami"], t7["dims"]["hardness"]) == \
        (0.3, 0.6, 0.6, 0.2)
    # version rows (AC-11-44, AC-12-24)
    assert t7["concept_id"] == "T-7" and rows["T-7/egg"]["concept_id"] == "T-7"
    assert t7["is_common_version"] is True and rows["T-7/egg"]["is_common_version"] is False
    # meal role and meal eligibility (AC-02-05)
    assert (rows["T-1/ref"]["meal_role"], rows["T-1/ref"]["meal_eligible"]) == ("dessert", False)
    assert (rows["T-3/ref"]["meal_role"], rows["T-3/ref"]["meal_eligible"]) == ("main", True)
    assert t7["name"] == "Lu rou fan"


def test_family_follows_ac_12_23(catalog_db, tmp_path, recorded):
    rows = _rows(_export(catalog_db, tmp_path / "catalog.json", recorded)[0])
    assert rows["T-7/ref"]["family"] == f"rice_plate{DOT}pork"
    assert rows["T-3/ref"]["family"] == f"plate{DOT}cheese_dairy"
    assert rows["T-N2/ref"]["family"] == "rice_roll"  # main_ingredient varies: eat_format alone


def test_every_field_the_runner_reads_is_filled(catalog_db, tmp_path, recorded):
    """CLAUDE.md workflow: every field the tested code reads is non-null after the load."""
    rows = _rows(_export(catalog_db, tmp_path / "catalog.json", recorded)[0])
    for vid, r in rows.items():
        for key in ("concept_id", "family", "meal_role", "meal_eligible", "is_common_version", "region", "name",
                    "pop_global", "flavour_grammar", "flavour_sources", "dims", "slots", "eligibility"):
            assert r.get(key) is not None, (vid, key)
        assert "home_tier" in r and "pop_home_CN" in r and "country" in r and "make_time_min" in r, vid
        for s in SLOT_NAMES:
            if s != "aroma":
                assert isinstance(r["slots"].get(s), str) and r["slots"][s], (vid, s)
        assert all(r["dims"][d] is not None for d in FLAVOUR_DIMENSIONS), vid


def test_dietary_statuses_reach_the_runner_unchanged(catalog_db, tmp_path, recorded):
    """[safety] 07: the eligibility object carries every rule with its status as published; a dish new after the
    relabel (T-7/egg, relabel_pending) keeps statuses that hide it."""
    rows = _rows(_export(catalog_db, tmp_path / "catalog.json", recorded)[0])
    with psycopg.connect(catalog_db) as c:
        published = c.execute("select dish_id, rule, status from public.dish_dietary").fetchall()
    expected: dict[str, dict[str, str]] = {}
    for dish_id, rule, status in published:
        expected.setdefault(dish_id, {})[rule] = status
    for vid, r in rows.items():
        elig = r["eligibility"]
        assert elig["dishId"] == vid and elig["conceptId"] == r["concept_id"]
        assert elig["dietary"] == expected[vid], vid
        assert set(elig["dietary"]) == set(DIETARY_RULES), vid
    egg_statuses = set(rows["T-7/egg"]["eligibility"]["dietary"].values())
    assert not {"compatible", "omit_on_request", "variant_only"} & egg_statuses


def test_benchmarks_come_from_the_given_file_not_from_the_catalog(catalog_db, tmp_path, recorded):
    """Check (c) compares the catalog with recorded values; if the exporter filled them from the catalog, (c) could
    never fail. Changing a catalog slot changes the row, never the benchmark values."""
    first, _ = _export(catalog_db, tmp_path / "before.json", recorded)
    assert first["benchmarks"] == RECORDED

    with psycopg.connect(catalog_db) as c:
        c.execute("update public.dishes set pattern = 'mala' where dish_id = 'T-7/ref'")
    try:
        second, _ = _export(catalog_db, tmp_path / "after.json", recorded)
    finally:
        with psycopg.connect(catalog_db) as c:
            c.execute("update public.dishes set pattern = 'sweet_salty' where dish_id = 'T-7/ref'")
    t7 = _rows(second)["T-7/ref"]["slots"]
    assert (t7["pattern"], t7["pattern_carrier"]) == ("mala", "mala|thick_sauce")  # the row follows the catalog
    assert second["benchmarks"] == RECORDED  # the recorded values do not


def test_a_dish_with_a_null_layer3_slot_stops_the_export_with_the_count(catalog_db, tmp_path, recorded):
    """Answer 3: two published dishes lose one slot input each (T-1/ref pattern, T-10/ref eat_format): the export
    stops, names the count 2 and writes nothing."""
    rx = _rx()
    out = tmp_path / "catalog.json"
    with psycopg.connect(catalog_db) as c:
        c.execute("update public.dishes set pattern = null where dish_id = 'T-1/ref'")
        c.execute("update public.dishes set eat_format = null where dish_id = 'T-10/ref'")
    try:
        with pytest.raises(rx.RegressionExportError, match=r"\b2\b"):
            rx.export_regression_catalog(catalog_db, out, benchmarks=recorded[0], benchmarks_sha256=recorded[1])
    finally:
        with psycopg.connect(catalog_db) as c:
            c.execute("update public.dishes set pattern = 'sweet' where dish_id = 'T-1/ref'")
            c.execute("update public.dishes set eat_format = 'plate' where dish_id = 'T-10/ref'")
    assert not out.exists()


def test_export_refuses_a_tracked_path_and_writes_nothing(catalog_db, recorded):
    rx = _rx()
    out = REPO_ROOT / "docs" / "regression-catalog.json"
    with pytest.raises(rx.RegressionExportError, match="git-ignored"):
        rx.export_regression_catalog(catalog_db, out, benchmarks=recorded[0], benchmarks_sha256=recorded[1])
    assert not out.exists()


def test_cli_writes_the_file(catalog_db, tmp_path, recorded, capsys):
    path, digest = recorded
    out = tmp_path / "cli.json"
    code = cli.main(["export-regression-catalog", "--database-url", catalog_db, "--out", str(out),
                     "--benchmarks", str(path), "--benchmarks-sha256", digest])
    assert code == 0
    doc = json.loads(out.read_text(encoding="utf-8"))
    assert doc["format"] == "flavor-hunter-regression-catalog/1" and doc["benchmarks"] == RECORDED
    printed = capsys.readouterr().out
    assert "export-regression-catalog" in printed and str(out) in printed and catalog_db not in printed
