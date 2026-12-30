"""#334: the owner's composition verdicts are kept in the database (AC-11-67, AC-11-68, AC-11-69; AC-11-56 cites
them) [safety].

- AC-11-67 Table: migration 20261229100000 adds `raw.composition_owner_reviews` (dish_id, draft_sha256, verdict,
  review_id, review_file, recorded_at, source, _loaded_at; key dish_id + review_id; no grants; update, delete and
  truncate raise).
- AC-11-67 Recording: the gate in `flavor-pipeline run` / `stage` stages every marked row of every readable review
  file and of the marked current sheet to `composition_owner_reviews.csv`; `load` appends it (key already there:
  kept); a re-run adds 0 rows.
- AC-11-67 Block: a `wrong` (dish, hash) in the table blocks gate approvals, sampling, `load` of a staged approval
  on it, and the dbt switch (also an approval loaded before the `wrong` row; error test
  `assert_no_switch_on_wrong_verdict`).
- AC-11-68: a review id the database expects that no file in the draft folder has stops `run` / `stage` / `all`
  (exit 1, status `refused_review_file_missing`, nothing written) and `sheet`; `load` repeats the check; no draft
  folder (the weekly run) checks nothing; `status` lists found and missing ids.
- AC-11-69 Backfill: the first run + load records every marked row of the owner's review files (fixtures shaped like
  the real files: 83 rows with 77 `ok` / 6 `wrong`, and 20 rows with 12 `ok` / 8 `wrong`).

Throwaway `fh_test_*` databases, the synthetic relabel scenario of draft_scenario.py; every review file here is
invented (no real dish row or review file is copied into git).
"""

import contextlib
import csv
import hashlib
import io
import json
import os
import re
import shutil
import uuid
from pathlib import Path

import draft_scenario as sc
import psycopg
import pytest
from conftest import FIXTURES, STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_relabel_catalog_safety import _admin_url, _relabel

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import LoadError, load
from flavor_pipeline.migrate import MIGRATIONS_DIR, migrate

REPO = Path(__file__).resolve().parents[2]
MIGRATION_VERSION = "20261229100000"
MIGRATION_FILE = f"{MIGRATION_VERSION}_composition_owner_reviews.sql"
TABLE = "raw.composition_owner_reviews"
VERDICT_FILE = "composition_owner_reviews.csv"
APPROVAL_FILE = "composition_draft_approvals.csv"
VERDICT_COLUMNS = ["dish_id", "draft_sha256", "verdict", "review_id", "review_file", "recorded_at", "source"]
TABLE_COLUMNS = [*VERDICT_COLUMNS, "_loaded_at"]
DBT_TEST = "assert_no_switch_on_wrong_verdict"
REFUSED = "refused_review_file_missing"
RESTORE_MSG = "restore the review file byte for byte into data/external/composition_draft/"
SHEET_FILE = "spot_check_composition.csv"
REVIEW_27 = "spot_check_composition_owner_reviewed_2026-12-27.csv"
REVIEW_27B = "spot_check_composition_owner_reviewed_2026-12-27b.csv"
REVIEW_30 = "spot_check_composition_owner_reviewed_2026-12-30.csv"
RUN_ALONE = ("assert_composition_draft_complete", "assert_dietary_draft_never_permissive",
             "assert_catalog_dish_has_country")
SEED = 264
UNTOUCHED = sc.PLAIN  # T-P010/ref: unflagged, known structure, a country; no expansion trigger
OTHER = "T-P011/ref"

# #383 (test time): every test of this module on one xdist worker, so the module fixtures (`base` and the clones of it)
# are built once instead of once per worker. Takes effect with `pytest -n 4 --dist loadgroup`; with the default
# `--dist load` the mark does nothing.
pytestmark = pytest.mark.xdist_group("composition_owner_reviews")


# ------------------------------------------------------------------------------- helpers


def _cd():
    try:
        from flavor_pipeline import composition_draft
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.composition_draft does not exist: {e}")
    return composition_draft


def _rows(url: str, query, params=()) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(query, params).fetchall()


def _new_db(admin: str, suffix: str, template: str | None = None) -> tuple[str, str]:
    from flavor_pipeline.database import with_dbname

    name = f"fh_test_{uuid.uuid4().hex[:8]}_{suffix}"
    with psycopg.connect(admin, autocommit=True) as c:
        if template:
            c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name), sql.Identifier(template)))
        else:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    return name, with_dbname(admin, name)


def _drop(admin: str, name: str) -> None:
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _admin_or_skip() -> str:
    from flavor_pipeline.database import with_dbname

    admin = _admin_url()
    if not admin:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    return with_dbname(admin, "postgres")


def _rebuild_and_publish(url: str) -> None:
    assert run_dbt(["build", "--exclude", *RUN_ALONE], url) == 0, "dbt build failed"
    pub.publish(url, gates_exit_code=0)


def _rebuild_switch_and_publish(url: str) -> None:
    """#383 (test time): where a test checks only the switch of a pending dish, rebuild only the switch model, what
    it reads and everything downstream (`+stg_catalog__dishes+`, the drafts and the marts publish reads included);
    the other models of the clone are already built."""
    assert run_dbt(["build", "--select", "+stg_catalog__dishes+", "--exclude", *RUN_ALONE], url) == 0, \
        "dbt build failed"
    pub.publish(url, gates_exit_code=0)


def _hashes(url: str) -> dict[str, str]:
    return dict(_rows(url, "select dish_id, draft_sha256 from intermediate.int_composition_draft"))


def _label_version(url: str, dish_id: str) -> str:
    return _rows(url, "select label_version from intermediate.int_composition_draft where dish_id = %s",
                 (dish_id,))[0][0]


def _sources(url: str) -> dict[str, str]:
    return dict(_rows(url, "select dish_id, source from public.dishes"))


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _table_exists(url: str) -> bool:
    return _rows(url, "select to_regclass(%s)", (TABLE,))[0][0] is not None


def _verdicts(url: str) -> list[tuple]:
    """Every row of raw.composition_owner_reviews, every column as text (None before the migration)."""
    if not _table_exists(url):
        return None  # type: ignore[return-value]
    return _rows(url, "select dish_id, draft_sha256, verdict, review_id, review_file, recorded_at::text, source, "
                      "_loaded_at::text from raw.composition_owner_reviews order by review_id, dish_id")


def _db_state(url: str) -> dict:
    """What a refused or stopped step must leave unchanged: the verdicts, the approvals and the published sources."""
    return {
        "verdicts": _verdicts(url),
        "approvals": _rows(url, "select dish_id, label_version, draft_sha256, sheet_sha256, approved_at::text, "
                                "approval_kind, review_id from raw.composition_draft_approvals "
                                "order by review_id, dish_id"),
        "sources": sorted(_sources(url).items()),
    }


def _ext(tmp: Path) -> Path:
    """An external dir with the raw fixtures stage needs (as the `repo` fixture of conftest) and no draft folder."""
    ext = tmp / "external"
    for sub in ("worldcuisines", "wikidata", "llm_origins"):
        shutil.copytree(FIXTURES / sub, ext / sub)
    return ext


def _draft_dir(ext: Path) -> Path:
    d = ext / _cd().DRAFT_DIR
    d.mkdir(parents=True, exist_ok=True)
    return d


def _stage(ext: Path, url: str, staging: Path, mp: pytest.MonkeyPatch) -> int:
    """`flavor-pipeline stage` on the external dir, with DATABASE_URL pointing at the test database (stage has no
    --database-url flag; the gate reads DATABASE_URL)."""
    from flavor_pipeline import cli

    mp.setenv("DATABASE_URL", url)
    return cli.main(["stage", "--external-dir", str(ext), "--staging-dir", str(staging)])


def _staged(staging: Path, name: str) -> list[dict[str, str]]:
    p = staging / name
    if not p.exists():
        return []
    with p.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def _report_text(staging: Path) -> str:
    """Every report the stage wrote (dq_report.json / .md, run_report.json / .md, reports/...)."""
    out = []
    if staging.exists():
        for p in sorted(staging.rglob("*")):
            if p.is_file() and p.suffix in (".json", ".md"):
                out.append(p.read_text(encoding="utf-8"))
    return "\n".join(out)


