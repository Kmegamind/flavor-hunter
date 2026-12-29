"""#390: the `wrong` rows of a refused review file are recorded in the database (AC-11-88; AC-11-67 Block and AC-11-83
cite it) [safety].

- Table: migration 20261229200000_composition_refused_wrongs.sql adds only `raw.composition_refused_wrongs`
  (dish_id, marked_sha256, refused_file_sha256, review_file, refusal_reason, recorded_at, source, _loaded_at; unique
  (dish_id, refused_file_sha256, marked_sha256) with nulls not distinct; checks; no grants; update, delete and
  truncate raise).
- Recording: the gate stages one row per `wrong` row (trimmed, lower-cased) of a scannable refused file to
  `composition_refused_wrongs.csv`; `load` appends it before the verdicts and approvals; a re-run adds 0; an
  unscannable file and a run refused entirely record nothing; a refused file's rows never reach
  raw.composition_owner_reviews and its id is never expected.
- Blocking rows and Block (1)-(4): a hash row blocks the dish at that hash for good; a null-hash ("any hash") row
  blocks every hash until an accepted review recorded later marks the dish; gate, sheet, load and dbt
  (stg_catalog__dishes valid_approvals, assert_no_switch_on_wrong_verdict), also for an approval loaded earlier.
- Status: `python -m flavor_pipeline.composition_draft status` prints the counts and writes nothing.

Throwaway `fh_test_*` databases and the synthetic relabel scenario of draft_scenario.py; every review file here is
invented.
"""

from __future__ import annotations

import contextlib
import csv
import hashlib
import os
import re
import shutil
import uuid
from pathlib import Path

import draft_scenario as sc
import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_composition_owner_reviews import (
    APPROVAL_FILE,
    REVIEW_27,
    REVIEW_30,
    SEED,
    VERDICT_COLUMNS,
    VERDICT_FILE,
    _admin_or_skip,
    _cd,
    _draft_dir,
    _drop,
    _ext,
    _hashes,
    _label_version,
    _new_db,
    _rebuild_and_publish,
    _rows,
    _sha,
    _sheet_main,
    _sheet_rows,
    _sources,
    _stage,
    _staged,
    _verdicts,
    _write_review,
)
from test_relabel_catalog_safety import _relabel

from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import LoadError, load
from flavor_pipeline.migrate import MIGRATIONS_DIR, migrate

REPO = Path(__file__).resolve().parents[2]
MIGRATION_VERSION = "20261229200000"
MIGRATION_FILE = f"{MIGRATION_VERSION}_composition_refused_wrongs.sql"
TABLE = "raw.composition_refused_wrongs"
RW_FILE = "composition_refused_wrongs.csv"
RW_COLUMNS = ["dish_id", "marked_sha256", "refused_file_sha256", "review_file", "refusal_reason", "recorded_at",
              "source"]
TABLE_COLUMNS = [*RW_COLUMNS, "_loaded_at"]
DBT_TEST = "assert_no_switch_on_wrong_verdict"
REVIEW_31 = "spot_check_composition_owner_reviewed_2026-12-31.csv"
D1 = sc.PLAIN  # T-P010/ref: `wrong` at its valid hash in the refused file
D2 = "T-P011/ref"  # `Wrong` with a malformed hash: an any-hash row
OKD = "T-P012/ref"  # `ok` in an accepted review file next to the refused one
D4 = "T-P013/ref"  # Block (4): approved and switched, then marked `wrong` in a refused file
X4 = "T-P014/ref"
BAD_HASH = "not-a-hash"


# ------------------------------------------------------------------------------- helpers


def _table_exists(url: str) -> bool:
    return _rows(url, "select to_regclass(%s)", (TABLE,))[0][0] is not None


def _refused_rows(url: str) -> list[tuple] | None:
    """Every row of raw.composition_refused_wrongs, every column as text (None before the migration)."""
    if not _table_exists(url):
        return None
    return _rows(url, "select dish_id, marked_sha256, refused_file_sha256, review_file, refusal_reason, "
                      "recorded_at::text, source, _loaded_at::text from raw.composition_refused_wrongs "
                      "order by dish_id, marked_sha256 nulls first")


def _db_state(url: str) -> dict:
    return {
        "refused": _refused_rows(url),
        "verdicts": _verdicts(url),
        "approvals": _rows(url, "select dish_id, label_version, draft_sha256, sheet_sha256, approved_at::text, "
                                "approval_kind, review_id from raw.composition_draft_approvals "
                                "order by review_id, dish_id"),
        "sources": sorted(_sources(url).items()),
    }


