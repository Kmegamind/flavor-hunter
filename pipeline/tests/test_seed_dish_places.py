"""#306 Phase B: the 7 seed catalog dishes that had no country (AC-11-61, AC-11-65, AC-11-56 country bullet).

- AC-11-61: a reviewed `dish_origins.csv` row with a blank `place_code` and `origin_kind = shared`, for a dish whose
  catalog place is blank, keeps a null `country_code` and sets `country_source = shared`; the same row for a dish with
  a catalog code changes neither. The full seed has no `source = catalog` dish with a null code outside `shared`.
- AC-11-65: after the seed build the 7 dishes have exactly the listed code, source, kind and `inspired_by` order, and
  a research side file that carries other codes for them cannot change them (the seed row wins, AC-11-36).
- AC-11-56 (widened by AC-11-61): `assert_catalog_dish_has_country` passes over every `source = catalog` dish of the
  seed (0 rows). The failing case (one catalog dish with a null code and no `shared` source) is in
  test_country_codes.py.

The seed rows are real catalog data (the coordinator default 2026-12-28 in AC-11-65); the unit cases use made-up ids.
"""

import csv
import hashlib
import json
import os
import uuid
from pathlib import Path

import psycopg
import pytest
from psycopg import sql

from flavor_pipeline import cli, origins
from flavor_pipeline.config import PIPELINE_DIR
from flavor_pipeline.dbt import run_dbt, target_dir
from flavor_pipeline.staging import catalog as st_catalog

SEED = PIPELINE_DIR.parent / "data" / "seed" / "catalog"
FIXTURES = Path(__file__).parent / "fixtures"
CHECK = "assert_catalog_dish_has_country"

# AC-11-65: dish id -> (country_code, country_source, origin_kind, inspired_by in stored order)
LEVANT = ("LB", "SY", "JO", "PS")
EXPECTED = {
    "OD-DI-014/ref": ("HK", "dish_origins", "modern", ()),                       # Singapore noodles, unchanged
    "SEA-MCL-027/ref": ("LA", "dish_origins", "traditional", ()),                # Lao sticky rice
    "ME-CA-007/ref": (None, "shared", "shared", ("RU", "GE", "AM", "AZ", "KZ", "UZ")),  # Shashlik
    "ME-LEV-029/ref": (None, "shared", "shared", LEVANT),                        # Lentil soup (no TR)
    "ME-LEV-045/ref": (None, "shared", "shared", LEVANT),                        # Baba ghanoush
    "ME-LEV-047/ref": (None, "shared", "shared", LEVANT),                        # Labneh
    "ME-LEV-055/ref": (None, "shared", "shared", LEVANT),                        # Maamoul
}


def _seed_rows() -> dict[str, dict[str, str]]:
    rows = origins.load_seed(SEED / origins.SEED_FILE)
    return {r["dish_id"]: r for r in rows}


# ------------------------------------------------------------------------------- the seed file (AC-11-61, AC-11-65)


@pytest.mark.parametrize("dish_id", sorted(EXPECTED))
def test_seed_has_a_reviewed_row_for_each_of_the_seven_dishes(dish_id):
    """AC-11-65: one curated `dish_origins.csv` row per dish, with the exact place, kind and inspired_by order."""
    rows = [r for r in origins.load_seed(SEED / origins.SEED_FILE) if r["dish_id"] == dish_id]
    assert len(rows) == 1, f"{dish_id}: expected exactly one dish_origins.csv row, found {len(rows)}"
    row = rows[0]
    code, _, kind, inspired = EXPECTED[dish_id]
    assert (row["place_code"].strip() or None) == code
    assert row["origin_kind"] == kind
    assert tuple(origins.split_codes(row["inspired_by"])) == inspired
    assert row["source"] == "curated"


def test_lentil_soup_is_the_levantine_soup_without_tr():
    """AC-11-65: the seed entry is the Levantine shorbat adas (region and subregion Levant), so no TR."""
    by_id = {r["dish_id"]: r for r in st_catalog.load_csv(SEED / "dishes.csv")}
    assert (by_id["ME-LEV-029/ref"]["region"], by_id["ME-LEV-029/ref"]["subregion"]) == ("Levant", "Levant")
    assert "TR" not in origins.split_codes(_seed_rows()["ME-LEV-029/ref"]["inspired_by"])