def _gate_staging(staging: Path, dest: Path, *, approvals: list[dict] | None = None,
                  verdicts: list[dict] | None = None) -> Path:
    """A full staging folder: the committed staging fixtures, plus the gate's two files from `staging` (or the rows
    given; a file with no source is written with its header only)."""
    cd = _cd()
    dest = Path(shutil.copytree(STAGING_FIXTURES, dest))
    for name, rows, cols in ((APPROVAL_FILE, approvals, list(cd.APPROVAL_COLUMNS)),
                             (VERDICT_FILE, verdicts, VERDICT_COLUMNS)):
        if rows is None and (staging / name).exists():
            shutil.copy(staging / name, dest / name)
            continue
        with (dest / name).open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore", lineterminator="\r\n")
            w.writeheader()
            w.writerows(rows or [])
    return dest


def _review_text(rows: list[dict], comment: str = "Owner review of the composition sheet (invented test file).") -> str:
    """A review file shaped like the owner's saved ones: `#` comment lines, the sheet's columns, the owner's verdict
    and note columns."""
    cols = ["dish_id", "picked_as", "canonical_name", "label_warn", "draft_sha256", "verdict", "note"]
    buf = io.StringIO()
    buf.write(f"# {comment}\n# Mark every row ok or wrong.\n")
    w = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore", lineterminator="\n")
    w.writeheader()
    for r in rows:
        w.writerow({"picked_as": "sample", "canonical_name": "x", "label_warn": "", "note": "", **r})
    return buf.getvalue()


def _write_review(d: Path, name: str, rows: list[dict], **kw) -> Path:
    d.mkdir(parents=True, exist_ok=True)
    p = d / name
    p.write_text(_review_text(rows, **kw), encoding="utf-8")
    return p


def _sheet_rows(path: Path) -> dict[str, dict]:
    return {r["dish_id"]: r for r in sc.split_sheet(path)[2]}


def _sheet_main(ext: Path, url: str, seed: int = SEED) -> int:
    """`python -m flavor_pipeline.composition_draft sheet`; a SystemExit counts as its exit code."""
    try:
        return _cd().main(["sheet", "--external-dir", str(ext), "--database-url", url, "--seed", str(seed)])
    except SystemExit as e:
        return int(e.code or 0)


def _passing_sheet_1(url: str, dest: Path) -> tuple[Path, set[str]]:
    """Sheet 1 written into `dest` (an empty folder, before any verdict is loaded) and marked all ok; returns the
    folder and the dishes its sheet-wide pass approves (`sheet` rows): dishes not on the sheet."""
    cd = _cd()
    path = Path(cd.write_sheet(url, dest, seed=SEED))
    sc.write_marked(path)
    rows, _ = cd.gate(dest, database_url=url)
    return dest, {r["dish_id"] for r in rows if r.get("approval_kind") == "sheet"}


def _copy_sheet(src: Path, dest: Path) -> None:
    cd = _cd()
    dest.mkdir(parents=True, exist_ok=True)
    for name in (cd.SHEET_FILE, cd.DRAFTS_FILE):
        shutil.copy(src / name, dest / name)


def _ensure_dbt_test_exists() -> Path:
    files = sorted((REPO / "pipeline" / "dbt" / "tests").rglob(f"{DBT_TEST}.sql"))
    assert len(files) == 1, f"expected one dbt test {DBT_TEST}.sql under pipeline/dbt/tests, found {files}"
    return files[0]


# ------------------------------------------------------------------------------- fixtures


@pytest.fixture(scope="module")
def base(tmp_path_factory):
    """The built draft scenario (catalog fixtures + synthetic relabel delivery, built and published)."""
    rl = _relabel()
    _cd()
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "ownrev")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        migrate(url)
        load(url, _gate_staging(Path("/nonexistent"), tmp_path_factory.mktemp("base") / "staging"))
        _rebuild_and_publish(url)
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("ownrev"), edit_dishes=sc.edit_dishes,
                                                    edit_sources=sc.edit_sources))
        _rebuild_and_publish(url)
        pending = sorted(r[0] for r in _rows(url, "select dish_id from public.dishes where source = 'relabel_pending'"))
        yield {"admin": admin, "name": name, "url": url, "pending": pending}
    finally:
        _drop(admin, name)


@pytest.fixture
def clone(base):
    name, url = _new_db(base["admin"], "ownrevc", template=base["name"])
    try:
        yield {"name": name, "url": url}
    finally:
        _drop(base["admin"], name)


def _real_shaped_reviews(d: Path, hashes: dict[str, str], pending: list[str]) -> dict[str, list[tuple]]:
    """Two review files shaped like the owner's (AC-11-69 Backfill): 83 rows (77 ok, 6 wrong) and 20 rows (12 ok,
    8 wrong, 4 of them still wrong from the first file). Pending scenario dishes, invented verdicts; some ok rows are
    on an old hash (the draft changed since). Returns file name -> the (dish_id, draft_sha256, verdict) rows."""
    ids = [p for p in pending if p.startswith("T-P")][:83]
    assert len(ids) == 83, "the scenario needs 83 pending bulk dishes"

    def h(dish_id: str, i: int) -> str:
        if i % 5 == 4:  # an old hash: recorded all the same (AC-11-67 Recording)
            return hashlib.sha256(f"old draft of {dish_id}".encode()).hexdigest()
        return hashes[dish_id]

    wrong_27 = set(ids[:6])
    rows_27 = [(x, h(x, i), "wrong" if x in wrong_27 else "ok") for i, x in enumerate(ids)]
    still_wrong = ids[:4]
    new_wrong = ids[6:10]
    ok_27b = ids[10:22]
    rows_27b = ([(x, hashes[x], "wrong") for x in still_wrong] + [(x, hashes[x], "wrong") for x in new_wrong]
                + [(x, h(x, i), "ok") for i, x in enumerate(ok_27b)])
    for name, rows in ((REVIEW_27, rows_27), (REVIEW_27B, rows_27b)):
        _write_review(d, name, [{"dish_id": a, "draft_sha256": b, "verdict": c,
                                 "note": "invented: wheat wrapper" if c == "wrong" else ""} for a, b, c in rows])
    return {REVIEW_27: rows_27, REVIEW_27B: rows_27b}


@pytest.fixture(scope="module")
def recorded(base, tmp_path_factory):
    """Recording and backfill (AC-11-67, AC-11-69): a draft folder holding the two real-shaped review files and the
    current sheet with two rows marked (`ok`, `Wrong`) and the rest unmarked; `stage` + `load`, twice."""
    cd = _cd()
    name, url = _new_db(base["admin"], "ownrevrec", template=base["name"])
    try:
        tmp = tmp_path_factory.mktemp("recorded")
        ext = _ext(tmp)
        d = _draft_dir(ext)
        sheet = Path(cd.write_sheet(url, d, seed=SEED))
        on_sheet = sorted(_sheet_rows(sheet))
        marked = {on_sheet[0]: "ok", on_sheet[1]: "Wrong"}
        sc.write_marked(sheet, verdicts=marked, default="")
        files = _real_shaped_reviews(d, _hashes(url), base["pending"])
        hashes = _hashes(url)
        expected = {(a, b, c, _sha(d / f), f) for f, rows in files.items() for a, b, c in rows}
        expected |= {(x, hashes[x], v.lower(), _sha(sheet), SHEET_FILE) for x, v in marked.items()}
        with pytest.MonkeyPatch.context() as mp:
            code1 = _stage(ext, url, tmp / "stg1", mp)
            staged1 = _staged(tmp / "stg1", VERDICT_FILE)
            load(url, _gate_staging(tmp / "stg1", tmp / "full1"))
            first = _verdicts(url)
            code2 = _stage(ext, url, tmp / "stg2", mp)
            load(url, _gate_staging(tmp / "stg2", tmp / "full2"))
            second = _verdicts(url)
        yield {"url": url, "code1": code1, "code2": code2, "staged1": staged1, "first": first, "second": second,
               "expected": expected, "files": {f: _sha(d / f) for f in files}, "sheet_sha": _sha(sheet),
               "unmarked": set(on_sheet[2:]), "marked": marked}
    finally:
        _drop(base["admin"], name)


