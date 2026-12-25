"""#259: the load step for popularity and home tiers (pop-v1). Load only: nothing is computed in the repo.

AC-11-42 (pop_global, pop_source, pop_home_CN, pop_home_CN_source, china_tier rows of the field table: types,
enums, ranges, paired nulls, provenance), AC-12-09 (P(eaten) needs pop_global and home_tier; p_eaten_owner is never
loaded). Catalog placement, inheritance by version rows and dietary byte-identity: test_popularity_catalog.py.
dbt gates: test_popularity_dbt.py.

Contract these tests assume (proposed by the test writer, see .agent-handoff/259/tests.md):

- module `flavor_pipeline.popularity` with `PopularityError(RuntimeError)`,
  `check_file(csv, manifest) -> {"raw.dish_popularity": data rows}` (every file check, no database) and
  `load_popularity(url, csv, manifest) -> {"raw.dish_popularity": rows in the table}`;
- raw table `raw.dish_popularity`, one row per dish id, columns `dish_id`, `pop_global`, `pop_source`,
  `pop_home_cn`, `pop_home_cn_source`, `china_tier`, `version`, `computed_at` (Postgres folds `pop_home_CN` to
  lower case) plus optional `_`-prefixed load columns, nothing else;
- the manifest lists paths relative to its own folder (`<sha256>  dish_popularity.csv`, the real pop-v1 layout);
- CLI `flavor-pipeline load-popularity --file <csv> --manifest <file> [--database-url URL]`;
- a new migration (planned `20261225100000_*.sql`) that only adds.

The fixture (fixtures/popularity/) is invented; only its header is the real delivery header.
"""

import csv
import re
import subprocess
from decimal import Decimal
from pathlib import Path

import psycopg
import pytest
from conftest import (
    POPULARITY_FILE,
    POPULARITY_FIXTURE,
    POPULARITY_MANIFEST,
    STAGING_FIXTURES,
    make_popularity_delivery,
    make_relabel_delivery,
)

from flavor_pipeline.database import REPO_ROOT
from flavor_pipeline.migrate import MIGRATIONS_DIR, migrate

# A URL nothing listens on: a refusal that names the file proves the check ran before any connection.
NO_DATABASE = "postgresql://fh_nobody@127.0.0.1:9/fh_no_database"
TABLE = "raw.dish_popularity"
LOADED = {"dish_id", "pop_global", "pop_source", "pop_home_cn", "pop_home_cn_source", "china_tier", "version",
          "computed_at"}
NEVER_LOADED = ["p_eaten_owner", "xcf_recipes", "wd_qid", "qid", "sitelinks", "match_via", "breadth",
                "pv60d_total_capped", "pv60d_en", "pv60d_zh", "pv60d_ja", "pv60d_ko", "pv60d_es", "pv60d_it",
                "pv60d_ru", "pv60d_pt"]
MARKERS = ["QFIXTUREMARK", "marker-match-via", "987651", "8642097", "424241", "0.987654"]
REAL_HEADER = ["dish_id", "concept_id", "canonical_name", "variant_label", "region", "meal_role", "wd_qid",
               "match_via", "sitelinks", "pv60d_total_capped", "pv60d_en", "pv60d_zh", "pv60d_ja", "pv60d_ko",
               "pv60d_es", "pv60d_it", "pv60d_ru", "pv60d_pt", "breadth", "pop_global", "pop_source", "pop_home_CN",
               "pop_home_CN_source", "china_tier", "xcf_recipes", "p_eaten_owner", "computed_at", "version"]
MIGRATION_VERSION = "20261225100000"