def test_singapore_noodles_keeps_its_existing_row():
    """AC-11-65: OD-DI-014/ref keeps HK, modern, no inspired_by, version 2026-12-20."""
    row = _seed_rows()["OD-DI-014/ref"]
    assert (row["place_code"], row["origin_kind"], row["inspired_by"], row["version"]) == \
        ("HK", "modern", "", "2026-12-20")


# ------------------------------------------------------------------------------- apply_seed (AC-11-61)


def _cat(dish_id, code):
    return {"dish_id": dish_id, "country_code": code, "country_name": None if code is None else "x",
            "country_source": None if code is None else "prototype", "subregion": "National"}


def _shared_seed(dish_id):
    return {"dish_id": dish_id, "place_code": "", "subregion": "", "origin_kind": "shared",
            "inspired_by": "JP;NL", "source": "curated", "version": "seed-v1", "note": ""}


def test_blank_place_shared_row_marks_a_dish_without_a_catalog_place_shared():
    """AC-11-61: no catalog place + blank place_code + shared -> code stays null, country_source = shared."""
    rows, _ = origins.apply_seed([_cat("D-1/ref", None)], [_shared_seed("D-1/ref")])
    assert (rows[0]["country_code"], rows[0]["country_source"]) == (None, "shared")


def test_blank_place_shared_row_leaves_a_dish_with_a_catalog_code_alone():
    """AC-11-61: a blank place_code on a dish that has a catalog code changes neither the code nor its source."""
    cat = [_cat("D-2/ref", "JP")]
    rows, _ = origins.apply_seed(cat, [_shared_seed("D-2/ref")])
    assert rows == cat


def test_blank_place_row_of_another_kind_does_not_mark_shared():
    """AC-11-61: only `origin_kind = shared` marks a placeless dish shared; a diaspora row with no place does not."""
    seed = dict(_shared_seed("D-3/ref"), origin_kind="diaspora", inspired_by="")
    rows, _ = origins.apply_seed([_cat("D-3/ref", None)], [seed])
    assert rows[0]["country_source"] != "shared"


# ------------------------------------------------------------------------------- the staged seed (AC-11-61)


@pytest.fixture(scope="module")
def staged_seed():
    raw = st_catalog.load_csv(SEED / "dishes.csv")
    rows, _, _ = st_catalog.stage(raw, st_catalog.load_country_codes(SEED / "catalog-meta.json"))
    seed = origins.load_seed(SEED / origins.SEED_FILE)
    rows, _ = origins.apply_seed(rows, seed)
    return rows, seed


def test_staged_seed_has_no_catalog_dish_without_a_code_outside_shared(staged_seed):
    """AC-11-61: every seed catalog dish has a non-blank country_code or country_source = shared."""
    rows, _ = staged_seed
    missing = sorted(r["dish_id"] for r in rows
                     if not (r["country_code"] or "").strip() and r["country_source"] != "shared")
    assert missing == []


def test_staged_seed_places_the_seven_dishes(staged_seed):
    """AC-11-65: code and country_source of the 7 dishes after catalog staging."""
    rows, _ = staged_seed
    got = {r["dish_id"]: (r["country_code"] or None, r["country_source"]) for r in rows if r["dish_id"] in EXPECTED}
    assert got == {d: v[:2] for d, v in EXPECTED.items()}


def test_staged_origins_keep_the_inspired_by_order(staged_seed):
    """AC-11-65: the curated origin rows of the 7 dishes pass the origin checks with inspired_by in stored order."""
    rows, seed = staged_seed
    out, _ = origins.stage_origins(rows, seed, [])
    got = {r["dish_id"]: (r["origin_kind"], tuple(r["inspired_by"])) for r in out
           if r["dish_id"] in EXPECTED and r["source"] == "curated"}
    assert got == {d: (v[2], v[3]) for d, v in EXPECTED.items()}


# ------------------------------------------------------------------------------- the seed build (AC-11-65, AC-11-56)