@pytest.fixture(scope="module")
def loaded(base, tmp_path_factory):
    """A database where the review file R (D `wrong` on its current hash, OTHER `ok`) has been staged and loaded;
    s0 holds sheet 1 written before that (marked all ok) and D is a dish its sheet-wide pass approves."""
    cd = _cd()
    name, url = _new_db(base["admin"], "ownrevld", template=base["name"])
    try:
        tmp = tmp_path_factory.mktemp("loaded")
        s0, sheet_ids = _passing_sheet_1(url, tmp / "s0" / cd.DRAFT_DIR)
        assert sheet_ids, "the passing sheet 1 must approve unflagged dishes not on it"
        dish = UNTOUCHED if UNTOUCHED in sheet_ids else sorted(sheet_ids)[0]
        other = next(x for x in sorted(sheet_ids) if x != dish)
        h = _hashes(url)
        ext = _ext(tmp)
        review = _write_review(_draft_dir(ext), REVIEW_27, [
            {"dish_id": dish, "draft_sha256": h[dish], "verdict": "wrong", "note": "invented: hidden wheat"},
            {"dish_id": other, "draft_sha256": h[other], "verdict": "ok"}])
        with pytest.MonkeyPatch.context() as mp:
            code = _stage(ext, url, tmp / "stg", mp)
        load(url, _gate_staging(tmp / "stg", tmp / "full"))
        yield {"name": name, "url": url, "admin": base["admin"], "tmp": tmp, "s0": s0, "dish": dish, "hash": h[dish],
               "other": other, "ext": ext, "review": review, "review_id": _sha(review), "stage_code": code,
               "staging": tmp / "stg"}
    finally:
        _drop(base["admin"], name)


@pytest.fixture
def loaded_clone(loaded):
    name, url = _new_db(loaded["admin"], "ownrevlc", template=loaded["name"])
    try:
        yield url
    finally:
        _drop(loaded["admin"], name)


def _ext_with(loaded: dict, tmp: Path, *, review_name: str | None = REVIEW_27, review_bytes: bytes | None = None,
              sheet: bool = True) -> Path:
    """A fresh external dir whose draft folder holds the loaded review file (under `review_name`, or not at all) and,
    optionally, the s0 sheet 1 marked all ok with its drafts.csv."""
    ext = _ext(tmp)
    d = _draft_dir(ext)
    if review_name is not None:
        (d / review_name).write_bytes(review_bytes if review_bytes is not None else loaded["review"].read_bytes())
    if sheet:
        _copy_sheet(loaded["s0"], d)
    return ext


# ------------------------------------------------------------------------------- AC-11-67 Table (static)


def test_migration_file_adds_only_the_verdict_table():
    """AC-11-67 Table: one migration 20261229100000_composition_owner_reviews.sql; it creates
    raw.composition_owner_reviews and its triggers, grants nothing and changes no existing row."""
    files = sorted(MIGRATIONS_DIR.glob(f"{MIGRATION_VERSION}_*.sql"))
    assert [f.name for f in files] == [MIGRATION_FILE], f"expected {MIGRATION_FILE}, found {[f.name for f in files]}"
    text = files[0].read_text(encoding="utf-8").lower()
    assert re.search(r"create table (if not exists )?raw\.composition_owner_reviews", text), "no create table"
    assert "trigger" in text and "truncate" in text
    assert not re.search(r"^\s*grant\b", text, re.M), "raw tables have no grants to app roles"
    assert not re.search(r"^\s*(insert\s+into|delete\s+from|update\s+\w)", text, re.M), "changes no existing row"


def test_verdict_staging_file_is_wired_before_the_approvals():
    """AC-11-67 Recording: the staging file `composition_owner_reviews.csv` (VERDICT_COLUMNS) is loaded into
    raw.composition_owner_reviews append-only by (dish_id, review_id), before the approval rows, and the table is
    never in the list `load` truncates."""
    from flavor_pipeline import load as ld
    from flavor_pipeline import run

    cd = _cd()
    assert run.OUT.get("composition_owner_reviews") == VERDICT_FILE
    assert list(getattr(cd, "VERDICT_COLUMNS", [])) == VERDICT_COLUMNS
    names = [t.table for t in ld.TABLES]
    assert "composition_owner_reviews" in names, names
    t = ld.TABLES[names.index("composition_owner_reviews")]
    assert t.csv == VERDICT_FILE and tuple(t.columns) == tuple(VERDICT_COLUMNS)
    assert tuple(t.append_key or ()) == ("dish_id", "review_id"), "append-only: never truncated or overwritten"
    assert names.index("composition_owner_reviews") < names.index("composition_draft_approvals")


def test_source_never_updates_deletes_or_truncates_the_verdict_table():
    """AC-11-67 Table: no `update`, `delete` or `truncate` of raw.composition_owner_reviews anywhere in
    pipeline/src (a verdict, once loaded, is removed only by a later reviewed migration)."""
    bad = re.compile(r"(update|delete\s+from|truncate)\b[^;\"']{0,80}composition_owner_reviews", re.I | re.S)
    hits = [str(p.relative_to(REPO)) for p in (REPO / "pipeline" / "src").rglob("*")
            if p.is_file() and p.suffix in (".py", ".sql") and bad.search(p.read_text(encoding="utf-8"))]
    assert hits == []


def test_dbt_declares_the_source_and_the_error_test():
    """AC-11-67 Block (4): `composition_owner_reviews` is a dbt source and `assert_no_switch_on_wrong_verdict` is an
    error-severity dbt test reading it."""
    sources = (REPO / "pipeline" / "dbt" / "models" / "staging" / "_sources.yml").read_text(encoding="utf-8")
    assert re.search(r"-\s*name:\s*composition_owner_reviews\b", sources), "no dbt source composition_owner_reviews"
    text = _ensure_dbt_test_exists().read_text(encoding="utf-8")
    assert re.search(r"severity\s*=\s*['\"]error['\"]", text), "the test must be error severity"
    assert "composition_owner_reviews" in text
    model = (REPO / "pipeline" / "dbt" / "models" / "staging" / "stg_catalog__dishes.sql").read_text(encoding="utf-8")
    assert "composition_owner_reviews" in model, "valid_approvals must read the wrong verdicts"


# ------------------------------------------------------------------------------- AC-11-67 Table (database)


@pytest.fixture(scope="module")
def migrated():
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "ownrevmig")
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
    return {"dish_id": "T-P010/ref", "draft_sha256": "a" * 64, "verdict": "wrong", "review_id": "b" * 64,
            "review_file": REVIEW_27, "recorded_at": "2026-12-29T00:00:00+00:00", "source": "composition_draft", **kw}


def _insert(conn, row: dict) -> None:
    cols = list(row)
    conn.execute(sql.SQL("insert into raw.composition_owner_reviews ({}) values ({})").format(
        sql.SQL(", ").join(map(sql.Identifier, cols)), sql.SQL(", ").join([sql.Placeholder()] * len(cols))),
        [row[c] for c in cols])


def test_table_columns_key_and_not_null(migrated):
    """AC-11-67 Table: the columns, all not null, _loaded_at defaults to now(), primary key (dish_id, review_id),
    no foreign keys."""
    assert _table_exists(migrated), f"{TABLE} does not exist after the migrations"
    cols = {r[0]: (r[1], r[2], r[3]) for r in _rows(migrated, """
        select column_name, data_type, is_nullable, column_default from information_schema.columns
        where table_schema = 'raw' and table_name = 'composition_owner_reviews'""")}
    assert sorted(cols) == sorted(TABLE_COLUMNS), cols
    for c in ("dish_id", "draft_sha256", "verdict", "review_id", "review_file", "source"):
        assert cols[c][:2] == ("text", "NO"), (c, cols[c])
    assert cols["recorded_at"][:2] == ("timestamp with time zone", "NO")
    assert cols["_loaded_at"][0] == "timestamp with time zone" and "now()" in (cols["_loaded_at"][2] or "")
    pk = _rows(migrated, """
        select a.attname from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = 'raw.composition_owner_reviews'::regclass and i.indisprimary order by a.attname""")
    assert [r[0] for r in pk] == ["dish_id", "review_id"]
    fks = _rows(migrated, "select conname from pg_constraint "
                          "where conrelid = 'raw.composition_owner_reviews'::regclass and contype = 'f'")
    assert fks == []


