"""#23: intermediate checks (AC-11-04, AC-11-06) and the review queue.

`int_country_conflicts`, `int_course_conflicts` and `int_near_duplicates` list disagreements between a counted
external match (exact, alias, fuzzy_high) and our catalog; `review_queue` puts them in one list for a human.
External values never overwrite catalog values: the conflict rows carry the catalog value unchanged, and the
generic test `catalog_values_unchanged` (plus `assert_marts_keep_catalog_values`, which requires it on every mart
with a dish_id) fails the build if a mart column that shares a name with a catalog column holds another value.

The fixture catalog has no disagreement, so each test plants one in the raw tables and rebuilds. The real-data
test (the 20 known WorldCuisines country conflicts) runs only when FH_REAL_EXTERNAL_DIR points at fetched data.
"""

import json
import os
import shutil
from pathlib import Path

import psycopg
import pytest

from flavor_pipeline import dbt as dbt_mod
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

CHECKS = ["int_country_conflicts", "int_course_conflicts", "int_near_duplicates", "review_queue"]
SELECT = ["--select", "+review_queue", "+assert_marts_keep_catalog_values", "--indirect-selection", "cautious"]


@pytest.fixture
def fixture_db(test_db, staging_fixtures):
    migrate(test_db)
    load(test_db, staging_fixtures)
    return test_db


def _exec(url: str, q: str, params: tuple = ()) -> None:
    with psycopg.connect(url) as c:
        c.execute(q, params)


def _rows(url: str, q: str, params: tuple = ()) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(q, params).fetchall()


def _build(url: str) -> None:
    assert run_dbt(["build", *SELECT], url) == 0