def _write(path: Path, rows: list[dict], cols: list[str]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore", lineterminator="\r\n")
        w.writeheader()
        w.writerows(rows)


def _full_staging(staging: Path, dest: Path, *, approvals: list[dict] | None = None,
                  verdicts: list[dict] | None = None, refused: list[dict] | None = None) -> Path:
    """The committed staging fixtures plus the gate's three files from `staging` (or the rows given; a file with no
    source is written with its header only)."""
    cd = _cd()
    dest = Path(shutil.copytree(STAGING_FIXTURES, dest))
    for name, rows, cols in ((APPROVAL_FILE, approvals, list(cd.APPROVAL_COLUMNS)),
                             (VERDICT_FILE, verdicts, VERDICT_COLUMNS), (RW_FILE, refused, RW_COLUMNS)):
        if rows is None and (staging / name).exists():
            shutil.copy(staging / name, dest / name)
            continue
        _write(dest / name, rows or [], cols)
    return dest


def _approved(staging: Path) -> set[tuple[str, str]]:
    return {(r["dish_id"], r["draft_sha256"]) for r in _staged(staging, APPROVAL_FILE)}


def _groups(row: dict) -> set[str]:
    return {g.strip() for g in row["picked_as"].split(";")}


def _template_copy(admin: str, src_name: str, suffix: str) -> tuple[str, str]:
    return _new_db(admin, suffix, template=src_name)


# ------------------------------------------------------------------------------- fixtures


@pytest.fixture(scope="module")
def base(tmp_path_factory):
    """The built draft scenario (catalog fixtures + synthetic relabel delivery, built and published)."""
    rl = _relabel()
    _cd()
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "refw")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        migrate(url)
        load(url, _full_staging(Path("/nonexistent"), tmp_path_factory.mktemp("base") / "staging"))
        _rebuild_and_publish(url)
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("refw"), edit_dishes=sc.edit_dishes,
                                                    edit_sources=sc.edit_sources))
        _rebuild_and_publish(url)
        pending = set(r[0] for r in _rows(url, "select dish_id from public.dishes where source = 'relabel_pending'"))
        assert {D1, D2, OKD, D4, X4} <= pending, "the scenario dishes must be relabel_pending"
        yield {"admin": admin, "name": name, "url": url}
    finally:
        _drop(admin, name)


@pytest.fixture
def clone(base):
    name, url = _new_db(base["admin"], "refwc", template=base["name"])
    try:
        yield url
    finally:
        _drop(base["admin"], name)