BAD_ROWS = {
    "hash_upper": {"draft_sha256": "A" * 64},
    "hash_short": {"draft_sha256": "a" * 63},
    "review_id_not_hex": {"review_id": "z" * 64},
    "verdict_other": {"verdict": "fine"},
    "verdict_upper": {"verdict": "OK"},
    "review_file_blank": {"review_file": "  "},
    "source_other": {"source": "manual"},
    "dish_id_null": {"dish_id": None},
    "recorded_at_null": {"recorded_at": None},
}


@pytest.mark.parametrize("case", sorted(BAD_ROWS))
def test_table_checks_refuse_a_bad_row(migrated, case):
    """AC-11-67 Table: 64 lowercase hex hash and review id, verdict ok|wrong, review_file not blank, source
    `composition_draft`, every column not null."""
    assert _table_exists(migrated), f"{TABLE} does not exist after the migrations"
    with psycopg.connect(migrated) as c:
        with pytest.raises(psycopg.Error):
            _insert(c, {**_valid_row(dish_id=f"T-bad-{case}/ref"), **BAD_ROWS[case]})
        c.rollback()


@pytest.mark.parametrize("stmt", ["update raw.composition_owner_reviews set verdict = 'ok' where dish_id = %s",
                                  "update raw.composition_owner_reviews set recorded_at = recorded_at "
                                  "where dish_id = %s",
                                  "delete from raw.composition_owner_reviews where dish_id = %s",
                                  "truncate raw.composition_owner_reviews"])
def test_update_delete_truncate_each_raise(migrated, stmt):
    """AC-11-67 Table: triggers raise on every update (even a no-op one), delete and truncate; the row stays."""
    assert _table_exists(migrated), f"{TABLE} does not exist after the migrations"
    key = f"T-trig-{uuid.uuid4().hex[:6]}/ref"
    with psycopg.connect(migrated, autocommit=True) as c:
        _insert(c, _valid_row(dish_id=key))
        with pytest.raises(psycopg.Error):
            c.execute(stmt, (key,) if "%s" in stmt else None)
        assert c.execute("select verdict from raw.composition_owner_reviews where dish_id = %s",
                         (key,)).fetchall() == [("wrong",)]
    # pg_trigger.tgtype bits: 8 delete, 16 update, 32 truncate (user triggers only)
    bits = _rows(migrated, "select coalesce(bit_or(tgtype::int), 0) from pg_trigger "
                           "where tgrelid = 'raw.composition_owner_reviews'::regclass and not tgisinternal")[0][0]
    assert bits & 8 and bits & 16 and bits & 32, f"triggers on update, delete and truncate (tgtype bits {bits})"


def test_table_has_no_grants_to_app_roles(migrated):
    """AC-11-67 Table: like every raw table, no privilege for anon, authenticated or service_role (not exposed
    through the Supabase API)."""
    assert _table_exists(migrated), f"{TABLE} does not exist after the migrations"
    privileges = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]
    with psycopg.connect(migrated) as c:
        granted = {role: [p for p in privileges if c.execute(
            "select has_table_privilege(%s, 'raw.composition_owner_reviews', %s)", (role, p)).fetchone()[0]]
            for role in ("anon", "authenticated", "service_role")}
    assert granted == {"anon": [], "authenticated": [], "service_role": []}


def test_migration_changes_no_existing_approval_row(tmp_path):
    """AC-11-67 Table: the migration changes no existing row (an approval row written before it is unchanged)."""
    admin = _admin_or_skip()
    before = tmp_path / "migrations"
    before.mkdir()
    for f in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if f.name.split("_", 1)[0] < MIGRATION_VERSION:
            shutil.copy(f, before / f.name)
    name, url = _new_db(admin, "ownrevbf")
    try:
        migrate(url, before)
        assert not _table_exists(url)
        with psycopg.connect(url, autocommit=True) as c:
            c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, sheet_sha256,"
                      " approved_at, approval_kind, review_id) values ('T-P010/ref', 'relabel-v2.4', %s, %s, "
                      "'2026-12-27T00:00:00+00:00', 'owner_review', %s)", ("a" * 64, "b" * 64, "b" * 64))
        q = "select * from raw.composition_draft_approvals"
        rows = _rows(url, q)
        migrate(url)
        assert _table_exists(url), f"{TABLE} was not added by {MIGRATION_FILE}"
        assert _rows(url, q) == rows
        assert _verdicts(url) == []
    finally:
        _drop(admin, name)


# ------------------------------------------------------------------------------- AC-11-67 Recording, AC-11-69 Backfill


def test_run_stages_every_marked_row_of_every_review_file_and_the_sheet(recorded):
    """AC-11-67 Recording: one staged row per row marked ok or wrong of each review file and of the marked current
    sheet (verdict in lower case), whatever its group or whether its hash still matches; source composition_draft and
    recorded_at set."""
    assert recorded["code1"] == 0
    got = {(r["dish_id"], r["draft_sha256"], r["verdict"], r["review_id"], r["review_file"])
           for r in recorded["staged1"]}
    assert got == recorded["expected"], (len(got), len(recorded["expected"]))
    assert all(r["source"] == "composition_draft" and r["recorded_at"].strip() for r in recorded["staged1"])


def test_unmarked_sheet_row_records_nothing(recorded):
    """AC-11-67 Recording: an unmarked row writes nothing."""
    sheet_rows = {r["dish_id"] for r in recorded["staged1"] if r["review_file"] == SHEET_FILE}
    assert sheet_rows == set(recorded["marked"])
    assert not sheet_rows & recorded["unmarked"]


def test_backfill_counts_per_review_file(recorded):
    """AC-11-69 Backfill (real-shaped fixtures): 83 rows (77 ok, 6 wrong) for the 2026-12-27 review, 20 rows (12 ok,
    8 wrong) for 2026-12-27b, plus the 2 marked rows of the current sheet; the table holds exactly the staged rows."""
    rows = recorded["first"]
    assert rows is not None, f"{TABLE} does not exist"
    by_review: dict[str, dict[str, int]] = {}
    for _d, _h, verdict, review_id, *_ in rows:
        by_review.setdefault(review_id, {"ok": 0, "wrong": 0})[verdict] += 1
    assert by_review.get(recorded["files"][REVIEW_27]) == {"ok": 77, "wrong": 6}
    assert by_review.get(recorded["files"][REVIEW_27B]) == {"ok": 12, "wrong": 8}
    assert by_review.get(recorded["sheet_sha"]) == {"ok": 1, "wrong": 1}
    assert {(r[0], r[1], r[2], r[3], r[4]) for r in rows} == recorded["expected"]
    wrong = {(r[0], r[3]) for r in rows if r[2] == "wrong" and r[4] != SHEET_FILE}
    assert len(wrong) == 14 and len({d for d, _ in wrong}) == 10, "14 wrong rows on 10 dishes, as the real files"


def test_loaded_verdicts_have_no_nulls(recorded):
    """AC-11-67 Recording, spec rule 4: allowed null rate of every column after the load is 0."""
    assert recorded["first"], f"{TABLE} is empty or missing after the load"
    for i, col in enumerate(TABLE_COLUMNS):
        assert all(r[i] is not None and str(r[i]).strip() for r in recorded["first"]), col


def test_rerun_adds_zero_rows_and_keeps_every_row_byte_identical(recorded):
    """AC-11-67 Recording: re-running `run` and `load` on the same files adds 0 rows; a key already there is kept
    unchanged (its recorded_at and _loaded_at too)."""
    assert recorded["code2"] == 0
    assert recorded["first"], f"{TABLE} is empty or missing after the first load"
    assert recorded["second"] == recorded["first"]


# ------------------------------------------------------------------------------- AC-11-68 Refusal (the deleted file)