def _pop():
    try:
        from flavor_pipeline import popularity
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.popularity (the #259 load step) does not exist yet: {e}")
    return popularity


def _rows(path: Path) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def _set(dish_id: str, **values: str):
    """An edit for make_popularity_delivery: set fields on one row."""
    def edit(header, rows):
        hit = [r for r in rows if r["dish_id"] == dish_id]
        assert hit, dish_id
        hit[0].update(values)
    return edit


# ------------------------------------------------------------------------------------------ fixture guards


def test_fixture_keeps_the_delivery_header_and_covers_the_spec():
    """Guard on the fixture itself: the real 28-column header, every pop_source and china_tier value, null and 0
    pop_home_CN, the version row T-7/egg and the catalog dish T-10/ref left out on purpose, ASCII only."""
    with (POPULARITY_FIXTURE / POPULARITY_FILE).open(newline="", encoding="utf-8") as f:
        assert next(csv.reader(f)) == REAL_HEADER
    rows = _rows(POPULARITY_FIXTURE / POPULARITY_FILE)
    ids = [r["dish_id"] for r in rows]
    assert len(ids) == len(set(ids)) == 11
    assert "T-7/ref" in ids and "T-7/egg" not in ids and "T-10/ref" not in ids
    assert {r["pop_source"] for r in rows} == {"wikimedia", "wikimedia_parent_x0.8", "none"}
    assert all(r["pop_global"] == "0.05" for r in rows if r["pop_source"] == "none")
    assert {r["china_tier"] for r in rows} == {"", "everyday", "well_known", "regional", "rare"}
    assert {r["pop_home_CN"] for r in rows if r["dish_id"] == "T-N1/ref"} == {"0"}
    assert all((r["pop_home_CN"] == "") == (r["pop_home_CN_source"] == "") for r in rows)
    assert all(r["region"] == "China" for r in rows if r["pop_home_CN"] != "")
    assert all(ord(ch) < 128 for p in POPULARITY_FIXTURE.iterdir() for ch in p.read_text(encoding="utf-8")), \
        "the fixture stays ASCII (no real popularity output, no non-English script)"


def test_committed_manifest_matches_the_fixture_and_the_broken_copy_does_not():
    import hashlib

    def entries(name):
        return {path: digest for digest, path in
                (line.split("  ", 1) for line in (POPULARITY_FIXTURE / name).read_text(encoding="utf-8").splitlines())}

    actual = hashlib.sha256((POPULARITY_FIXTURE / POPULARITY_FILE).read_bytes()).hexdigest()
    assert entries(POPULARITY_MANIFEST)[POPULARITY_FILE] == actual
    assert entries("MANIFEST_pop-v1.broken.sha256")[POPULARITY_FILE] != actual


# ------------------------------------------------------------------------------- file checks (no database)


def test_check_file_accepts_the_delivery_outside_the_repo(popularity_delivery):
    """The manifest lists the CSV relative to its own folder (the real pop-v1 layout)."""
    assert _pop().check_file(*popularity_delivery) == {TABLE: 11}


def test_check_file_accepts_crlf_line_endings(tmp_path):
    files = make_popularity_delivery(tmp_path / "d", crlf=True)
    assert b"\r\n" in files[0].read_bytes()
    assert _pop().check_file(*files) == {TABLE: 11}


def test_refuses_a_path_git_would_commit():
    """Raw popularity files are never committed: the committed fixture itself, read in place, is refused."""
    pop = _pop()
    tracked = (POPULARITY_FIXTURE / POPULARITY_FILE, POPULARITY_FIXTURE / POPULARITY_MANIFEST)
    r = subprocess.run(["git", "ls-files", "--error-unmatch", str(tracked[0])], cwd=REPO_ROOT,
                       capture_output=True, check=False)
    if r.returncode != 0:  # before the test commit the fixture is untracked but still not git-ignored
        assert subprocess.run(["git", "check-ignore", "-q", str(tracked[0])], cwd=REPO_ROOT,
                              check=False).returncode != 0
    with pytest.raises(pop.PopularityError, match=r"(?i)git|commit"):
        pop.check_file(*tracked)


def test_refuses_a_committable_path_before_touching_the_database():
    pop = _pop()
    with pytest.raises(pop.PopularityError, match=r"(?i)git|commit"):
        pop.load_popularity(NO_DATABASE, POPULARITY_FIXTURE / POPULARITY_FILE,
                            POPULARITY_FIXTURE / POPULARITY_MANIFEST)


def test_refuses_a_sha256_mismatch(tmp_path):
    """The broken manifest has the last digit of the CSV hash changed."""
    pop = _pop()
    files = make_popularity_delivery(tmp_path / "d", manifest="broken")
    with pytest.raises(pop.PopularityError, match=r"(?i)sha-?256"):
        pop.check_file(*files)


def test_refuses_a_sha256_mismatch_before_touching_the_database(tmp_path):
    pop = _pop()
    files = make_popularity_delivery(tmp_path / "d", manifest="broken")
    with pytest.raises(pop.PopularityError, match=r"(?i)sha-?256"):
        pop.load_popularity(NO_DATABASE, *files)


def test_refuses_a_file_changed_after_delivery(tmp_path):
    """One score edited in the delivered CSV, manifest untouched: the hash no longer matches."""
    pop = _pop()
    csv_path, man = make_popularity_delivery(tmp_path / "d")
    text = csv_path.read_text(encoding="utf-8")
    assert ",0.6123,wikimedia," in text
    csv_path.write_text(text.replace(",0.6123,wikimedia,", ",0.6124,wikimedia,", 1), encoding="utf-8")
    with pytest.raises(pop.PopularityError, match=r"(?i)sha-?256"):
        pop.check_file(csv_path, man)


def test_refuses_a_file_the_manifest_does_not_list(tmp_path):
    pop = _pop()
    files = make_popularity_delivery(tmp_path / "d", omit_from_manifest=True)
    with pytest.raises(pop.PopularityError, match=r"(?i)manifest"):
        pop.check_file(*files)


@pytest.mark.parametrize("column", ["dish_id", "pop_global", "pop_source", "pop_home_CN", "pop_home_CN_source",
                                    "china_tier", "version", "computed_at"])
def test_refuses_a_delivery_without_a_loaded_column(tmp_path, column):
    pop = _pop()

    def drop(header, rows):
        return [h for h in header if h != column], rows

    files = make_popularity_delivery(tmp_path / "d", edit=drop)
    with pytest.raises(pop.PopularityError, match=re.escape(column)):
        pop.check_file(*files)


def test_accepts_a_delivery_without_the_columns_it_never_loads(tmp_path):
    """The columns that are never loaded are not required: a file without them is still a valid delivery."""
    def drop(header, rows):
        return [h for h in header if h not in NEVER_LOADED], rows

    assert _pop().check_file(*make_popularity_delivery(tmp_path / "d", edit=drop)) == {TABLE: 11}


@pytest.mark.parametrize("dup_of", ["T-6/ref", "T-7/ref"])
def test_refuses_two_rows_for_one_dish_id(tmp_path, dup_of):
    """One row per dish id; a second row (here with a different score) is refused, naming the dish id."""
    pop = _pop()

    def duplicate(header, rows):
        return header, [*rows, dict(next(r for r in rows if r["dish_id"] == dup_of), pop_global="0.5")]

    files = make_popularity_delivery(tmp_path / "d", edit=duplicate)
    with pytest.raises(pop.PopularityError, match=re.escape(dup_of)):
        pop.check_file(*files)


def test_refuses_two_rows_for_one_dish_id_before_touching_the_database(tmp_path):
    pop = _pop()

    def duplicate(header, rows):
        return header, [*rows, dict(rows[0])]

    with pytest.raises(pop.PopularityError, match=r"T-1/ref"):
        pop.load_popularity(NO_DATABASE, *make_popularity_delivery(tmp_path / "d", edit=duplicate))


OUT_OF_RANGE = [
    pytest.param("T-1/ref", {"pop_global": "1.0004"}, "pop_global", id="pop_global-above-1"),
    pytest.param("T-1/ref", {"pop_global": "-0.0001"}, "pop_global", id="pop_global-below-0"),
    pytest.param("T-1/ref", {"pop_global": "NaN"}, "pop_global", id="pop_global-nan"),
    pytest.param("T-1/ref", {"pop_global": "high"}, "pop_global", id="pop_global-not-a-number"),
    pytest.param("T-1/ref", {"pop_global": ""}, "pop_global", id="pop_global-empty"),
    pytest.param("T-9/ref", {"pop_home_CN": "1.0004"}, "pop_home_CN", id="pop_home_CN-above-1"),
    pytest.param("T-9/ref", {"pop_home_CN": "-0.5"}, "pop_home_CN", id="pop_home_CN-below-0"),
    pytest.param("T-9/ref", {"pop_home_CN": "NaN"}, "pop_home_CN", id="pop_home_CN-nan"),
]


@pytest.mark.parametrize(("dish_id", "values", "column"), OUT_OF_RANGE)
def test_refuses_a_score_outside_0_1_and_never_clamps(tmp_path, dish_id, values, column):
    """AC-11-42: a value outside [0, 1] is refused, never truncated (and an empty pop_global is not `no data`: no
    data is written as 0.05 with pop_source none). The refusal names the dish and the column."""
    pop = _pop()
    files = make_popularity_delivery(tmp_path / "d", edit=_set(dish_id, **values))
    with pytest.raises(pop.PopularityError) as e:
        pop.check_file(*files)
    assert dish_id in str(e.value) and column.lower() in str(e.value).lower(), str(e.value)


@pytest.mark.parametrize(("dish_id", "values", "column"), OUT_OF_RANGE[:2] + OUT_OF_RANGE[5:7])
def test_an_out_of_range_score_is_refused_before_touching_the_database(tmp_path, dish_id, values, column):
    pop = _pop()
    with pytest.raises(pop.PopularityError, match=re.escape(dish_id)):
        pop.load_popularity(NO_DATABASE, *make_popularity_delivery(tmp_path / "d", edit=_set(dish_id, **values)))


@pytest.mark.parametrize("values", [
    pytest.param({"pop_home_CN_source": ""}, id="score-without-source"),
    pytest.param({"pop_home_CN": ""}, id="source-without-score"),
])
def test_refuses_pop_home_cn_and_its_source_unpaired(tmp_path, values):
    """AC-11-42: pop_home_CN_source is null exactly when pop_home_CN is null."""
    pop = _pop()
    files = make_popularity_delivery(tmp_path / "d", edit=_set("T-7/ref", **values))
    with pytest.raises(pop.PopularityError, match=r"T-7/ref"):
        pop.check_file(*files)


def test_refuses_a_source_on_a_dish_without_pop_home_cn(tmp_path):
    pop = _pop()
    files = make_popularity_delivery(tmp_path / "d", edit=_set("T-1/ref", pop_home_CN_source="fixture_tier_rank"))
    with pytest.raises(pop.PopularityError, match=r"T-1/ref"):
        pop.check_file(*files)


# ------------------------------------------------------------------------------------------ database


def _catalog(url: str, tmp: Path, *, relabel: bool = True) -> None:
    """The dish ids the popularity file joins on: the staging fixture catalog plus (by default) the relabel
    delivery's version row and new dishes."""
    from flavor_pipeline.load import load

    migrate(url)
    load(url, STAGING_FIXTURES)
    if relabel:
        from flavor_pipeline import relabel as rl

        rl.load_relabel(url, *make_relabel_delivery(tmp / "relabel"))


def test_load_counts_match_the_file(test_db, popularity_delivery, tmp_path):
    _catalog(test_db, tmp_path)
    assert _pop().load_popularity(test_db, *popularity_delivery) == {TABLE: 11}
    with psycopg.connect(test_db) as c:
        assert c.execute(f"select count(*), count(distinct dish_id) from {TABLE}").fetchone() == (11, 11)


def test_raw_table_has_exactly_the_loaded_columns(test_db, popularity_delivery, tmp_path):
    """Only the seven fields and the join key reach the table; `_`-prefixed load bookkeeping is allowed."""
    _catalog(test_db, tmp_path)
    _pop().load_popularity(test_db, *popularity_delivery)
    with psycopg.connect(test_db) as c:
        cols = {r[0] for r in c.execute(
            "select column_name from information_schema.columns where table_schema = 'raw' "
            "and table_name = 'dish_popularity'").fetchall()}
    assert {x for x in cols if not x.startswith("_")} == LOADED


def test_columns_that_must_not_be_loaded_never_reach_the_database(test_db, popularity_delivery, tmp_path):
    """AC-12-09 and the issue's do-not-load list: p_eaten_owner (one tester's personal value), xcf_recipes (no stated
    licence), the raw Wikidata id, sitelinks and pv60d_* columns, match_via and breadth: no such column in the tables
    the popularity reaches (raw.dish_popularity, marts.dim_dish, public.dishes; the Wikidata raw tables have their
    own qid and sitelinks columns from before #259, test change request 1 in impl.md), and none of their fixture
    marker values in any row of any table."""
    _catalog(test_db, tmp_path)
    _pop().load_popularity(test_db, *popularity_delivery)
    with psycopg.connect(test_db) as c:
        cols = c.execute(
            "select table_schema || '.' || table_name || '.' || column_name from information_schema.columns "
            "where (table_schema, table_name) in (('raw', 'dish_popularity'), ('marts', 'dim_dish'), "
            "('public', 'dishes')) "
            "and (column_name = any(%s) or column_name like 'pv60d%%' or column_name like '%%p\\_eaten%%' "
            "or column_name like '%%xcf%%')", (NEVER_LOADED,)).fetchall()
        assert cols == []
        tables = c.execute(
            "select table_schema, table_name from information_schema.tables "
            "where table_schema not in ('pg_catalog', 'information_schema') and table_type = 'BASE TABLE'").fetchall()
        for schema, table in tables:
            for marker in MARKERS:
                n = c.execute(f'select count(*) from "{schema}"."{table}" t where t::text like %s',
                              (f"%{marker}%",)).fetchone()[0]
                assert n == 0, f"{schema}.{table} carries the never-loaded marker {marker!r}"


def test_every_loaded_field_round_trips(test_db, popularity_delivery, tmp_path):
    """AC-11-42: scores are numbers equal to the delivered values; enums and the source text as delivered."""
    _catalog(test_db, tmp_path)
    _pop().load_popularity(test_db, *popularity_delivery)
    with psycopg.connect(test_db) as c:
        for want in _rows(popularity_delivery[0]):
            got = c.execute(
                f"select pop_global::numeric, pop_source::text, pop_home_cn::numeric, pop_home_cn_source, "
                f"china_tier::text from {TABLE} where dish_id = %s", (want["dish_id"],)).fetchone()
            assert got is not None, want["dish_id"]
            assert Decimal(str(got[0])) == Decimal(want["pop_global"]), want["dish_id"]
            assert got[1] == want["pop_source"], want["dish_id"]
            assert (None if got[2] is None else Decimal(str(got[2]))) == \
                (None if want["pop_home_CN"] == "" else Decimal(want["pop_home_CN"])), want["dish_id"]
            assert (got[3] or "", got[4] or "") == (want["pop_home_CN_source"], want["china_tier"]), want["dish_id"]


def test_numbers_are_typed(test_db, popularity_delivery, tmp_path):
    _catalog(test_db, tmp_path)
    _pop().load_popularity(test_db, *popularity_delivery)
    numeric = {"numeric", "double precision", "real"}
    with psycopg.connect(test_db) as c:
        row = c.execute(f"select pg_typeof(pop_global)::text, pg_typeof(pop_home_cn)::text from {TABLE} "
                        "where dish_id = 'T-9/ref'").fetchone()
    assert set(row) <= numeric, row


def test_a_null_pop_home_cn_stays_null_and_zero_stays_zero(test_db, popularity_delivery, tmp_path):
    """Rows without pop_home_CN are non-Chinese dishes: null, never 0. A delivered 0 (T-N1/ref) stays 0."""
    _catalog(test_db, tmp_path)
    _pop().load_popularity(test_db, *popularity_delivery)
    with psycopg.connect(test_db) as c:
        nulls = {r[0] for r in c.execute(f"select dish_id from {TABLE} where pop_home_cn is null").fetchall()}
        assert nulls == {"T-1/ref", "T-3/ref", "T-6/ref", "T-8/ref", "T-11/ref", "T-12/ref"}
        assert c.execute(f"select count(*) from {TABLE} where pop_home_cn is null "
                         "and (pop_home_cn_source is not null or china_tier is not null)").fetchone()[0] == 0
        assert c.execute(f"select pop_home_cn::numeric, pop_home_cn_source from {TABLE} "
                         "where dish_id = 'T-N1/ref'").fetchone() == (Decimal("0"), "fixture_tier_only")


def test_provenance_is_kept(test_db, popularity_delivery, tmp_path):
    """version and computed_at of each row, as delivered."""
    _catalog(test_db, tmp_path)
    _pop().load_popularity(test_db, *popularity_delivery)
    with psycopg.connect(test_db) as c:
        rows = c.execute(f"select version, to_char(computed_at, 'YYYY-MM-DD') from {TABLE}").fetchall()
    assert set(rows) == {("pop-v1", "2026-12-20")}
    assert len(rows) == 11


def test_unknown_dish_id_is_refused_and_nothing_loaded(test_db, tmp_path):
    """The loader refuses an id that is neither a catalog dish nor a relabelled dish, naming it."""
    pop = _pop()
    _catalog(test_db, tmp_path)

    def add_unknown(header, rows):
        return header, [*rows, dict(rows[0], dish_id="T-99/ref", concept_id="T-99")]

    with pytest.raises(pop.PopularityError, match=r"T-99/ref"):
        pop.load_popularity(test_db, *make_popularity_delivery(tmp_path / "d", edit=add_unknown))
    with psycopg.connect(test_db) as c:
        assert c.execute(f"select count(*) from {TABLE}").fetchone()[0] == 0


def test_new_relabel_dishes_are_unknown_until_the_relabel_is_loaded(test_db, popularity_delivery, tmp_path):
    """T-N1/ref and T-N2/ref exist only in the relabel delivery: without it they are unknown dish ids."""
    pop = _pop()
    _catalog(test_db, tmp_path, relabel=False)
    with pytest.raises(pop.PopularityError, match=r"T-N[12]/ref"):
        pop.load_popularity(test_db, *popularity_delivery)


def test_loading_twice_changes_nothing(test_db, popularity_delivery, tmp_path):
    pop = _pop()
    _catalog(test_db, tmp_path)
    pop.load_popularity(test_db, *popularity_delivery)
    with psycopg.connect(test_db) as c:
        first = sorted(c.execute(f"select dish_id, pop_global, pop_home_cn from {TABLE}").fetchall())
    assert pop.load_popularity(test_db, *popularity_delivery) == {TABLE: 11}
    with psycopg.connect(test_db) as c:
        assert sorted(c.execute(f"select dish_id, pop_global, pop_home_cn from {TABLE}").fetchall()) == first


def test_a_reload_replaces_the_values_of_a_dish(test_db, popularity_delivery, tmp_path):
    pop = _pop()
    _catalog(test_db, tmp_path)
    pop.load_popularity(test_db, *popularity_delivery)
    pop.load_popularity(test_db, *make_popularity_delivery(tmp_path / "v2", edit=_set("T-1/ref", pop_global="0.7")))
    with psycopg.connect(test_db) as c:
        assert c.execute(f"select count(*) from {TABLE} where dish_id = 'T-1/ref'").fetchone()[0] == 1
        assert c.execute(f"select pop_global::numeric from {TABLE} where dish_id = 'T-1/ref'").fetchone()[0] == \
            Decimal("0.7")


BAD_VALUES = [
    pytest.param({"pop_source": "wikipedia"}, id="pop_source-not-in-enum"),
    pytest.param({"pop_source": ""}, id="pop_source-empty"),
    pytest.param({"china_tier": "common"}, id="china_tier-not-in-enum"),
    pytest.param({"computed_at": "yesterday"}, id="computed_at-not-a-date"),
]


@pytest.mark.parametrize("values", BAD_VALUES)
def test_a_bad_value_is_refused_and_the_previous_load_kept(test_db, popularity_delivery, tmp_path, values):
    """AC-11-42: enums and types are enforced on load (in the file check or by the table); a refused file leaves the
    previous load untouched."""
    pop = _pop()
    _catalog(test_db, tmp_path)
    pop.load_popularity(test_db, *popularity_delivery)
    bad = make_popularity_delivery(tmp_path / "bad", edit=_set("T-2/ref", **values))
    with pytest.raises(pop.PopularityError):
        pop.load_popularity(test_db, *bad)
    with psycopg.connect(test_db) as c:
        assert c.execute(f"select count(*) from {TABLE}").fetchone()[0] == 11
        assert c.execute(f"select pop_source::text, china_tier::text from {TABLE} where dish_id = 'T-2/ref'"
                         ).fetchone() == ("wikimedia", "well_known")


TABLE_REFUSES = [
    pytest.param("pop_global = 1.0004", id="pop_global-above-1"),
    pytest.param("pop_global = -0.01", id="pop_global-below-0"),
    pytest.param("pop_global = null", id="pop_global-null"),
    pytest.param("pop_home_cn = 1.0004", id="pop_home_cn-above-1"),
    pytest.param("pop_home_cn_source = null", id="pop_home_cn-without-source"),
    pytest.param("pop_home_cn = null", id="source-without-pop_home_cn"),
]


@pytest.mark.parametrize("assignment", TABLE_REFUSES)
def test_the_raw_table_itself_refuses_out_of_range_and_unpaired_values(test_db, popularity_delivery, tmp_path,
                                                                        assignment):
    """AC-11-42: the range and paired-null rules are table constraints too, not only loader checks."""
    _catalog(test_db, tmp_path)
    _pop().load_popularity(test_db, *popularity_delivery)
    with psycopg.connect(test_db) as c, pytest.raises(psycopg.errors.IntegrityError):
        c.execute(f"update {TABLE} set {assignment} where dish_id = 'T-9/ref'")


# --------------------------------------------------------------------------------------------- CLI


def _sub():
    from flavor_pipeline import cli

    sub = next(a for a in cli.build_parser()._actions if a.dest == "cmd")
    assert "load-popularity" in sub.choices, "flavor-pipeline load-popularity (the #259 load step) is missing"
    return sub.choices["load-popularity"]


def test_cli_has_a_load_popularity_command_with_path_arguments():
    opts = {o for a in _sub()._actions for o in a.option_strings}
    assert {"--file", "--manifest", "--database-url"} <= opts


def test_cli_load_popularity_refuses_a_committable_path(capsys):
    from flavor_pipeline import cli

    _sub()
    code = cli.main(["load-popularity", "--database-url", NO_DATABASE,
                     "--file", str(POPULARITY_FIXTURE / POPULARITY_FILE),
                     "--manifest", str(POPULARITY_FIXTURE / POPULARITY_MANIFEST)])
    assert code != 0
    err = capsys.readouterr().err.lower()
    assert "git" in err or "commit" in err


def test_cli_load_popularity_loads_a_delivery(test_db, popularity_delivery, tmp_path, capsys):
    from flavor_pipeline import cli

    _sub()
    _catalog(test_db, tmp_path)
    csv_path, manifest = popularity_delivery
    capsys.readouterr()
    assert cli.main(["load-popularity", "--database-url", test_db, "--file", str(csv_path),
                     "--manifest", str(manifest)]) == 0
    out = capsys.readouterr().out
    assert TABLE in out and re.search(r"(?<![\w.-])11(?![\w.-])", out), out
    with psycopg.connect(test_db) as c:
        assert c.execute(f"select count(*) from {TABLE}").fetchone()[0] == 11


# ---------------------------------------------------------------------------------------- migration


def _migration() -> Path:
    files = [p for p in sorted(MIGRATIONS_DIR.glob("*.sql")) if "dish_popularity" in p.read_text(encoding="utf-8")]
    assert files, "no migration creates raw.dish_popularity yet"
    assert len(files) == 1, [p.name for p in files]
    return files[0]


def test_popularity_migration_follows_the_relabel_migration():
    """The popularity table arrives in a new migration after #258's 20261224200000 (planned: 20261225100000)."""
    p = _migration()
    assert p.name[:14] > "20261224200000", p.name
    assert p.name.startswith(MIGRATION_VERSION), f"planned version {MIGRATION_VERSION}, got {p.name}"


def test_popularity_migration_is_additive():
    """The migration only adds (tables, columns, constraints, indexes, comments, grants): it drops, renames,
    retypes and rewrites nothing, and changes no row."""
    text = _migration().read_text(encoding="utf-8")
    code = "\n".join(line.split("--")[0] for line in text.splitlines()).lower()
    for pattern in (r"\bdrop\b", r"\brename\b", r"\balter\s+column\b", r"\btruncate\b", r"\bdelete\s+from\b",
                    r"\bupdate\s+\S+\s+set\b", r"\binsert\s+into\b"):
        assert not re.search(pattern, code), f"the popularity migration is not additive: {pattern}"
    assert re.search(r"create\s+table\s+(if\s+not\s+exists\s+)?raw\.dish_popularity\b", code)


def test_existing_dish_rows_survive_the_migration(test_db, tmp_path):
    """After every migration (the popularity one included) the fixture catalog still loads in full and the
    popularity table starts empty."""
    _catalog(test_db, tmp_path, relabel=False)
    with psycopg.connect(test_db) as c:
        assert c.execute(f"select count(*) from {TABLE}").fetchone()[0] == 0
        assert c.execute("select count(*) from raw.catalog_dishes").fetchone()[0] == 10