@pytest.fixture(scope="module")
def scenario(base, tmp_path_factory):
    """The AC-11-88 Tests sequence on one database:
    1. the draft folder holds an accepted review file (OKD `ok`) and a refused one (D1 `wrong` at its hash, D2
       `Wrong` with a malformed hash); `stage` + `load`; then `stage` + `load` again;
       (a copy of the database is kept here as `after_load`)
    2. the refused file is deleted; `sheet` writes a fresh sheet, marked all `ok`; `stage` + `load`, dbt build and
       publish;
    3. `stage` + `load`, dbt build and publish once more (D2's null-hash row is now released by the sheet's `ok`
       recorded in step 2)."""
    cd = _cd()
    admin = base["admin"]
    name, url = _new_db(admin, "refwsc", template=base["name"])
    kept: list[str] = []
    try:
        tmp = tmp_path_factory.mktemp("scenario")
        h = _hashes(url)
        ext = _ext(tmp)
        d = _draft_dir(ext)
        _write_review(d, REVIEW_27, [{"dish_id": OKD, "draft_sha256": h[OKD], "verdict": "ok"}])
        refused = _write_review(d, REVIEW_30, [
            {"dish_id": D1, "draft_sha256": h[D1], "verdict": "wrong", "note": "invented: hidden wheat"},
            {"dish_id": D2, "draft_sha256": BAD_HASH, "verdict": "Wrong", "note": "invented: hidden pork"}])
        refused_id = _sha(refused)
        out: dict = {"url": url, "h": h, "refused_id": refused_id}
        with pytest.MonkeyPatch.context() as mp:
            out["code1"] = _stage(ext, url, tmp / "stg1", mp)
            out["staged_rw1"] = _staged(tmp / "stg1", RW_FILE)
            out["staged_v1"] = _staged(tmp / "stg1", VERDICT_FILE)
            out["rw_header"] = (tmp / "stg1" / RW_FILE).read_text(encoding="utf-8").splitlines()[:1] \
                if (tmp / "stg1" / RW_FILE).exists() else []
            load(url, _full_staging(tmp / "stg1", tmp / "full1"))
            out["table1"] = _refused_rows(url)
            out["verdicts1"] = _verdicts(url)
            out["code2"] = _stage(ext, url, tmp / "stg2", mp)
            load(url, _full_staging(tmp / "stg2", tmp / "full2"))
            out["table2"] = _refused_rows(url)

            ln, _ = _template_copy(admin, name, "refwal")
            kept.append(ln)
            out["after_load"] = ln

            refused.unlink()
            out["sheet_code"] = _sheet_main(ext, url, seed=SEED + 3)
            sheet = d / cd.SHEET_FILE
            out["sheet_rows"] = _sheet_rows(sheet) if sheet.exists() else {}
            if sheet.exists():
                sc.write_marked(sheet)  # all ok, D1 and D2 too
            out["code3"] = _stage(ext, url, tmp / "stg3", mp)
            out["approved3"] = _approved(tmp / "stg3")
            load(url, _full_staging(tmp / "stg3", tmp / "full3"))
            _rebuild_and_publish(url)
            out["sources3"] = _sources(url)
            out["code4"] = _stage(ext, url, tmp / "stg4", mp)
            out["approved4"] = _approved(tmp / "stg4")
            load(url, _full_staging(tmp / "stg4", tmp / "full4"))
            _rebuild_and_publish(url)
            out["sources4"] = _sources(url)
            out["verdicts_end"] = _verdicts(url)
        yield out
    finally:
        for n in kept:
            _drop(admin, n)
        _drop(admin, name)


# ------------------------------------------------------------------------------- Table (static)


def test_migration_file_adds_only_the_refused_table():
    """AC-11-88 Table: one migration 20261229200000_composition_refused_wrongs.sql; it creates
    raw.composition_refused_wrongs and its triggers, grants nothing and changes no existing row."""
    files = sorted(MIGRATIONS_DIR.glob(f"{MIGRATION_VERSION}_*.sql"))
    assert [f.name for f in files] == [MIGRATION_FILE], f"expected {MIGRATION_FILE}, found {[f.name for f in files]}"
    text = files[0].read_text(encoding="utf-8").lower()
    assert re.findall(r"create table (?:if not exists )?([\w.]+)", text) == [TABLE]
    assert "trigger" in text and "truncate" in text and "nulls not distinct" in text
    assert not re.search(r"^\s*grant\b", text, re.M), "raw tables have no grants to app roles"
    assert not re.search(r"^\s*(insert\s+into|delete\s+from|update\s+\w|alter\s+table)", text, re.M), \
        "changes no existing table or row"


def test_refused_staging_file_is_wired_before_the_verdicts_and_approvals():
    """AC-11-88 Recording: the staging file `composition_refused_wrongs.csv` is loaded into
    raw.composition_refused_wrongs append-only by (dish_id, refused_file_sha256, marked_sha256), before the verdict
    and approval rows, and the table is never in the list `load` truncates."""
    from flavor_pipeline import load as ld
    from flavor_pipeline import run

    assert run.OUT.get("composition_refused_wrongs") == RW_FILE
    names = [t.table for t in ld.TABLES]
    assert "composition_refused_wrongs" in names, names
    t = ld.TABLES[names.index("composition_refused_wrongs")]
    assert t.csv == RW_FILE and tuple(t.columns) == tuple(RW_COLUMNS)
    assert tuple(t.append_key or ()) == ("dish_id", "refused_file_sha256", "marked_sha256")
    assert names.index("composition_refused_wrongs") < names.index("composition_owner_reviews")
    assert names.index("composition_refused_wrongs") < names.index("composition_draft_approvals")


def test_source_never_updates_deletes_or_truncates_the_refused_table():
    """AC-11-88 Tests: no `update`, `delete` or `truncate` of raw.composition_refused_wrongs in pipeline/src."""
    bad = re.compile(r"(update|delete\s+from|truncate)\b[^;\"']{0,80}composition_refused_wrongs", re.I | re.S)
    hits = [str(p.relative_to(REPO)) for p in (REPO / "pipeline" / "src").rglob("*")
            if p.is_file() and p.suffix in (".py", ".sql") and bad.search(p.read_text(encoding="utf-8"))]
    assert hits == []