def test_deleted_review_file_and_fresh_passing_sheet_refuse_and_the_wrong_dish_stays_pending(
        clone, tmp_path, capsys, monkeypatch):
    """AC-11-68 Refusal, AC-11-67 Block [safety]: a 2026-12-27-style review file marks D `wrong` and is loaded; then
    it is deleted and a fresh sheet 1 (marked all ok, it would approve D sheet-wide) is put in the folder: `sheet`
    refuses and writes neither file; `stage` exits 1 with status refused_review_file_missing naming the review id and
    file, prints the restore message and stages no approval or verdict row; `all` stops before load and the database
    is unchanged; D stays relabel_pending."""
    cd = _cd()
    url = clone["url"]
    s0, sheet_ids = _passing_sheet_1(url, tmp_path / "s0" / cd.DRAFT_DIR)
    dish = UNTOUCHED if UNTOUCHED in sheet_ids else sorted(sheet_ids)[0]
    h = _hashes(url)[dish]
    ext = _ext(tmp_path)
    d = _draft_dir(ext)
    review = _write_review(d, REVIEW_27, [{"dish_id": dish, "draft_sha256": h, "verdict": "wrong",
                                           "note": "invented: hidden wheat"}])
    review_id = _sha(review)
    assert _stage(ext, url, tmp_path / "stg_a", monkeypatch) == 0
    load(url, _gate_staging(tmp_path / "stg_a", tmp_path / "full_a"))
    assert _verdicts(url) and (dish, h, "wrong", review_id, REVIEW_27) in {r[:5] for r in _verdicts(url)}

    review.unlink()
    _copy_sheet(s0, d)
    sheet_bytes, drafts_bytes = (d / cd.SHEET_FILE).read_bytes(), (d / cd.DRAFTS_FILE).read_bytes()
    before = _db_state(url)
    capsys.readouterr()

    assert _sheet_main(ext, url, seed=SEED + 7) == 1, "`sheet` must refuse while a known review file is missing"
    assert (d / cd.SHEET_FILE).read_bytes() == sheet_bytes and (d / cd.DRAFTS_FILE).read_bytes() == drafts_bytes
    assert RESTORE_MSG in "".join(capsys.readouterr())

    assert _stage(ext, url, tmp_path / "stg_b", monkeypatch) == 1
    out = "".join(capsys.readouterr())
    assert RESTORE_MSG in out
    assert _staged(tmp_path / "stg_b", APPROVAL_FILE) == [] and _staged(tmp_path / "stg_b", VERDICT_FILE) == []
    report = _report_text(tmp_path / "stg_b")
    assert REFUSED in report and review_id in report and REVIEW_27 in report

    from flavor_pipeline import cli

    calls: list[str] = []
    monkeypatch.setattr(cli, "_migrate", lambda u: calls.append("migrate"))
    monkeypatch.setattr(cli, "_load", lambda u, cfg: calls.append("load"))
    code = cli.main(["all", "--skip-fetch", "--external-dir", str(ext), "--staging-dir", str(tmp_path / "stg_c"),
                     "--database-url", url])
    assert code == 1 and "load" not in calls, (code, calls)
    assert _db_state(url) == before, "a refused run wrote to the database"

    # #383 (test time): no rebuild here. Nothing was written, D has no approval row of either kind (the only thing
    # that can switch a pending dish, AC-11-56 Switch) and is still relabel_pending as published.
    assert _rows(url, "select count(*) from raw.composition_draft_approvals where dish_id = %s", (dish,)) == [(0,)]
    assert _sources(url)[dish] == "relabel_pending"


def test_owner_review_approval_without_verdict_rows_makes_the_run_refuse(clone, tmp_path, monkeypatch):
    """AC-11-68 Expected review ids: an `owner_review` approval row with no verdict rows (written before the
    migration) and no file with its sha256 in the folder makes `stage` refuse, listing that id."""
    cd = _cd()
    url = clone["url"]
    s0, _ = _passing_sheet_1(url, tmp_path / "s0" / cd.DRAFT_DIR)
    ext = _ext(tmp_path)
    _copy_sheet(s0, _draft_dir(ext))
    old_id = hashlib.sha256(b"an owner review file that is gone").hexdigest()
    with psycopg.connect(url, autocommit=True) as c:
        c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, sheet_sha256, "
                  "approved_at, approval_kind, review_id) values (%s, %s, %s, %s, now(), 'owner_review', %s)",
                  (OTHER, _label_version(url, OTHER), _hashes(url)[OTHER], old_id, old_id))
    before = _db_state(url)
    assert _stage(ext, url, tmp_path / "stg", monkeypatch) == 1
    report = _report_text(tmp_path / "stg")
    assert REFUSED in report and old_id in report
    assert _staged(tmp_path / "stg", APPROVAL_FILE) == [] and _staged(tmp_path / "stg", VERDICT_FILE) == []
    assert _db_state(url) == before


@pytest.mark.parametrize("case,expect", [("renamed_in_glob", 0), ("renamed_out_of_glob", 1), ("edited", 1),
                                         ("unchanged", 0)])
def test_review_file_found_by_its_bytes_not_its_name(loaded, tmp_path, monkeypatch, case, expect):
    """AC-11-68 Expected review ids: a review file renamed within REVIEW_GLOB with the same bytes is found; renamed
    outside the glob, or edited (even its note), its id is missing and `stage` refuses."""
    assert loaded["stage_code"] == 0
    raw = loaded["review"].read_bytes()
    kw = {"renamed_in_glob": {"review_name": "spot_check_composition_owner_reviewed_2026-12-27-copy.csv"},
          "renamed_out_of_glob": {"review_name": "owner_review_2026-12-27.csv"},
          "edited": {"review_bytes": raw.replace(b"invented: hidden wheat", b"invented: hidden wheat!")},
          "unchanged": {}}[case]
    if case == "edited":
        assert kw["review_bytes"] != raw
    ext = _ext_with(loaded, tmp_path, **kw)
    before = _db_state(loaded["url"])
    code = _stage(ext, loaded["url"], tmp_path / "stg", monkeypatch)
    assert code == expect, case
    report = _report_text(tmp_path / "stg")
    if expect:
        assert REFUSED in report and loaded["review_id"] in report
        assert _staged(tmp_path / "stg", APPROVAL_FILE) == [] and _staged(tmp_path / "stg", VERDICT_FILE) == []
    else:
        assert REFUSED not in report
        assert loaded["review_id"] in {r["review_id"] for r in _staged(tmp_path / "stg", VERDICT_FILE)}
    assert _db_state(loaded["url"]) == before


# ------------------------------------------------------------------------------- AC-11-68 Load, Nothing to gate, Status


def test_load_stops_when_an_expected_review_id_is_not_staged(loaded, loaded_clone, tmp_path):
    """AC-11-68 Load: a staging file with an approval row (e.g. a gate that ran from drafts.csv without the
    database) whose verdict rows do not include an expected review id: load stops and the database is unchanged."""
    url = loaded_clone
    new_id = hashlib.sha256(b"a new review").hexdigest()
    approval = {"dish_id": OTHER, "label_version": _label_version(url, OTHER), "draft_sha256": _hashes(url)[OTHER],
                "sheet_sha256": new_id, "approved_at": "2026-12-29T00:00:00+00:00", "approval_kind": "owner_review",
                "review_id": new_id}
    verdict = {"dish_id": OTHER, "draft_sha256": _hashes(url)[OTHER], "verdict": "ok", "review_id": new_id,
               "review_file": REVIEW_30, "recorded_at": "2026-12-29T00:00:00+00:00", "source": "composition_draft"}
    before = _db_state(url)
    for i, verdicts in enumerate(([], [verdict])):
        staging = _gate_staging(tmp_path / "none", tmp_path / f"full{i}", approvals=[approval], verdicts=verdicts)
        with pytest.raises(LoadError):
            load(url, staging)
        assert _db_state(url) == before


