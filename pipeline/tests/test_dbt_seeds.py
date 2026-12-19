"""dbt seeds are rebuilt on every run, so a database built before a seed gained a column still builds.

On 2026-12-18 the live database had `seeds.place_overrides` from before the `flag` column was added; dbt's default
seed run truncates and re-inserts into the existing table, so it failed with 'column "flag" ... does not exist'.
"""

import psycopg

from flavor_pipeline.dbt import run_dbt


def test_seed_with_a_new_column_builds_over_an_older_seed_table(test_db):
    with psycopg.connect(test_db, autocommit=True) as c:
        c.execute("create schema if not exists seeds")
        c.execute("create table seeds.place_overrides (iso2 text, display_name text, alt_names text, note text)")
        c.execute("insert into seeds.place_overrides values ('XX', 'Old row', '', '')")

    assert run_dbt(["seed", "--select", "place_overrides"], test_db) == 0

    with psycopg.connect(test_db) as c:
        cols = [r[0] for r in c.execute(
            "select column_name from information_schema.columns "
            "where table_schema = 'seeds' and table_name = 'place_overrides' order by ordinal_position")]
        assert "flag" in cols
        assert c.execute("select count(*) from seeds.place_overrides where iso2 = 'XX'").fetchone()[0] == 0