def test_dbt_declares_the_source_and_reads_it_in_the_switch_and_the_error_test():
    """AC-11-88 Block (4): `composition_refused_wrongs` is a dbt source, read by stg_catalog__dishes (valid_approvals)
    and by the error-severity test assert_no_switch_on_wrong_verdict."""
    sources = (REPO / "pipeline" / "dbt" / "models" / "staging" / "_sources.yml").read_text(encoding="utf-8")
    assert re.search(r"-\s*name:\s*composition_refused_wrongs\b", sources), "no dbt source composition_refused_wrongs"
    model = (REPO / "pipeline" / "dbt" / "models" / "staging" / "stg_catalog__dishes.sql").read_text(encoding="utf-8")
    assert "composition_refused_wrongs" in model, "valid_approvals must read the refused wrong rows"
    files = sorted((REPO / "pipeline" / "dbt" / "tests").rglob(f"{DBT_TEST}.sql"))
    assert len(files) == 1
    text = files[0].read_text(encoding="utf-8")
    assert "composition_refused_wrongs" in text and re.search(r"severity\s*=\s*['\"]error['\"]", text)


def test_expected_review_ids_never_read_the_refused_table():
    """AC-11-88 Not a review id: the expected review ids (AC-11-68) are not read from raw.composition_refused_wrongs."""
    import inspect

    src = inspect.getsource(_cd().expected_review_ids)
    assert "composition_refused_wrongs" not in src and "refused_file_sha256" not in src


# ------------------------------------------------------------------------------- Table (database)


@pytest.fixture(scope="module")
def migrated():
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "refwmig")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        migrate(url)
        yield url
    finally:
        _drop(admin, name)


def _valid_row(**kw) -> dict:
    return {"dish_id": "T-P010/ref", "marked_sha256": "a" * 64, "refused_file_sha256": "b" * 64,
            "review_file": REVIEW_30, "refusal_reason": "refused: a verdict is not `ok` or `wrong`",
            "recorded_at": "2026-12-29T00:00:00+00:00", "source": "composition_draft", **kw}


def _insert(conn, row: dict) -> None:
    cols = list(row)
    conn.execute(sql.SQL("insert into raw.composition_refused_wrongs ({}) values ({})").format(
        sql.SQL(", ").join(map(sql.Identifier, cols)), sql.SQL(", ").join([sql.Placeholder()] * len(cols))),
        [row[c] for c in cols])


def test_table_columns_and_not_null(migrated):
    """AC-11-88 Table: the columns; all not null except marked_sha256; _loaded_at defaults to now(); no foreign
    keys."""
    assert _table_exists(migrated), f"{TABLE} does not exist after the migrations"
    cols = {r[0]: (r[1], r[2], r[3]) for r in _rows(migrated, """
        select column_name, data_type, is_nullable, column_default from information_schema.columns
        where table_schema = 'raw' and table_name = 'composition_refused_wrongs'""")}
    assert sorted(cols) == sorted(TABLE_COLUMNS), cols
    for c in ("dish_id", "refused_file_sha256", "review_file", "refusal_reason", "source"):
        assert cols[c][:2] == ("text", "NO"), (c, cols[c])
    assert cols["marked_sha256"][:2] == ("text", "YES")
    assert cols["recorded_at"][:2] == ("timestamp with time zone", "NO")
    assert cols["_loaded_at"][0] == "timestamp with time zone" and "now()" in (cols["_loaded_at"][2] or "")
    fks = _rows(migrated, "select conname from pg_constraint "
                          "where conrelid = 'raw.composition_refused_wrongs'::regclass and contype = 'f'")
    assert fks == []


def test_unique_key_treats_nulls_as_equal(migrated):
    """AC-11-88 Table: unique (dish_id, refused_file_sha256, marked_sha256) with nulls not distinct: a second
    any-hash row for the same dish and file is refused, as is a repeated hash row; another file is allowed."""
    assert _table_exists(migrated), f"{TABLE} does not exist after the migrations"
    key = f"T-uniq-{uuid.uuid4().hex[:6]}/ref"
    with psycopg.connect(migrated, autocommit=True) as c:
        _insert(c, _valid_row(dish_id=key, marked_sha256=None))
        with pytest.raises(psycopg.Error):
            _insert(c, _valid_row(dish_id=key, marked_sha256=None))
        _insert(c, _valid_row(dish_id=key))
        with pytest.raises(psycopg.Error):
            _insert(c, _valid_row(dish_id=key))
        _insert(c, _valid_row(dish_id=key, marked_sha256=None, refused_file_sha256="c" * 64))
        assert c.execute("select count(*) from raw.composition_refused_wrongs where dish_id = %s",
                         (key,)).fetchone() == (3,)