def test_no_draft_folder_checks_nothing_and_the_weekly_load_still_works(loaded, loaded_clone, tmp_path,
                                                                        monkeypatch):
    """AC-11-68 Nothing to gate (the weekly run): no draft folder, the database expects a review id: `stage`
    succeeds, stages no approval or verdict row and reports the number of expected ids it did not check (1); `load`
    of that staging succeeds and leaves the verdicts and approvals unchanged."""
    url = loaded_clone
    ext = _ext(tmp_path)
    assert not (ext / _cd().DRAFT_DIR).exists()
    before = _db_state(url)
    assert _stage(ext, url, tmp_path / "stg", monkeypatch) == 0
    assert _staged(tmp_path / "stg", APPROVAL_FILE) == [] and _staged(tmp_path / "stg", VERDICT_FILE) == []
    report = json.loads((tmp_path / "stg" / "dq_report.json").read_text(encoding="utf-8"))

    def unchecked(o) -> list:
        found = []
        if isinstance(o, dict):
            for k, v in o.items():
                if re.search(r"expected.*(not_checked|unchecked)|(not_checked|unchecked).*expected", k):
                    found.append(v)
                found += unchecked(v)
        elif isinstance(o, list):
            for v in o:
                found += unchecked(v)
        return found

    assert unchecked(report) == [1], "the run report gives the number of expected review ids not checked"
    load(url, _gate_staging(tmp_path / "stg", tmp_path / "full"))
    assert _db_state(url) == before


def test_status_lists_found_and_missing_ids_and_writes_nothing(loaded, loaded_clone, tmp_path, capsys):
    """AC-11-68 Status: per review file in the folder and the current sheet, its name and review id; each expected id
    `found` or `missing`; the count of standing approvals whose (dish, hash) has a `wrong` row; nothing written."""
    url = loaded_clone
    missing_id = hashlib.sha256(b"a review file that is gone").hexdigest()
    with psycopg.connect(url, autocommit=True) as c:
        for dish, h, rid in ((OTHER, _hashes(url)[OTHER], missing_id),
                             (loaded["dish"], loaded["hash"], hashlib.sha256(b"standing on wrong").hexdigest())):
            c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, "
                      "sheet_sha256, approved_at, approval_kind, review_id) values (%s, %s, %s, %s, now(), "
                      "'owner_review', %s)", (dish, _label_version(url, dish), h, rid, rid))
    ext = _ext_with(loaded, tmp_path)
    d = ext / _cd().DRAFT_DIR
    files = sorted(p.name for p in d.iterdir())
    before = _db_state(url)
    capsys.readouterr()
    with contextlib.suppress(SystemExit):
        _cd().main(["status", "--external-dir", str(ext), "--database-url", url])
    out = "".join(capsys.readouterr()).lower()
    lines = out.splitlines()
    assert REVIEW_27 in out and loaded["review_id"] in out and SHEET_FILE in out
    assert _sha(d / SHEET_FILE) in out
    assert any(loaded["review_id"] in ln and "found" in ln for ln in lines), out
    assert any(missing_id in ln and "missing" in ln for ln in lines), out
    assert any("wrong" in ln and re.search(r"(?<![\w.])1(?![\w.])", ln) for ln in lines if "standing" in ln
               or "approval" in ln), "the count of standing approvals on a wrong hash (1)"
    assert _db_state(url) == before
    assert sorted(p.name for p in d.iterdir()) == files


# ------------------------------------------------------------------------------- AC-11-67 Block


def test_load_stops_on_a_staged_approval_on_a_wrong_hash(loaded, loaded_clone, tmp_path):
    """AC-11-67 Block (3): `load` with a hand-written staging approval on a `wrong` (dish, hash) stops, names the
    dish and writes nothing."""
    url = loaded_clone
    staged_verdicts = _staged(loaded["staging"], VERDICT_FILE)
    assert staged_verdicts, "the loaded scenario must have staged the verdict rows"
    dish = loaded["dish"]
    approval = {"dish_id": dish, "label_version": _label_version(url, dish), "draft_sha256": loaded["hash"],
                "sheet_sha256": loaded["review_id"], "approved_at": "2026-12-29T00:00:00+00:00",
                "approval_kind": "owner_review", "review_id": loaded["review_id"]}
    staging = _gate_staging(tmp_path / "none", tmp_path / "full", approvals=[approval], verdicts=staged_verdicts)
    before = _db_state(url)
    with pytest.raises(LoadError) as e:
        load(url, staging)
    assert dish in str(e.value)
    assert _db_state(url) == before


def test_wrong_from_the_overwritten_sheet_still_blocks(clone, tmp_path, monkeypatch):
    """AC-11-67 Block (1), (2) [safety]: D marked `wrong` on the current sheet is recorded; after `sheet` overwrites
    that sheet (no refusal: current-sheet verdicts are not expected ids), the next sheet lists D as wrong_fixed and
    never as sample; an `ok` for D at the same hash in a later review file and on the new sheet approves nothing; a
    passing sheet without D gives D no row; after load, dbt build and publish D is still relabel_pending."""
    cd = _cd()
    url = clone["url"]
    ext = _ext(tmp_path)
    d = _draft_dir(ext)
    sheet = Path(cd.write_sheet(url, d, seed=SEED))
    rows = _sheet_rows(sheet)
    samples = sorted(k for k, r in rows.items() if r["picked_as"].strip() == "sample")
    assert samples, "sheet 1 needs a sampled row"
    dish = samples[0]
    h = _hashes(url)[dish]
    sc.write_marked(sheet, verdicts={dish: "wrong"})
    sheet1_id = _sha(sheet)
    assert _stage(ext, url, tmp_path / "stg1", monkeypatch) == 0
    staged = {(r["dish_id"], r["draft_sha256"], r["verdict"], r["review_id"], r["review_file"])
              for r in _staged(tmp_path / "stg1", VERDICT_FILE)}
    assert (dish, h, "wrong", sheet1_id, SHEET_FILE) in staged
    load(url, _gate_staging(tmp_path / "stg1", tmp_path / "full1"))

    assert _sheet_main(ext, url, seed=SEED + 1) == 0, "the current sheet's verdicts are not expected review ids"
    nxt = _sheet_rows(sheet)
    assert dish in nxt, "a dish with a wrong row in the database is on the next sheet"
    groups = {g.strip() for g in nxt[dish]["picked_as"].split(";")}
    assert "wrong_fixed" in groups and "sample" not in groups, nxt[dish]["picked_as"]

    _write_review(d, REVIEW_30, [{"dish_id": dish, "draft_sha256": h, "verdict": "ok", "picked_as": "wrong_fixed"}])
    sc.write_marked(sheet)  # all ok, D too
    assert _stage(ext, url, tmp_path / "stg2", monkeypatch) == 0
    assert dish not in {r["dish_id"] for r in _staged(tmp_path / "stg2", APPROVAL_FILE)}

    sc.write_marked(sheet, edit=lambda rs: rs.__setitem__(slice(None), [r for r in rs if r["dish_id"] != dish]))
    assert dish not in _sheet_rows(sheet)
    assert _stage(ext, url, tmp_path / "stg3", monkeypatch) == 0
    assert dish not in {r["dish_id"] for r in _staged(tmp_path / "stg3", APPROVAL_FILE)}

    load(url, _gate_staging(tmp_path / "stg2", tmp_path / "full2"))
    _rebuild_switch_and_publish(url)
    assert _sources(url)[dish] == "relabel_pending"


def test_approval_loaded_before_a_wrong_row_does_not_switch_and_the_dbt_test_catches_it(clone, tmp_path,
                                                                                         monkeypatch):
    """AC-11-67 Block (4) [safety] (open point 1, default yes): an `ok` approves D at h and D switches; a later
    review marks D `wrong` at h. On the stale build (D still catalog) assert_no_switch_on_wrong_verdict fails; after
    dbt build and publish D is relabel_pending again and the test passes."""
    _ensure_dbt_test_exists()
    url = clone["url"]
    dish = UNTOUCHED
    h = _hashes(url)[dish]
    ext = _ext(tmp_path)
    d = _draft_dir(ext)
    _write_review(d, REVIEW_27, [{"dish_id": dish, "draft_sha256": h, "verdict": "ok"}])
    assert _stage(ext, url, tmp_path / "stg1", monkeypatch) == 0
    assert dish in {r["dish_id"] for r in _staged(tmp_path / "stg1", APPROVAL_FILE)}
    load(url, _gate_staging(tmp_path / "stg1", tmp_path / "full1"))
    _rebuild_switch_and_publish(url)
    assert _sources(url)[dish] == "catalog"
    assert run_dbt(["test", "--select", DBT_TEST], url) == 0

    _write_review(d, REVIEW_30, [{"dish_id": dish, "draft_sha256": h, "verdict": "wrong",
                                  "note": "invented: hidden wheat"}])
    assert _stage(ext, url, tmp_path / "stg2", monkeypatch) == 0
    load(url, _gate_staging(tmp_path / "stg2", tmp_path / "full2"))
    assert (dish, h, "wrong") in {r[:3] for r in _verdicts(url)}
    assert run_dbt(["test", "--select", DBT_TEST], url) != 0, "a catalog dish on a wrong hash must fail the test"

    _rebuild_switch_and_publish(url)
    assert _sources(url)[dish] == "relabel_pending", "an approval loaded before the wrong row must not switch D"
    assert run_dbt(["test", "--select", DBT_TEST], url) == 0


