"""Loader: staging CSVs -> raw tables (COPY, one transaction, row counts checked)."""

import csv
import shutil

import psycopg
import pytest

from flavor_pipeline import load as ld
from flavor_pipeline.migrate import migrate
from flavor_pipeline.run import OUT


def _csv_rows(path):
    with path.open(newline="", encoding="utf-8") as f:
        return sum(1 for _ in csv.DictReader(f))


def test_every_staging_file_has_a_table():
    assert {t.csv for t in ld.TABLES} == set(OUT.values())
    assert len({t.table for t in ld.TABLES}) == len(ld.TABLES)


def test_count_csv_rows_handles_quoted_newlines(tmp_path):
    p = tmp_path / "x.csv"
    p.write_text('a,b\n1,"two\nlines"\n2,x\n', encoding="utf-8")
    assert ld.count_csv_rows(p) == 2


def test_check_staging_reports_missing_file(tmp_path, staging_fixtures):
    shutil.copytree(staging_fixtures, tmp_path / "s")
    (tmp_path / "s" / OUT["wd_aliases"]).unlink()
    with pytest.raises(ld.LoadError, match=OUT["wd_aliases"]):
        ld.check_staging(tmp_path / "s")


def test_check_staging_reports_header_mismatch(tmp_path, staging_fixtures):
    shutil.copytree(staging_fixtures, tmp_path / "s")
    p = tmp_path / "s" / OUT["countries"]
    p.write_text(p.read_text(encoding="utf-8").replace("display_name", "name", 1), encoding="utf-8")
    with pytest.raises(ld.LoadError, match="header"):
        ld.check_staging(tmp_path / "s")


def test_load_fixtures_counts_match(test_db, staging_fixtures):
    migrate(test_db)
    counts = ld.load(test_db, staging_fixtures)
    for t in ld.TABLES:
        assert counts[t.qualified] == _csv_rows(staging_fixtures / t.csv), t.table
    with psycopg.connect(test_db) as c:
        assert c.execute("select count(*) from raw.catalog_dishes").fetchone()[0] == counts["raw.catalog_dishes"]
        # typed on the way in: jsonb lists, booleans, the dietary enum, NULL for empty cells
        row = c.execute("select jsonb_typeof(country_codes), is_global from raw.wc_dishes "
                        "where row_idx = 2").fetchone()
        assert row == ("array", False)
        assert c.execute("select count(*) from raw.catalog_dishes where shellfish_status = 'unknown'"
                         ).fetchone()[0] == counts["raw.catalog_dishes"]
        assert c.execute("select count(*) from raw.catalog_dishes where country_code is null").fetchone()[0] == 1
        # matching (issue #15): typed booleans, and the counted flag agrees with the tier
        assert c.execute("select tier, is_counted from raw.external_match_candidates where source = 'wikidata' "
                         "and dish_id = 'T-11/ref' and external_id = 'Q6'").fetchone() == ("fuzzy_review", False)
        assert c.execute("select lang, native_name from raw.wd_native_labels where qid = 'Q2'").fetchall() == [
            ("zh", "\u5927\u76d8\u9e21")]
        # search names (#175): alt labels, and forms with a null tag for an untagged name
        assert c.execute("select lang from raw.wd_native_altlabels where qid = 'Q2'").fetchall() == [("zh-hant",)]
        assert c.execute("select lang from raw.search_name_forms where form = 'fish supper'").fetchone() == (None,)
        assert c.execute("select form_norm from raw.search_name_forms where method = 'pinyin' "
                         "and name = '\u5927\u76d8\u9e21'").fetchone() == ("da pan ji",)


def test_reload_replaces_rows(test_db, staging_fixtures):
    migrate(test_db)
    first = ld.load(test_db, staging_fixtures)
    assert ld.load(test_db, staging_fixtures) == first


def test_count_mismatch_fails_and_keeps_previous_data(test_db, staging_fixtures, monkeypatch):
    migrate(test_db)
    before = ld.load(test_db, staging_fixtures)
    real = ld.count_csv_rows
    monkeypatch.setattr(ld, "count_csv_rows",
                        lambda p: real(p) + 1 if p.name == OUT["wc_aliases"] else real(p))
    with pytest.raises(ld.LoadError, match="row count mismatch"):
        ld.load(test_db, staging_fixtures)
    with psycopg.connect(test_db) as c:  # whole load rolled back: every table still holds the previous rows
        for t in ld.TABLES:
            assert c.execute(f"select count(*) from {t.qualified}").fetchone()[0] == before[t.qualified]


def test_out_of_range_dim_is_rejected_by_the_database(test_db, staging_fixtures, tmp_path):
    migrate(test_db)
    s = tmp_path / "s"
    shutil.copytree(staging_fixtures, s)
    p = s / OUT["catalog"]
    with p.open(newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
        cols = list(rows[0])
    rows[0]["bitter"] = "1.5"
    with p.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        w.writerows(rows)
    with pytest.raises(ld.LoadError, match="catalog_dishes"):
        ld.load(test_db, s)