BAD_ROWS = {
    "dish_id_blank": {"dish_id": " "},
    "dish_id_null": {"dish_id": None},
    "hash_upper": {"marked_sha256": "A" * 64},
    "hash_short": {"marked_sha256": "a" * 63},
    "hash_blank": {"marked_sha256": ""},
    "file_id_not_hex": {"refused_file_sha256": "z" * 64},
    "file_id_null": {"refused_file_sha256": None},
    "review_file_blank": {"review_file": "  "},
    "reason_blank": {"refusal_reason": ""},
    "reason_null": {"refusal_reason": None},
    "recorded_at_null": {"recorded_at": None},
    "source_other": {"source": "manual"},
}


@pytest.mark.parametrize("case", sorted(BAD_ROWS))
def test_table_checks_refuse_a_bad_row(migrated, case):
    """AC-11-88 Table: dish_id, review_file and refusal_reason not blank; marked_sha256 null or 64 lowercase hex;
    refused_file_sha256 64 lowercase hex; source `composition_draft`; every column but marked_sha256 not null."""
    assert _table_exists(migrated), f"{TABLE} does not exist after the migrations"
    with psycopg.connect(migrated) as c:
        with pytest.raises(psycopg.Error):
            _insert(c, {**_valid_row(dish_id=f"T-bad-{case}/ref"), **BAD_ROWS[case]})
        c.rollback()


@pytest.mark.parametrize("stmt", ["update raw.composition_refused_wrongs set review_file = 'x' where dish_id = %s",
                                  "update raw.composition_refused_wrongs set recorded_at = recorded_at "
                                  "where dish_id = %s",
                                  "delete from raw.composition_refused_wrongs where dish_id = %s",
                                  "truncate raw.composition_refused_wrongs"])
def test_update_delete_truncate_each_raise(migrated, stmt):
    """AC-11-88 Table: triggers raise on every update (even a no-op one), delete and truncate; the row stays."""
    assert _table_exists(migrated), f"{TABLE} does not exist after the migrations"
    key = f"T-trig-{uuid.uuid4().hex[:6]}/ref"
    with psycopg.connect(migrated, autocommit=True) as c:
        _insert(c, _valid_row(dish_id=key))
        with pytest.raises(psycopg.Error):
            c.execute(stmt, (key,) if "%s" in stmt else None)
        assert c.execute("select review_file from raw.composition_refused_wrongs where dish_id = %s",
                         (key,)).fetchall() == [(REVIEW_30,)]
    bits = _rows(migrated, "select coalesce(bit_or(tgtype::int), 0) from pg_trigger "
                           "where tgrelid = 'raw.composition_refused_wrongs'::regclass and not tgisinternal")[0][0]
    assert bits & 8 and bits & 16 and bits & 32, f"triggers on update, delete and truncate (tgtype bits {bits})"


def test_table_has_no_grants_to_app_roles(migrated):
    """AC-11-88 Table: like every raw table, no privilege for anon, authenticated or service_role."""
    assert _table_exists(migrated), f"{TABLE} does not exist after the migrations"
    privileges = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]
    with psycopg.connect(migrated) as c:
        granted = {role: [p for p in privileges if c.execute(
            "select has_table_privilege(%s, 'raw.composition_refused_wrongs', %s)", (role, p)).fetchone()[0]]
            for role in ("anon", "authenticated", "service_role")}
    assert granted == {"anon": [], "authenticated": [], "service_role": []}