def test_a_new_hash_with_its_own_ok_is_approved_and_switches(clone, tmp_path, monkeypatch):
    """AC-11-67 Block: the old `wrong` row blocks only its hash: after D's draft changes, an `ok` on the new hash in a
    new review file approves D and it switches (the old review file is kept in the folder)."""
    url = clone["url"]
    dish = UNTOUCHED
    h1 = _hashes(url)[dish]
    ext = _ext(tmp_path)
    d = _draft_dir(ext)
    _write_review(d, REVIEW_27, [{"dish_id": dish, "draft_sha256": h1, "verdict": "wrong"}])
    assert _stage(ext, url, tmp_path / "stg1", monkeypatch) == 0
    load(url, _gate_staging(tmp_path / "stg1", tmp_path / "full1"))
    assert (dish, h1, "wrong") in {r[:3] for r in (_verdicts(url) or [])}
    with psycopg.connect(url, autocommit=True) as c:  # an expansion rule changes D's draft ("garlic and ginger")
        c.execute("insert into raw.draft_expansion_rules (trigger, scope, adds, exceptions, tier) "
                  "values ('garlic', 'item', array['test added ingredient']::text[], array[]::text[], null)")
    _rebuild_switch_and_publish(url)
    h2 = _hashes(url)[dish]
    assert h2 != h1, "the scenario needs the draft to change"
    _write_review(d, REVIEW_30, [{"dish_id": dish, "draft_sha256": h2, "verdict": "ok", "picked_as": "wrong_fixed"}])
    assert _stage(ext, url, tmp_path / "stg2", monkeypatch) == 0
    approved = {(r["dish_id"], r["draft_sha256"]) for r in _staged(tmp_path / "stg2", APPROVAL_FILE)}
    assert (dish, h2) in approved
    load(url, _gate_staging(tmp_path / "stg2", tmp_path / "full2"))
    _rebuild_switch_and_publish(url)
    assert _sources(url)[dish] == "catalog"


# ------------------------------------------------------------------------------- #383 (fu PR): AC-11-68 additions
#
# Present but refused: an expected review file whose bytes are unchanged but that the gate refuses (its path is no
# longer git-ignored, or the git binary is missing; simulated per file by replacing composition_draft._git_would_track,
# the one place the gate asks git). Same bytes as a recorded current sheet (accepted gap). Database connection
# (`connect_timeout=10`). Load message.

UNREADABLE = "refused_review_file_unreadable"
FU_KEEP_MSG = "keep it in data/external/composition_draft/, fix the reason and run again; do not delete or replace it"


def _fu_refuse_by_path(monkeypatch: pytest.MonkeyPatch, name: str, case: str) -> None:
    """The gate refuses the file `name` for its path (`git_would_track`) or a missing git binary (`no_git`)."""
    cd = _cd()
    orig = cd._git_would_track

    def fake(path, _orig=orig):
        if Path(path).name == name:
            if case == "no_git":
                raise OSError("git: not found")
            return True
        return _orig(path)

    monkeypatch.setattr(cd, "_git_would_track", fake)


def _fu_refused_line(text: str, name: str) -> list[str]:
    return [ln for ln in text.splitlines() if f"{name} is present but the gate refuses it (" in ln]


@pytest.mark.parametrize("case", ["git_would_track", "no_git"])
def test_fu383_present_but_refused_expected_file_stops_stage_and_all(loaded, loaded_clone, tmp_path, capsys,
                                                                     monkeypatch, case):
    """AC-11-68 Present but refused [safety] (#383): the loaded review file, unchanged bytes, refused for its path or
    a missing git binary: `stage` exits 1 with status `refused_review_file_unreadable` naming the review id, the file
    and the reason, stages no approval or verdict row, prints "<file> is present but the gate refuses it (<reason>):
    keep it in ..., do not delete or replace it" and no restore text; `all` stops before `load`; the database is
    unchanged."""
    assert loaded["stage_code"] == 0
    ext = _ext_with(loaded, tmp_path)
    _fu_refuse_by_path(monkeypatch, REVIEW_27, case)
    before = _db_state(loaded["url"])
    capsys.readouterr()
    code = _stage(ext, loaded["url"], tmp_path / "stg", monkeypatch)
    out = "\n".join(capsys.readouterr())
    assert code == 1, f"{case}: a present-but-refused expected review file must stop the run (got {code})"
    assert _staged(tmp_path / "stg", APPROVAL_FILE) == [] and _staged(tmp_path / "stg", VERDICT_FILE) == []
    report = _report_text(tmp_path / "stg")
    assert UNREADABLE in report and loaded["review_id"] in report and REVIEW_27 in report, report[-2000:]
    assert REFUSED not in report, "no id is missing: the status is refused_review_file_unreadable"
    lines = _fu_refused_line(out, REVIEW_27)
    assert lines, f"no present-but-refused line for {REVIEW_27}:\n{out[-3000:]}"
    assert all(FU_KEEP_MSG in ln and "git" in ln.lower() for ln in lines), lines
    assert "restore" not in out.lower(), f"the restore message must not be printed for a present file:\n{out}"
    assert _db_state(loaded["url"]) == before

    from flavor_pipeline import cli

    calls: list[str] = []
    monkeypatch.setattr(cli, "_migrate", lambda u: calls.append("migrate"))
    monkeypatch.setattr(cli, "_load", lambda u, cfg: calls.append("load"))
    before_clone = _db_state(loaded_clone)
    code = cli.main(["all", "--skip-fetch", "--external-dir", str(ext), "--staging-dir", str(tmp_path / "stg_all"),
                     "--database-url", loaded_clone])
    assert code == 1 and "load" not in calls, (code, calls)
    assert _db_state(loaded_clone) == before_clone


def test_fu383_status_lists_a_present_but_refused_id_as_refused_and_exits_1(loaded, loaded_clone, tmp_path, capsys,
                                                                           monkeypatch):
    """AC-11-68 Status (#383): an expected review id whose file is present but refused is listed `refused: <reason>`
    (not `found`, not `missing`); `status` exits 1 and writes nothing."""
    url = loaded_clone
    ext = _ext_with(loaded, tmp_path)
    _fu_refuse_by_path(monkeypatch, REVIEW_27, "git_would_track")
    before = _db_state(url)
    capsys.readouterr()
    try:
        code = _cd().main(["status", "--external-dir", str(ext), "--database-url", url])
    except SystemExit as e:
        code = int(e.code or 0)
    out = "\n".join(capsys.readouterr())
    mine = [ln for ln in out.splitlines() if loaded["review_id"] in ln and "expected" in ln.lower()]
    assert mine, f"no expected-id line for {loaded['review_id']}:\n{out}"
    assert any("refused:" in ln.lower() and "git" in ln.lower() for ln in mine), mine
    assert not any(re.search(r":\s*(found|missing)\s*$", ln.lower()) for ln in mine), mine
    assert code == 1
    assert _db_state(url) == before


def test_fu383_sheet_refuses_on_a_present_but_refused_expected_file(loaded, loaded_clone, tmp_path, capsys,
                                                                    monkeypatch):
    """AC-11-68 Present but refused (#383): `sheet` exits 1, writes neither the sheet nor drafts.csv and prints the
    present-but-refused line, not the restore message."""
    cd = _cd()
    url = loaded_clone
    ext = _ext_with(loaded, tmp_path)
    d = ext / cd.DRAFT_DIR
    _fu_refuse_by_path(monkeypatch, REVIEW_27, "git_would_track")
    sheet_bytes, drafts_bytes = (d / cd.SHEET_FILE).read_bytes(), (d / cd.DRAFTS_FILE).read_bytes()
    capsys.readouterr()
    assert _sheet_main(ext, url, seed=SEED + 7) == 1
    out = "\n".join(capsys.readouterr())
    assert (d / cd.SHEET_FILE).read_bytes() == sheet_bytes and (d / cd.DRAFTS_FILE).read_bytes() == drafts_bytes
    assert _fu_refused_line(out, REVIEW_27), out
    assert "restore" not in out.lower(), out