# A research side file that disagrees with the seed for 5 of the 7 dishes (synthetic codes, never loaded live).
SIDE_ROWS = [
    {"dish_id": "ME-LEV-029/ref", "country_code": "TR", "country_source": "curated", "note": "test"},
    {"dish_id": "ME-CA-007/ref", "country_code": "RU", "country_source": "curated", "note": "test"},
    {"dish_id": "ME-LEV-045/ref", "country_code": "LB", "country_source": "subregion", "note": "test"},
    {"dish_id": "SEA-MCL-027/ref", "country_code": "TH", "country_source": "curated", "note": "test"},
    {"dish_id": "OD-DI-014/ref", "country_code": "SG", "country_source": "curated", "note": "test"},
]


def _side_file(dest: Path) -> tuple[Path, Path]:
    folder = dest / "full_v24"
    folder.mkdir(parents=True)
    f = folder / "country_codes_v24_new.csv"
    with f.open("w", newline="", encoding="utf-8") as out:
        w = csv.DictWriter(out, fieldnames=["dish_id", "country_code", "country_source", "note"],
                           lineterminator="\n")
        w.writeheader()
        w.writerows(SIDE_ROWS)
    m = folder / "MANIFEST_country_codes.sha256"
    m.write_text(f"{hashlib.sha256(f.read_bytes()).hexdigest()}  full_v24/{f.name}\n", encoding="utf-8")
    return f, m


@pytest.fixture(scope="module")
def seed_build(tmp_path_factory):
    """The seed catalog staged, loaded and built to dim_dish in a throwaway database, with and without the side file;
    then the widened country check run alone."""
    from flavor_pipeline import country_codes
    from flavor_pipeline.database import resolve_database_url, with_dbname

    admin = os.environ.get("FH_TEST_DATABASE_URL")
    if not admin:
        try:
            admin = resolve_database_url()
        except LookupError:
            admin = None
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_seedplace"
    try:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if required:
            raise
        pytest.skip(f"database server not reachable: {e}")
    url = with_dbname(admin, name)
    staging = tmp_path_factory.mktemp("seed-staging")
    try:
        assert cli.main(["stage", "--external-dir", str(FIXTURES), "--staging-dir", str(staging)]) == 0
        assert cli.main(["migrate", "--database-url", url]) == 0
        assert cli.main(["load", "--database-url", url, "--staging-dir", str(staging)]) == 0
        assert run_dbt(["seed"], url) == 0
        assert run_dbt(["run", "--select", "+dim_dish"], url) == 0
        before = _dim(url)
        country_codes.load_country_codes(url, *_side_file(tmp_path_factory.mktemp("side")))
        assert run_dbt(["run", "--select", "+dim_dish"], url) == 0
        after = _dim(url)
        check_code = run_dbt(["test", "--select", CHECK], url)
        results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
        status = {r["unique_id"].split(".")[2]: r["status"] for r in results["results"]}.get(CHECK, "did not run")
        yield {"before": before, "after": after, "check_code": check_code, "check": status}
    finally:
        with psycopg.connect(admin, autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _dim(url: str) -> dict[str, tuple]:
    with psycopg.connect(url) as c:
        return {r[0]: (r[1], r[2], r[3], tuple(r[4] or ())) for r in c.execute(
            "select dish_id, nullif(trim(country_code), ''), country_source, origin_kind, inspired_by "
            "from marts.dim_dish where dish_id = any(%s)", (list(EXPECTED),)).fetchall()}


def test_seed_build_has_the_seven_rows_exactly(seed_build):
    """AC-11-65: dim_dish code, source, kind and inspired_by (stored order) of the 7 dishes after the seed build."""
    assert seed_build["before"] == EXPECTED


def test_side_file_cannot_change_the_seven_rows(seed_build):
    """AC-11-65, AC-11-36: a side file with other codes (TR for Lentil soup, RU for Shashlik, TH for Lao sticky rice,
    ...) changes none of the 7 rows; a blank-place shared seed row beats a side-file row that carries a code."""
    assert seed_build["after"] == EXPECTED


def test_widened_country_check_passes_over_the_whole_seed(seed_build):
    """AC-11-56 (widened, AC-11-61): `assert_catalog_dish_has_country` returns 0 rows over every seed catalog dish."""
    assert seed_build["check"] == "pass"
    assert seed_build["check_code"] == 0