def test_migration_changes_no_existing_row(tmp_path):
    """AC-11-88 Table: the migration changes no existing row (verdict and approval rows written before it are
    unchanged)."""
    admin = _admin_or_skip()
    before = tmp_path / "migrations"
    before.mkdir()
    for f in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if f.name.split("_", 1)[0] < MIGRATION_VERSION:
            shutil.copy(f, before / f.name)
    name, url = _new_db(admin, "refwbf")
    try:
        migrate(url, before)
        assert not _table_exists(url)
        with psycopg.connect(url, autocommit=True) as c:
            c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, sheet_sha256,"
                      " approved_at, approval_kind, review_id) values ('T-P010/ref', 'relabel-v2.4', %s, %s, "
                      "'2026-12-27T00:00:00+00:00', 'owner_review', %s)", ("a" * 64, "b" * 64, "b" * 64))
            c.execute("insert into raw.composition_owner_reviews (dish_id, draft_sha256, verdict, review_id, "
                      "review_file, recorded_at, source) values ('T-P010/ref', %s, 'wrong', %s, %s, "
                      "'2026-12-28T00:00:00+00:00', 'composition_draft')", ("a" * 64, "c" * 64, REVIEW_27))
        q1, q2 = "select * from raw.composition_draft_approvals", "select * from raw.composition_owner_reviews"
        rows = (_rows(url, q1), _rows(url, q2))
        migrate(url)
        assert _table_exists(url), f"{TABLE} was not added by {MIGRATION_FILE}"
        assert (_rows(url, q1), _rows(url, q2)) == rows
        assert _refused_rows(url) == []
    finally:
        _drop(admin, name)


# ------------------------------------------------------------------------------- Recording


def test_run_stages_one_row_per_wrong_row_of_the_refused_file(scenario):
    """AC-11-88 Recording [safety]: one staged row per `wrong` row (trimmed, lower-cased) of the scannable refused
    file: D1 with its hash, D2 (`Wrong`, malformed hash) with a null (blank) marked_sha256; refused_file_sha256 is the
    file's sha256, review_file its name, refusal_reason set, source composition_draft."""
    assert scenario["code1"] == 0
    assert scenario["rw_header"] == [",".join(RW_COLUMNS)], "the staging file's columns"
    rows = scenario["staged_rw1"]
    got = {(r["dish_id"], r["marked_sha256"]) for r in rows}
    assert got == {(D1, scenario["h"][D1]), (D2, "")}
    for r in rows:
        assert r["refused_file_sha256"] == scenario["refused_id"]
        assert r["review_file"] == REVIEW_30
        assert r["refusal_reason"].strip()
        assert r["source"] == "composition_draft"
        assert r["recorded_at"].strip()


def test_recorded_at_is_the_run_timestamp_shared_with_the_verdicts(scenario):
    """AC-11-88 Table: recorded_at is the gate's run timestamp, one value per run, the same value the run writes to
    the verdict rows."""
    rw = {r["recorded_at"] for r in scenario["staged_rw1"]}
    v = {r["recorded_at"] for r in scenario["staged_v1"]}
    assert len(rw) == 1 and v and rw == v


def test_no_row_of_the_refused_file_reaches_the_verdicts(scenario):
    """AC-11-88 Not a review id: no row of the refused file is staged or loaded as a verdict; the accepted file's
    `ok` is."""
    assert scenario["refused_id"] not in {r["review_id"] for r in scenario["staged_v1"]}
    assert OKD in {r["dish_id"] for r in scenario["staged_v1"]}
    assert scenario["refused_id"] not in {r[3] for r in scenario["verdicts_end"] or []}


def test_load_appends_the_rows_without_nulls_except_the_any_hash(scenario):
    """AC-11-88 Recording, spec rule 4: after `load` the table holds the two rows; every column but marked_sha256 is
    non-null and non-blank; the null rate of marked_sha256 is the share of any-hash rows (1 of 2)."""
    rows = scenario["table1"]
    assert rows is not None, f"{TABLE} does not exist"
    assert {(r[0], r[1]) for r in rows} == {(D1, scenario["h"][D1]), (D2, None)}
    for i, col in enumerate(TABLE_COLUMNS):
        if col != "marked_sha256":
            assert all(r[i] is not None and str(r[i]).strip() for r in rows), col
    assert sum(r[1] is None for r in rows) == 1


def test_rerun_adds_zero_rows_and_keeps_every_row(scenario):
    """AC-11-88 Recording: re-running `run` and `load` on the same files adds 0 rows; a key already there is kept
    unchanged (its recorded_at and _loaded_at too), the any-hash row included."""
    assert scenario["code2"] == 0
    assert scenario["table1"], f"{TABLE} is empty or missing after the first load"
    assert scenario["table2"] == scenario["table1"]