def test_fu383_missing_and_present_but_refused_prints_both_kinds_of_line(loaded, loaded_clone, tmp_path, capsys,
                                                                         monkeypatch):
    """AC-11-68 Present but refused (#383): with one expected id missing and another present but refused, the status
    stays `refused_review_file_missing`, and both the restore line (for the missing id) and the present-but-refused
    line (for the refused file, without restore text) are printed; nothing is staged."""
    url = loaded_clone
    gone = hashlib.sha256(b"a review file that is gone (fu383)").hexdigest()
    with psycopg.connect(url, autocommit=True) as c:
        c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, sheet_sha256, "
                  "approved_at, approval_kind, review_id) values (%s, %s, %s, %s, now(), 'owner_review', %s)",
                  (OTHER, _label_version(url, OTHER), _hashes(url)[OTHER], gone, gone))
    ext = _ext_with(loaded, tmp_path)
    _fu_refuse_by_path(monkeypatch, REVIEW_27, "git_would_track")
    capsys.readouterr()
    assert _stage(ext, url, tmp_path / "stg", monkeypatch) == 1
    out = "\n".join(capsys.readouterr())
    report = _report_text(tmp_path / "stg")
    assert REFUSED in report and gone in report, report[-2000:]
    assert RESTORE_MSG in out, out[-3000:]
    lines = _fu_refused_line(out, REVIEW_27)
    assert lines and not any("restore" in ln.lower() for ln in lines), out[-3000:]
    assert _staged(tmp_path / "stg", APPROVAL_FILE) == [] and _staged(tmp_path / "stg", VERDICT_FILE) == []


def test_fu383_load_message_names_missing_or_refused_and_both_fixes(loaded, loaded_clone, tmp_path):
    """AC-11-68 Load (rewritten, #383): when an expected review id is not staged, the load stops, writes nothing, and
    its message names the ids, says each file is missing from the draft folder or present but refused by the gate,
    and tells the owner to read the gate's lines in the run report, restore a missing file and fix a refused one."""
    url = loaded_clone
    new_id = hashlib.sha256(b"a new review (fu383)").hexdigest()
    approval = {"dish_id": OTHER, "label_version": _label_version(url, OTHER), "draft_sha256": _hashes(url)[OTHER],
                "sheet_sha256": new_id, "approved_at": "2026-12-29T00:00:00+00:00", "approval_kind": "owner_review",
                "review_id": new_id}
    before = _db_state(url)
    with pytest.raises(LoadError) as e:
        load(url, _gate_staging(tmp_path / "none", tmp_path / "full", approvals=[approval], verdicts=[]))
    msg = str(e.value)
    low = msg.lower()
    assert loaded["review_id"] in msg, msg
    assert "missing from the draft folder" in low and "present but refused" in low, msg
    assert "run report" in low, msg
    assert "restore" in low and "fix" in low, msg
    assert _db_state(url) == before


def test_fu383_same_bytes_as_a_recorded_current_sheet_is_not_expected(clone, tmp_path, capsys, monkeypatch):
    """AC-11-68 Same bytes as a recorded current sheet (accepted gap, #383; pin, no code change expected): the marked
    current sheet (D `wrong`) is staged and loaded; a review file saved with the same bytes keeps review_file =
    spot_check_composition.csv in the table, so its id is not expected; after `sheet` overwrites the current sheet and
    the copy is deleted, `stage` does not refuse, and D, marked `ok` on the next sheet and in no other file, still
    gets no approval (its `wrong` blocks from the database)."""
    cd = _cd()
    url = clone["url"]
    ext = _ext(tmp_path)
    d = _draft_dir(ext)
    sheet = Path(cd.write_sheet(url, d, seed=SEED))
    samples = sorted(k for k, r in _sheet_rows(sheet).items() if r["picked_as"].strip() == "sample")
    assert samples, "sheet 1 needs a sampled row"
    dish = samples[0]
    h = _hashes(url)[dish]
    sc.write_marked(sheet, verdicts={dish: "wrong"})
    sheet_id = _sha(sheet)
    assert _stage(ext, url, tmp_path / "stg1", monkeypatch) == 0
    load(url, _gate_staging(tmp_path / "stg1", tmp_path / "full1"))
    copy = d / REVIEW_30
    copy.write_bytes(sheet.read_bytes())
    assert _sha(copy) == sheet_id
    assert _stage(ext, url, tmp_path / "stg2", monkeypatch) == 0
    load(url, _gate_staging(tmp_path / "stg2", tmp_path / "full2"))
    files = {r[0] for r in _rows(url, "select distinct review_file from raw.composition_owner_reviews "
                                      "where review_id = %s", (sheet_id,))}
    assert files == {SHEET_FILE}, files
    with psycopg.connect(url) as c:
        assert sheet_id not in _cd().expected_review_ids(c)
    assert _sheet_main(ext, url, seed=SEED + 1) == 0
    assert _sha(sheet) != sheet_id
    copy.unlink()
    sc.write_marked(sheet)  # all ok, D too
    capsys.readouterr()
    assert _stage(ext, url, tmp_path / "stg3", monkeypatch) == 0, "deleting the same-bytes copy is not refused"
    report = _report_text(tmp_path / "stg3")
    assert REFUSED not in report and UNREADABLE not in report
    assert dish not in {r["dish_id"] for r in _staged(tmp_path / "stg3", APPROVAL_FILE)}
    assert (dish, h, "wrong") in {r[:3] for r in _verdicts(url)}


class _FuConnectRecorder:
    """Replaces psycopg.connect: records each call's conninfo and keyword arguments and fails like an unreachable
    host."""

    def __init__(self):
        self.calls: list[tuple[str, dict]] = []

    def __call__(self, conninfo: str = "", **kwargs):
        self.calls.append((str(conninfo), dict(kwargs)))
        raise psycopg.OperationalError("connection timeout expired (simulated unreachable host)")


def _fu_timeout(conninfo: str, kwargs: dict) -> str | None:
    if "connect_timeout" in kwargs:
        return str(kwargs["connect_timeout"])
    m = re.search(r"connect_timeout=(\d+)", conninfo)
    return m.group(1) if m else None


@pytest.mark.parametrize("to_gate", [True, False])
def test_fu383_every_gate_connection_uses_connect_timeout_10(tmp_path, monkeypatch, to_gate):
    """AC-11-68 Database connection (#383): every connection the gate opens (the one for the current drafts and the
    one for the expected review ids, opened even with nothing to gate) uses `connect_timeout=10`; a failed connection
    is noted `database_unavailable`."""
    cd = _cd()
    d = tmp_path / cd.DRAFT_DIR
    d.mkdir(parents=True)
    if to_gate:
        _write_review(d, REVIEW_30, [{"dish_id": OTHER, "draft_sha256": "a" * 64, "verdict": "ok"}])
    rec = _FuConnectRecorder()
    monkeypatch.setattr(psycopg, "connect", rec)
    _, _, step = cd.gate_with_verdicts(d, database_url="postgresql://fixture.invalid:5432/none")
    assert rec.calls, "the gate opened no connection"
    assert [_fu_timeout(c, k) for c, k in rec.calls] == ["10"] * len(rec.calls), rec.calls
    assert "database_unavailable" in step.notes, step.notes


def test_fu383_closed_port_and_nothing_to_gate_finishes_with_database_unavailable(tmp_path, monkeypatch):
    """AC-11-68 Database connection, Nothing to gate (#383): with a database URL to a closed local port and no draft
    folder, `stage` finishes (exit 0) and the run report notes `database_unavailable`."""
    ext = _ext(tmp_path)
    assert _stage(ext, "postgresql://postgres@127.0.0.1:1/none", tmp_path / "stg", monkeypatch) == 0
    assert "database_unavailable" in _report_text(tmp_path / "stg")