def _statuses() -> dict[str, str]:
    results = json.loads((Path(dbt_mod.DBT_DIR) / "target" / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"].split(".")[2]: r["status"] for r in results["results"]}


def test_clean_fixture_builds_with_an_empty_queue(fixture_db):
    _build(fixture_db)
    for model in CHECKS:
        assert _rows(fixture_db, f"select count(*) from intermediate.{model}") == [(0,)], model


def test_country_conflict_is_queued_and_catalog_country_is_kept(fixture_db):
    # Rawon (T-8) matches Wikidata Q1 and WorldCuisines row 0 exactly, both Indonesia; we now say Malaysia.
    _exec(fixture_db, "update raw.catalog_dishes set country_code = 'MY' where dish_id = 'T-8/ref'")
    _exec(fixture_db, "update raw.external_match_candidates set country_agree = 'different' "
                      "where dish_id = 'T-8/ref' and external_id in ('Q1', '0')")
    _build(fixture_db)
    got = _rows(fixture_db, "select source, dish_id, external_id, match_tier, country_code, external_country_codes "
                            "from intermediate.int_country_conflicts order by source")
    assert got == [("wikidata", "T-8/ref", "Q1", "exact", "MY", ["ID"]),
                   ("worldcuisines", "T-8/ref", "0", "exact", "MY", ["ID"])]
    queue = _rows(fixture_db, "select check_name, dish_id, source, catalog_value, external_value "
                              "from intermediate.review_queue order by source")
    assert queue == [("country_conflict", "T-8/ref", "wikidata", "MY", "ID"),
                     ("country_conflict", "T-8/ref", "worldcuisines", "MY", "ID")]
    assert _rows(fixture_db, "select country_code from staging.stg_catalog__dishes where dish_id = 'T-8/ref'") \
        == [("MY",)]


@pytest.mark.parametrize("dish_id", ["T-11/ref", "T-12/ref"])  # fuzzy_review, related_contains
def test_uncounted_match_never_raises_a_conflict(fixture_db, dish_id):
    _exec(fixture_db, "update raw.external_match_candidates set country_agree = 'different' where dish_id = %s",
          (dish_id,))
    _exec(fixture_db, "update raw.catalog_dishes set meal_role = 'dessert' where dish_id = %s", (dish_id,))
    _build(fixture_db)
    assert _rows(fixture_db, "select count(*) from intermediate.review_queue where dish_id = %s", (dish_id,)) \
        == [(0,)]


def test_only_the_best_counted_match_decides_a_country_conflict(fixture_db):
    # T-8 also matches Q5 exactly (not best for the dish); its disagreement alone is no conflict.
    _exec(fixture_db, "update raw.external_match_candidates set country_agree = 'different' "
                      "where dish_id = 'T-8/ref' and external_id = 'Q5'")
    _build(fixture_db)
    assert _rows(fixture_db, "select count(*) from intermediate.int_country_conflicts") == [(0,)]


@pytest.mark.parametrize(("dish_id", "meal_role", "source", "external_course", "kind"), [
    ("T-9/ref", "snack", "wikidata", "main_like", "catalog_not_main_external_main"),     # Dapanji
    ("T-10/ref", "main", "wikidata", "sweet", "catalog_main_external_not_main"),         # Brownie
])
def test_course_conflict_is_queued(fixture_db, dish_id, meal_role, source, external_course, kind):
    _exec(fixture_db, "update raw.catalog_dishes set meal_role = %s where dish_id = %s", (meal_role, dish_id))
    _build(fixture_db)
    got = _rows(fixture_db, "select dish_id, source, meal_role, external_course, kind "
                            "from intermediate.int_course_conflicts")
    assert got == [(dish_id, source, meal_role, external_course, kind)]
    assert _rows(fixture_db, "select check_name, catalog_value, external_value from intermediate.review_queue") \
        == [("course_conflict", meal_role, external_course)]


def test_matching_roles_are_no_course_conflict(fixture_db):
    # main x main_like (Rawon, Dapanji), dessert x sweet (Brownies): nothing to review
    _build(fixture_db)
    assert _rows(fixture_db, "select count(*) from intermediate.int_course_conflicts") == [(0,)]


def _share_q1_with_t12(url: str) -> None:
    """Rawon daging (T-12) becomes an exact best match of Wikidata Q1, which is also Rawon's (T-8) best match."""
    _exec(url, "update raw.external_match_candidates set tier = 'exact', tier_rank = 1, is_counted = true, "
               "score = 100 where source = 'wikidata' and dish_id = 'T-12/ref' and external_id = 'Q1'")


def test_two_dishes_with_the_same_best_external_match_are_near_duplicates(fixture_db):
    _share_q1_with_t12(fixture_db)
    _build(fixture_db)
    got = _rows(fixture_db, "select dish_id_a, dish_id_b, reason, evidence from intermediate.int_near_duplicates")
    assert got == [("T-12/ref", "T-8/ref", "shared_external_match", "wikidata:Q1")]
    assert _rows(fixture_db, "select check_name, dish_id, other_dish_id from intermediate.review_queue") \
        == [("near_duplicate", "T-12/ref", "T-8/ref")]


def test_same_normalised_name_is_a_near_duplicate(fixture_db):
    _exec(fixture_db, "update raw.catalog_dishes set name_key = (select name_key from raw.catalog_dishes "
                      "where dish_id = 'T-3/ref') where dish_id = 'T-6/ref'")
    _build(fixture_db)
    assert _rows(fixture_db, "select dish_id_a, dish_id_b, reason from intermediate.int_near_duplicates") \
        == [("T-3/ref", "T-6/ref", "same_name_key")]


def test_variants_of_one_concept_are_not_near_duplicates(fixture_db):
    _share_q1_with_t12(fixture_db)
    _exec(fixture_db, "update raw.catalog_dishes set concept_id = 'T-8' where dish_id = 'T-12/ref'")
    _build(fixture_db)
    assert _rows(fixture_db, "select count(*) from intermediate.int_near_duplicates") == [(0,)]


# ---------------------------------------------------------------- no mart column sourced from an external table

PROBE_SQL = {
    # a mart that overwrites the catalog country with Wikidata's
    "overwrite": """
        select d.dish_id, coalesce(w.country_codes[1], d.country_code) as country_code, d.meal_role
        from {{ ref('stg_catalog__dishes') }} as d
        left join {{ ref('int_dish_external_matches') }} as m
            on m.dish_id = d.dish_id and m.source = 'wikidata' and m.is_best_for_dish and m.is_counted
        left join {{ ref('stg_wd__items') }} as w on w.qid = m.external_id
    """,
    # a mart that keeps the catalog values and adds an external reference column
    "keep": """
        select d.dish_id, d.country_code, d.meal_role, m.external_id as wikidata_qid
        from {{ ref('stg_catalog__dishes') }} as d
        left join {{ ref('int_dish_external_matches') }} as m
            on m.dish_id = d.dish_id and m.source = 'wikidata' and m.is_best_for_dish and m.is_counted
    """,
}


@pytest.fixture
def probe_project(tmp_path, monkeypatch):
    """A copy of the dbt project whose marts folder gets one extra probe model."""
    dst = tmp_path / "pipeline" / "dbt"
    shutil.copytree(dbt_mod.DBT_DIR, dst, ignore=shutil.ignore_patterns("target", "logs", "dbt_packages"))
    # seed-paths point at ../../data/seed/: keep that relative path working in the copy
    (tmp_path / "data").symlink_to(Path(dbt_mod.DBT_DIR).parents[1] / "data", target_is_directory=True)
    monkeypatch.setattr(dbt_mod, "DBT_DIR", dst)

    def add(sql: str, with_test: bool) -> None:
        (dst / "models" / "marts" / "zz_probe_mart.sql").write_text(sql, encoding="utf-8")
        tests = "    data_tests: [catalog_values_unchanged]\n" if with_test else ""
        (dst / "models" / "marts" / "_zz_probe.yml").write_text(
            "version: 2\nmodels:\n  - name: zz_probe_mart\n" + tests
            + "    columns:\n      - name: dish_id\n", encoding="utf-8")
    return add


def _probe_build(url: str) -> int:
    return run_dbt(["build", "--select", "+zz_probe_mart", "assert_marts_keep_catalog_values",
                    "--indirect-selection", "cautious"], url)


def test_mart_that_overwrites_a_catalog_value_fails_the_build(fixture_db, probe_project):
    # Rawon's Wikidata match Q1 says Indonesia; plant Malaysia in the catalog so the probe overwrites it.
    _exec(fixture_db, "update raw.catalog_dishes set country_code = 'MY' where dish_id = 'T-8/ref'")
    probe_project(PROBE_SQL["overwrite"], with_test=True)
    assert _probe_build(fixture_db) != 0
    failed = {k for k, s in _statuses().items() if s == "fail"}
    assert any(k.startswith("catalog_values_unchanged_zz_probe_mart") for k in failed), failed


def test_mart_that_keeps_catalog_values_passes(fixture_db, probe_project):
    probe_project(PROBE_SQL["keep"], with_test=True)
    assert _probe_build(fixture_db) == 0


def test_mart_with_dish_id_must_carry_the_catalog_values_test(fixture_db, probe_project):
    probe_project(PROBE_SQL["keep"], with_test=False)
    assert _probe_build(fixture_db) != 0
    assert _statuses()["assert_marts_keep_catalog_values"] == "fail"


# ---------------------------------------------------------------- real data (only with fetched external sources)

KNOWN_WC_COUNTRY_CONFLICTS = {  # docs/research/2026-12-17-worldcuisines-overlap.md section 5
    "Chimichanga", "Egg foo young", "Arroz con pollo", "Kig ha farz", "Arroz negro", "Feijoada", "Kuurdak",
    "Mujaddara", "Bacon and egg pie", "Kibbeh nayyeh", "Makroudh", "Trdelník", "Apple pie", "Mondongo",
    "Manti (Central Asian)", "Tavuk şiş", "Thareed", "Jacket potato", "Kremšnita", "Halwa (Somali)"}


def test_known_worldcuisines_country_conflicts_are_queued_on_real_data(test_db, tmp_path):
    ext = os.environ.get("FH_REAL_EXTERNAL_DIR")
    if not ext or not (Path(ext) / "worldcuisines").is_dir() or not (Path(ext) / "wikidata").is_dir():
        pytest.skip("set FH_REAL_EXTERNAL_DIR to fetched data/external/ to run on real data")
    from flavor_pipeline import cli

    staging = tmp_path / "staging"
    assert cli.main(["stage", "--external-dir", ext, "--staging-dir", str(staging)]) == 0
    migrate(test_db)
    load(test_db, staging)
    _build(test_db)
    names = {n for (n,) in _rows(test_db, "select canonical_name from intermediate.review_queue "
                                          "where check_name = 'country_conflict' and source = 'worldcuisines'")}
    assert names >= KNOWN_WC_COUNTRY_CONFLICTS, KNOWN_WC_COUNTRY_CONFLICTS - names