# ------------------------------------------------------------------------------- after the file is deleted


def test_deleting_the_refused_file_stops_nothing(scenario):
    """AC-11-88 Not a review id: after the refused file is deleted, `sheet` and `run` do not refuse."""
    assert scenario["sheet_code"] == 0
    assert scenario["code3"] == 0


def test_blocked_dishes_are_on_the_next_sheet_as_wrong_fixed(scenario):
    """AC-11-88 Block (2): D1 (hash row) and D2 (unreleased any-hash row) are on the next sheet as `wrong_fixed`,
    never sampled."""
    rows = scenario["sheet_rows"]
    for dish in (D1, D2):
        assert dish in rows, f"{dish} is not on the next sheet"
        assert "wrong_fixed" in _groups(rows[dish]) and "sample" not in _groups(rows[dish]), rows[dish]["picked_as"]


def test_blocked_dishes_get_no_approval_and_stay_pending(scenario):
    """AC-11-88 Block (1), (4) [safety]: with the refused file gone and a fresh sheet marked all `ok`, neither D1 nor
    D2 gets an approval of either kind, and both stay relabel_pending after dbt build and publish."""
    assert not {d for d, _ in scenario["approved3"]} & {D1, D2}
    assert scenario["sources3"][D1] == "relabel_pending"
    assert scenario["sources3"][D2] == "relabel_pending"


def test_any_hash_row_is_released_by_a_later_accepted_review(scenario):
    """AC-11-88 Blocking rows (D7): once the sheet's `ok` for D2 is recorded (a later run than the refused row), an
    `ok` on D2's current hash approves it and D2 switches; D1's hash row is never released."""
    assert (D2, scenario["h"][D2]) in scenario["approved4"]
    assert scenario["sources4"][D2] == "catalog"
    assert D1 not in {d for d, _ in scenario["approved4"]}
    assert scenario["sources4"][D1] == "relabel_pending"


# ------------------------------------------------------------------------------- Block (3): load


@pytest.fixture
def after_load(scenario, base):
    name, url = _new_db(base["admin"], "refwalc", template=scenario["after_load"])
    try:
        yield url
    finally:
        _drop(base["admin"], name)


@pytest.mark.parametrize("dish", [D1, D2])
def test_load_stops_on_a_staged_approval_on_a_blocked_hash(scenario, after_load, tmp_path, dish):
    """AC-11-88 Block (3) [safety]: `load` with a hand-written staged approval on a blocked (dish, hash) stops, names
    the dish and leaves the database unchanged: D1 at its marked hash, D2 at its current hash (any-hash row)."""
    url = after_load
    h = scenario["h"][dish]
    rid = hashlib.sha256(f"hand-written approval {dish}".encode()).hexdigest()
    approval = {"dish_id": dish, "label_version": _label_version(url, dish), "draft_sha256": h,
                "sheet_sha256": rid, "approved_at": "2026-12-29T00:00:00+00:00", "approval_kind": "sheet",
                "review_id": rid}
    staging = _full_staging(tmp_path / "none", tmp_path / "full", approvals=[approval], verdicts=[], refused=[])
    before = _db_state(url)
    assert before["refused"], f"{TABLE} must hold the refused rows here"
    with pytest.raises(LoadError) as e:
        load(url, staging)
    assert dish in str(e.value)
    assert _db_state(url) == before


# ------------------------------------------------------------------------------- Block (4) and Status


