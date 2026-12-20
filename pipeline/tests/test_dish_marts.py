"""#24: the dish marts the app loads, built with `dbt build` (models + their tests) on the fixture catalog.

Hand-made cases are dbt unit tests in pipeline/dbt/models/marts/_dish_marts.yml; invariants (one row per dish,
13 dietary rows per dish, statuses unchanged, every grammar item kept, aliases only from counted matches) are
singular dbt tests in pipeline/dbt/tests/marts/. This test checks that they build together and that the row
counts follow from the raw catalog.
"""

from pathlib import Path

import psycopg
import pytest

from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

STAGING_FIXTURES = Path(__file__).parent / "fixtures" / "staging"
MARTS = ["dim_dish", "dish_dietary", "dish_ingredients", "dish_aliases", "dish_search_names", "dish_external_refs"]
# the marts, everything they depend on, dim_place (dim_dish.country_code refers to it) and their tests
SELECT = ["--select", *(f"+{m}" for m in MARTS), "+dim_place", "--indirect-selection", "cautious"]


@pytest.fixture(scope="module")
def marts_db(tmp_path_factory):
    import os
    import uuid

    from psycopg import sql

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
    name = f"fh_test_{uuid.uuid4().hex[:8]}"
    try:
        with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if required:
            raise
        pytest.skip(f"database server not reachable: {e}")
    url = with_dbname(admin, name)
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        yield url, run_dbt(["build", *SELECT], url)
    finally:
        with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _one(url: str, q: str):
    with psycopg.connect(url) as c:
        return c.execute(q).fetchone()[0]


def test_marts_build_with_all_their_tests(marts_db):
    _, exit_code = marts_db
    assert exit_code == 0


def test_every_catalog_dish_once_in_dim_dish(marts_db):
    url, _ = marts_db
    n = _one(url, "select count(*) from raw.catalog_dishes")
    assert n > 0
    assert _one(url, "select count(*) from marts.dim_dish") == n
    assert _one(url, "select count(distinct dish_id) from marts.dim_dish") == n


def test_dish_dietary_has_13_rows_per_dish(marts_db):
    url, _ = marts_db
    n = _one(url, "select count(*) from raw.catalog_dishes")
    assert _one(url, "select count(*) from marts.dish_dietary") == 13 * n


def test_dish_ingredients_has_one_row_per_grammar_item(marts_db):
    url, _ = marts_db
    items = _one(url, "select sum(jsonb_array_length(flavour_grammar -> t)) from raw.catalog_dishes, "
                      "unnest(array['base', 'body', 'accent']) t")
    assert _one(url, "select count(*) from marts.dish_ingredients") == items


def test_external_refs_hold_counted_matches_only(marts_db):
    url, _ = marts_db
    counted = _one(url, "select count(*) from raw.external_match_candidates where is_counted")
    assert counted > 0
    assert _one(url, "select count(*) from marts.dish_external_refs") == counted


def test_search_names_hold_english_native_alias_and_variant_names(marts_db):
    """#175: T-9 "Big plate chicken" matches Wikidata Q2 (Dapanji): its native label (simplified) and alt label
    (traditional) are native names; the pinyin is a generated variant; the traditional variant of the label equals
    the alt label, and the Wikidata alias equals the English name, so each is kept once, by the stronger kind."""
    url, _ = marts_db
    with psycopg.connect(url) as c:
        rows = set(c.execute("select name, lang, kind, source from marts.dish_search_names "
                             "where dish_id = 'T-9/ref'").fetchall())
    assert rows == {
        ("Big plate chicken", "en", "english", "catalog"),
        ("\u5927\u76d8\u9e21", "zh", "native", "wikidata"),
        ("\u5927\u76e4\u96de", "zh-Hant", "native", "wikidata"),
        ("da pan ji", "zh-Latn-pinyin", "variant", "generated"),
        ("Dapanji", "en", "alias", "wikidata"),
    }


def test_every_dish_has_its_english_search_name(marts_db):
    url, _ = marts_db
    n = _one(url, "select count(*) from raw.catalog_dishes")
    assert _one(url, "select count(*) from marts.dish_search_names where kind = 'english'") == n


def test_dim_dish_carries_merged_origins_seed_first(marts_db):
    """#210 (AC-11-35, AC-11-36): the seed's kind and places win; a draft's text is used only when its kind agrees;
    dishes without any origin row stay unlabelled (null kind, no places, no text)."""
    url, _ = marts_db
    with psycopg.connect(url) as c:
        rows = {r[0]: r[1:] for r in c.execute(
            """select dish_id, country_code, origin_kind, inspired_by, origin_story is not null,
                      origin_blurb is not null
                 from marts.dim_dish where dish_id in ('T-1/ref', 'T-2/ref', 'T-3/ref', 'T-6/ref', 'T-10/ref')""")}
    assert rows["T-6/ref"] == (None, "shared", ["CN", "TR"], False, False)  # seed wins; the draft said modern
    assert rows["T-3/ref"] == ("TR", "fusion", ["KR"], True, True)
    assert rows["T-1/ref"] == ("JP", "traditional", [], True, False)
    assert rows["T-10/ref"] == ("US", "modern", [], True, True)
    assert rows["T-2/ref"] == ("HK", None, [], False, False)