def test_approval_loaded_before_a_refused_wrong_stops_switching(clone, tmp_path, monkeypatch, capsys):
    """AC-11-88 Block (4), Status [safety]: an `ok` approves D4 at h and D4 switches; later a refused file (refused
    for a capitalised `OK` on another dish) marks D4 `wrong` at h and is loaded. On the stale build (D4 still
    catalog) assert_no_switch_on_wrong_verdict fails; `status` prints the refused row count and the one standing
    approval it blocks, writing nothing; after dbt build and publish D4 is relabel_pending again and the test
    passes."""
    url = clone
    h = _hashes(url)[D4]
    ext = _ext(tmp_path)
    d = _draft_dir(ext)
    _write_review(d, REVIEW_27, [{"dish_id": D4, "draft_sha256": h, "verdict": "ok"}])
    assert _stage(ext, url, tmp_path / "stg1", monkeypatch) == 0
    assert (D4, h) in _approved(tmp_path / "stg1")
    load(url, _full_staging(tmp_path / "stg1", tmp_path / "full1"))
    _rebuild_and_publish(url)
    assert _sources(url)[D4] == "catalog"
    assert run_dbt(["test", "--select", DBT_TEST], url) == 0

    refused = _write_review(d, REVIEW_31, [
        {"dish_id": D4, "draft_sha256": h, "verdict": "wrong", "note": "invented: hidden pork"},
        {"dish_id": X4, "draft_sha256": _hashes(url)[X4], "verdict": "OK"}])
    assert _stage(ext, url, tmp_path / "stg2", monkeypatch) == 0
    assert {(r["dish_id"], r["marked_sha256"]) for r in _staged(tmp_path / "stg2", RW_FILE)} == {(D4, h)}
    load(url, _full_staging(tmp_path / "stg2", tmp_path / "full2"))
    assert {(r[0], r[1]) for r in _refused_rows(url) or []} == {(D4, h)}
    assert run_dbt(["test", "--select", DBT_TEST], url) != 0, "a catalog dish on a refused wrong hash must fail"

    refused.unlink()
    before = _db_state(url)
    files = sorted(p.name for p in d.iterdir())
    capsys.readouterr()
    with contextlib.suppress(SystemExit):
        _cd().main(["status", "--external-dir", str(ext), "--database-url", url])
    lines = "".join(capsys.readouterr()).lower().splitlines()
    refused_lines = [ln for ln in lines if re.search(r"refused[ _]wrong", ln)]
    assert any(re.search(r"(?<![\w.])1(?![\w.])", ln) for ln in refused_lines), \
        "status prints the number of rows of raw.composition_refused_wrongs (1)"
    assert any("approval" in ln and re.search(r"(?<![\w.])1(?![\w.])", ln) for ln in refused_lines), \
        "status prints how many standing approval rows the refused rows block (1)"
    assert _db_state(url) == before
    assert sorted(p.name for p in d.iterdir()) == files

    _rebuild_and_publish(url)
    assert _sources(url)[D4] == "relabel_pending", "an approval loaded before the refused wrong must not switch D4"
    assert run_dbt(["test", "--select", DBT_TEST], url) == 0


# ------------------------------------------------------------------------------- what records nothing


def test_unscannable_refused_file_records_nothing(clone, tmp_path, monkeypatch):
    """AC-11-88 Recording: a refused file that cannot be scanned (not UTF-8) records nothing, even with a `wrong`
    row."""
    url = clone
    h = _hashes(url)[D1]
    ext = _ext(tmp_path)
    d = _draft_dir(ext)
    text = ("# Owner review (invented test file) caf\u00e9\n"
            "dish_id,picked_as,canonical_name,label_warn,draft_sha256,verdict,note\n"
            f"{D1},sample,x,,{h},wrong,invented\n")
    (d / REVIEW_30).write_bytes(text.encode("latin-1"))
    assert _stage(ext, url, tmp_path / "stg", monkeypatch) == 0
    assert _staged(tmp_path / "stg", RW_FILE) == []
    load(url, _full_staging(tmp_path / "stg", tmp_path / "full"))
    assert _refused_rows(url) == []


def test_run_refused_entirely_records_nothing(clone, tmp_path, monkeypatch):
    """AC-11-88 Recording: a run the gate refuses entirely (AC-11-68 Refusal: an expected review id is missing)
    stages no refused row, even with a scannable refused file in the folder."""
    url = clone
    old_id = hashlib.sha256(b"an owner review file that is gone (refused wrongs test)").hexdigest()
    with psycopg.connect(url, autocommit=True) as c:
        c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, sheet_sha256, "
                  "approved_at, approval_kind, review_id) values (%s, %s, %s, %s, now(), 'owner_review', %s)",
                  (OKD, _label_version(url, OKD), _hashes(url)[OKD], old_id, old_id))
    ext = _ext(tmp_path)
    _write_review(_draft_dir(ext), REVIEW_30, [
        {"dish_id": D1, "draft_sha256": _hashes(url)[D1], "verdict": "wrong"},
        {"dish_id": D2, "draft_sha256": BAD_HASH, "verdict": "wrong"}])
    assert _stage(ext, url, tmp_path / "stg", monkeypatch) == 1
    assert _staged(tmp_path / "stg", RW_FILE) == []
    assert _table_exists(url), f"{TABLE} does not exist after the migrations"
    assert _refused_rows(url) == []
