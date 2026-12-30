"""#417, #420: the composition gate without the database state approves nothing (AC-11-104 [safety]).

The gate is "without the database state" when (1) no database URL is configured, or (2) the read of the current
drafts (`composition_draft.state_from_db`) raises a `psycopg` error, with the host up or down. Then `drafts.csv` of
the last `sheet` command can be stale on flags, removals, recorded `wrong` verdicts and voided approvals, so with a
sheet or a review file in the folder (AC-11-104 Rule):

- (a) no approval row of either kind (no `sheet` row, no `owner_review` row), for any dish, from any file;
- (b) status `database_required`, whether or not a review file is refused;
- (c) the verdict rows and the refused-wrong rows are still returned and staged, exactly as with the database;
- (d) the notes hold a line that names `database_required`, says no approval row was written this run and that the
  approvals are decided on the next run with the database; `stage` and `status` print it; refused files are still
  reported per AC-11-83 Messages; `status` exits 1 only with a refused file;
- (e) nothing is decided from `drafts.csv`: the same result with it present, deleted, or without `removed_by_rule`,
  and no AC-11-77 waiting counts;
- (f) with a database URL, a failed draft read other than "the draft models do not exist yet" (an undefined-table
  error, SQLSTATE 42P01, naming a draft model) makes `stage` and `all` exit non-zero; `all` stops before migrate,
  load, `dbt build` and publish.

Order: AC-11-68 Refusal wins when the expected review ids are readable. Control: with the database (`state_from_db`
returns the same dishes) nothing changes.

No database server: the failed read is simulated by replacing `state_from_db` (and `psycopg.connect` for the
expected-id connection), case (1) by passing no URL. Synthetic data only, written into a temporary draft folder.
"""

import csv
import hashlib
import json
from pathlib import Path

import psycopg
import pytest

from flavor_pipeline import composition_draft as cd

LV = "relabel-v2.4"
H0, H1 = "a" * 64, "b" * 64  # H0: D's old draft; H1: D's current draft (every other dish is on H0)
N_DISHES = 24
IDS = [f"X-{i:02d}/ref" for i in range(N_DISHES)]
SHEET_IDS = IDS[:10]  # a fully `ok` sheet 1 of 10 sampled unflagged dishes
D = IDS[20]  # not on the sheet: `wrong` on H0 in file 1, `ok` on its current H1 in file 2
NOT_ON_SHEET = [i for i in IDS if i not in SHEET_IDS]
REVIEW_1 = "spot_check_composition_owner_reviewed_2026-12-28.csv"
REVIEW_2 = "spot_check_composition_owner_reviewed_2026-12-29.csv"
FAKE_URL = "postgresql://fixture.invalid/none"
STATUS = "database_required"
FIX_MSG = "fix this file; its wrong rows are recorded and keep blocking (AC-11-88)"
FIX_MSG_UNSCANNABLE = "fix this file, don't delete it: it cannot be scanned, so nothing from it is recorded"

# file 1 variants (AC-11-104 Tests): plain (`wrong` on D's H0), refused but scannable (plus a verdict that is neither
# `ok` nor `wrong`), refused and unscannable (not UTF-8)
PLAIN, SCANNABLE, UNSCANNABLE = "plain", "refused_scannable", "refused_unscannable"
# drafts.csv variants (AC-11-104 (e))
DRAFTS_OK, DRAFTS_DELETED, DRAFTS_NO_REMOVED = "drafts_present", "drafts_deleted", "drafts_without_removed_by_rule"
VARIANTS = [(PLAIN, DRAFTS_OK), (SCANNABLE, DRAFTS_OK), (UNSCANNABLE, DRAFTS_OK), (PLAIN, DRAFTS_DELETED),
            (PLAIN, DRAFTS_NO_REMOVED)]
WAYS = ["no_url", "db_up", "db_down"]
DRAFT_MODEL_MISSING = 'relation "intermediate.int_composition_draft" does not exist'


def _current(i: str) -> str:
    return H1 if i == D else H0


def _dish(i: str) -> dict:
    return {"dish_id": i, "concept_id": i.split("/")[0], "canonical_name": f"Fixture {i}", "variant_label": "",
            "version_note": "", "label_version": LV, "draft_sha256": _current(i), "is_structure_known": True,
            "country_ok": True, "country_code": "CN", "country_source": "", "is_common": False,
            "is_common_version": False, "region": "China", "meal_role": "main", "pop_global": 0.1}


def _db_state() -> cd.State:
    """The same 24 dishes as drafts.csv, as the database path would read them."""
    return cd.State([_dish(i) for i in IDS], {}, from_database=True)


def _write_review(d: Path, name: str, rows: list[tuple[str, str, str]], note: bytes = b"") -> Path:
    """A review file of (dish_id, draft_sha256, verdict) rows; `note` (raw bytes) goes into the first row's note."""
    p = d / name
    with p.open("w", newline="", encoding="utf-8") as f:
        f.write("# Owner review (invented test file).\n")
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["dish_id", "picked_as", "draft_sha256", "verdict", "note"])
        for k, (dish_id, h, verdict) in enumerate(rows):
            w.writerow([dish_id, cd.GROUP_SAMPLE, h, verdict, "NOTE_SLOT" if k == 0 and note else ""])
    if note:
        p.write_bytes(p.read_bytes().replace(b"NOTE_SLOT", note, 1))
    return p


def _write_drafts(d: Path, with_removed: bool = True) -> None:
    cols = list(cd.DRAFTS_COLUMNS) if with_removed else [c for c in cd.DRAFTS_COLUMNS if c != cd.REMOVED_COLUMN]
    with (d / cd.DRAFTS_FILE).open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore", lineterminator="\n")
        w.writeheader()
        for i in IDS:
            w.writerow({"dish_id": i, "label_version": LV, "draft_sha256": _current(i), "is_structure_known": "True",
                        "country_code": "CN", "country_source": "", "is_common": "False", "flagged": "False",
                        cd.REMOVED_COLUMN: "", "owner_approved": "False", "required": "False"})


def _folder(base: Path, file_1: str = PLAIN, drafts: str = DRAFTS_OK) -> Path:
    """drafts.csv (with removed_by_rule) of 24 unflagged pending dishes, a fully `ok` sheet that would pass the
    sheet-wide pass, file 1 (`wrong` on D's H0) and file 2 (`ok` on D's current H1)."""
    d = base / cd.DRAFT_DIR
    d.mkdir(parents=True, exist_ok=True)
    if drafts != DRAFTS_DELETED:
        _write_drafts(d, with_removed=drafts == DRAFTS_OK)
    with (d / cd.SHEET_FILE).open("w", newline="", encoding="utf-8") as f:
        f.write("# Spot check of the draft composition (synthetic test sheet).\n")
        w = csv.DictWriter(f, fieldnames=cd.SHEET_COLUMNS, extrasaction="ignore", lineterminator="\n")
        w.writeheader()
        for i in SHEET_IDS:
            w.writerow({"dish_id": i, "picked_as": cd.GROUP_SAMPLE, "canonical_name": f"Fixture {i}",
                        "draft_sha256": _current(i), "verdict": "ok"})
    if file_1 == SCANNABLE:
        _write_review(d, REVIEW_1, [(D, H0, "wrong"), (IDS[21], H0, "fine")])
    elif file_1 == UNSCANNABLE:
        _write_review(d, REVIEW_1, [(D, H0, "wrong")], note=b"caf\xe9")
        with pytest.raises(UnicodeDecodeError):
            (d / REVIEW_1).read_bytes().decode("utf-8")
    else:
        _write_review(d, REVIEW_1, [(D, H0, "wrong")])
    _write_review(d, REVIEW_2, [(D, H1, "ok")])
    return d


def _sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


class _FakeConn:
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _raiser(exc: Exception):
    def _f(*a, **k):
        raise exc
    return _f


def _without_db_state(monkeypatch, way: str, expected: dict | None = None,
                      state_error: Exception | None = None) -> str | None:
    """Patch the gate's database access for `way` and return the URL to pass: `no_url` (1; neither `state_from_db`
    nor a connection may be used), or (2) `state_from_db` raising a psycopg error while the expected-id connection
    works (`db_up`; it expects `expected`, default no id) or fails too (`db_down`)."""
    if way == "no_url":
        monkeypatch.setattr(cd, "state_from_db", _raiser(AssertionError("state_from_db called without a URL")))
        monkeypatch.setattr(psycopg, "connect", _raiser(AssertionError("connection opened without a URL")))
        return None
    monkeypatch.setattr(cd, "state_from_db", _raiser(state_error or psycopg.errors.UndefinedTable(DRAFT_MODEL_MISSING)))
    if way == "db_up":
        monkeypatch.setattr(psycopg, "connect", lambda *a, **k: _FakeConn())
        monkeypatch.setattr(cd, "expected_review_ids", lambda conn: dict(expected or {}))
    else:
        monkeypatch.setattr(psycopg, "connect", _raiser(psycopg.OperationalError("connection refused (fixture)")))
    return FAKE_URL


def _run_without_db_state(monkeypatch, d: Path, way: str, expected: dict | None = None):
    return cd.gate_all(d, _without_db_state(monkeypatch, way, expected))


def _run_with_db(monkeypatch, d: Path):
    monkeypatch.setattr(cd, "state_from_db", lambda url: _db_state())
    monkeypatch.setattr(cd, "expected_review_ids", lambda conn: {})
    monkeypatch.setattr(psycopg, "connect", lambda *a, **k: _FakeConn())
    return cd.gate_all(d, FAKE_URL)


def _kind(rows, kind: str) -> list[dict]:
    return [r for r in rows if r.get("approval_kind") == kind]


def _is_required_line(text: str) -> bool:
    """AC-11-104 (d): names `database_required`, says no approval row was written this run, and that the approvals
    are decided on the next run with the database."""
    t = text.lower()
    return STATUS in t and "no approval" in t and "next run" in t


def _required_line_in_notes(notes: dict) -> bool:
    return any(isinstance(v, str) and _is_required_line(v) for v in notes.values())


def _verdict_keys(verdicts) -> set[tuple[str, str, str, str]]:
    return {(v["dish_id"], v["draft_sha256"], v["verdict"], v["review_file"]) for v in verdicts}


SHEET_VERDICTS = {(i, H0, "ok", cd.SHEET_FILE) for i in SHEET_IDS}
ALL_VERDICTS = {(D, H0, "wrong", REVIEW_1), (D, H1, "ok", REVIEW_2)} | SHEET_VERDICTS
WITHOUT_FILE_1 = {(D, H1, "ok", REVIEW_2)} | SHEET_VERDICTS  # file 1 refused: none of its verdict rows


# ------------------------------------------------------------------ (a)-(e) the gate without the database state


@pytest.mark.parametrize(("file_1", "drafts"), VARIANTS)
@pytest.mark.parametrize("way", WAYS)
def test_without_the_database_state_the_gate_approves_nothing(monkeypatch, tmp_path, way, file_1, drafts):
    """AC-11-104 (a), (b), (c), (d), (e): in each way without the database state and for each folder variant (file 1
    plain, refused but scannable, unscannable; drafts.csv present, deleted, without `removed_by_rule`): zero approval
    rows of either kind, status `database_required`, the (d) line in the notes, no waiting counts, and the verdict
    rows returned as with the database (a refused file 1 gives none; a scannable one gives D's refused-wrong row)."""
    d = _folder(tmp_path, file_1, drafts)
    approvals, verdicts, refused_rows, step = _run_without_db_state(monkeypatch, d, way)
    notes = json.dumps(step.notes, default=str)
    got = [(r["dish_id"], r["approval_kind"]) for r in approvals]
    assert got == [], f"approval rows without the database state: {got}"
    assert step.notes.get("status") == STATUS, notes
    assert _required_line_in_notes(step.notes), f"no `database_required` line (AC-11-104 (d)) in the notes: {notes}"
    assert "waiting" not in step.notes, f"waiting counts without the database state (AC-11-104 (e)): {notes}"
    assert _verdict_keys(verdicts) == (ALL_VERDICTS if file_1 == PLAIN else WITHOUT_FILE_1)
    if file_1 == SCANNABLE:
        assert any(r["dish_id"] == D and r["review_file"] == REVIEW_1 for r in refused_rows), refused_rows
    if file_1 != PLAIN:
        per = (step.notes.get("review_files") or {}).get(REVIEW_1)
        assert per is not None and per["status"] == "refused", f"file 1 not reported (AC-11-83 Messages): {notes}"
        assert per.get("unscannable") is (file_1 == UNSCANNABLE), per
        lines = cd.refused_file_lines(step.notes)
        assert any(REVIEW_1 in ln and "refus" in ln.lower() for ln in lines), lines
        assert any((FIX_MSG_UNSCANNABLE if file_1 == UNSCANNABLE else FIX_MSG) in ln for ln in lines), lines


@pytest.mark.parametrize("way", WAYS)
def test_drafts_csv_changes_nothing_without_the_database_state(monkeypatch, tmp_path, way):
    """AC-11-104 (e): the result (approvals, status, verdict rows) is the same whether drafts.csv is present,
    deleted, or written without the `removed_by_rule` column."""
    out = {}
    for drafts in (DRAFTS_OK, DRAFTS_DELETED, DRAFTS_NO_REMOVED):
        d = _folder(tmp_path / drafts, PLAIN, drafts)
        approvals, verdicts, refused_rows, step = _run_without_db_state(monkeypatch, d, way)
        out[drafts] = (approvals, sorted(_verdict_keys(verdicts)), len(refused_rows), step.notes.get("status"))
    assert out[DRAFTS_DELETED] == out[DRAFTS_OK] and out[DRAFTS_NO_REMOVED] == out[DRAFTS_OK], out


def test_db_up_with_a_missing_expected_review_id_refuses_first(monkeypatch, tmp_path):
    """AC-11-104 Order: with the host up the expected review ids are readable, so AC-11-68 Refusal wins: status
    `refused_review_file_missing`, no approval row and no verdict row."""
    d = _folder(tmp_path)
    approvals, verdicts, _, step = _run_without_db_state(
        monkeypatch, d, "db_up", expected={"f" * 64: "spot_check_composition_owner_reviewed_2026-12-01.csv"})
    assert step.notes.get("status") == cd.REFUSED, step.notes
    assert approvals == [] and verdicts == []


def test_nothing_to_gate_is_unchanged_without_a_url(monkeypatch, tmp_path):
    """AC-11-104 Order (AC-11-68 Nothing to gate): a draft folder with no sheet and no review file is not affected;
    the status is not `database_required`."""
    d = tmp_path / cd.DRAFT_DIR
    d.mkdir(parents=True)
    _write_drafts(d)
    approvals, verdicts, _, step = cd.gate_all(d, None)
    assert approvals == [] and verdicts == []
    assert step.notes.get("status") != STATUS, step.notes


# ------------------------------------------------------------------ (d) the `status` command without a URL


@pytest.mark.parametrize("file_1", [PLAIN, SCANNABLE])
def test_status_without_a_database_url_prints_database_required(monkeypatch, tmp_path, capsys, file_1):
    """AC-11-104 (d): `python -m flavor_pipeline.composition_draft status` without DATABASE_URL prints the
    `database_required` line and exits 0; with a refused file in the folder it exits 1 and prints the AC-11-83
    lines of that file."""
    ext = tmp_path / "external"
    _folder(ext, file_1)
    _without_db_state(monkeypatch, "no_url")
    monkeypatch.delenv("DATABASE_URL", raising=False)
    capsys.readouterr()
    code = cd.main(["status", "--external-dir", str(ext)])
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert any(_is_required_line(ln) for ln in text.splitlines()), f"no `database_required` line:\n{text}"
    if file_1 == PLAIN:
        assert code == 0, text
    else:
        assert code == 1, text
        assert any(REVIEW_1 in ln and "refus" in ln.lower() for ln in text.splitlines()), text
        assert FIX_MSG in text, text


# ------------------------------------------------------------------ `stage` without and with a database URL


def _stage(monkeypatch, tmp_path, url: str | None) -> tuple[int, Path]:
    from test_composition_owner_reviews import _ext as _stage_ext

    from flavor_pipeline import cli

    ext = _stage_ext(tmp_path)
    _folder(ext)
    monkeypatch.setattr(cli, "_gate_database_url", lambda cfg, args: url)
    staging = tmp_path / "staging"
    code = cli.main(["stage", "--external-dir", str(ext), "--staging-dir", str(staging)])
    return code, staging


def _staged(staging: Path, name: str) -> list[dict[str, str]]:
    with (staging / name).open(newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


def _assert_staged_without_approvals(staging: Path) -> None:
    """AC-11-104 (a), (c): 0 approval rows staged, the verdict rows of both files and the sheet staged."""
    assert _staged(staging, "composition_draft_approvals.csv") == []
    got = {(r["dish_id"], r["draft_sha256"], r["verdict"], r["review_file"])
           for r in _staged(staging, "composition_owner_reviews.csv")}
    assert got == ALL_VERDICTS, sorted(got ^ ALL_VERDICTS)
    assert STATUS in (staging / "dq_report.json").read_text(encoding="utf-8"), "run report lacks database_required"


def test_stage_without_a_database_url_stages_verdicts_and_no_approvals(monkeypatch, tmp_path, capsys):
    """AC-11-104 (c), (d): `flavor-pipeline stage` without a database URL exits 0, prints the `database_required`
    line, stages 0 approval rows and the verdict rows."""
    _without_db_state(monkeypatch, "no_url")
    capsys.readouterr()
    code, staging = _stage(monkeypatch, tmp_path, None)
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert code == 0, text[-3000:]
    assert any(_is_required_line(ln) for ln in text.splitlines()), f"no `database_required` line:\n{text[-3000:]}"
    _assert_staged_without_approvals(staging)


STOP_ERRORS = {
    "dropped_connection": lambda: psycopg.OperationalError("server closed the connection unexpectedly (fixture)"),
    "query_error": lambda: psycopg.errors.QueryCanceled("canceling statement due to statement timeout (fixture)"),
    "permission_42501": lambda: psycopg.errors.InsufficientPrivilege("permission denied for schema intermediate"),
    "undefined_other_relation": lambda: psycopg.errors.UndefinedTable(
        'relation "raw.composition_owner_reviews" does not exist'),
}


@pytest.mark.parametrize("error", sorted(STOP_ERRORS))
@pytest.mark.parametrize("way", ["db_up", "db_down"])
def test_f_stage_with_a_url_stops_when_the_draft_read_fails(monkeypatch, tmp_path, capsys, way, error):
    """AC-11-104 (f): with a database URL and a draft read that fails for a reason other than a missing draft model
    (dropped connection, query error, permission error 42501, an undefined table that is not a draft model), with
    the host up or down, `stage` prints the `database_required` line and exits non-zero, still staging 0 approval
    rows and the verdict rows."""
    _without_db_state(monkeypatch, way, state_error=STOP_ERRORS[error]())
    capsys.readouterr()
    code, staging = _stage(monkeypatch, tmp_path, FAKE_URL)
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert code != 0, f"{way}/{error}: stage must exit non-zero (AC-11-104 (f))\n{text[-3000:]}"
    assert any(_is_required_line(ln) for ln in text.splitlines()), f"no `database_required` line:\n{text[-3000:]}"
    _assert_staged_without_approvals(staging)


def test_f_stage_with_a_url_goes_on_when_the_draft_model_does_not_exist(monkeypatch, tmp_path, capsys):
    """AC-11-104 (f) carve-out: an undefined-table error (42P01) naming a draft model (a fresh database before its
    first `dbt build`) keeps exit 0, with 0 approval rows and the verdict rows staged."""
    _without_db_state(monkeypatch, "db_up", state_error=psycopg.errors.UndefinedTable(DRAFT_MODEL_MISSING))
    capsys.readouterr()
    code, staging = _stage(monkeypatch, tmp_path, FAKE_URL)
    out = capsys.readouterr()
    assert code == 0, (out.out + out.err)[-3000:]
    _assert_staged_without_approvals(staging)


def test_f_all_with_a_url_stops_before_the_database_steps(monkeypatch, tmp_path, capsys):
    """AC-11-104 (f): `flavor-pipeline all` with `db_up` and a failed draft read (dropped connection) exits non-zero
    and never calls migrate, load, `dbt build` or publish."""
    from test_composition_owner_reviews import _ext as _stage_ext

    from flavor_pipeline import cli
    from flavor_pipeline import dbt as dbt_mod
    from flavor_pipeline import report as rpt

    calls: list[str] = []

    def _rec(name, ret=None):
        def _f(*a, **k):
            calls.append(name)
            return ret
        return _f

    monkeypatch.setattr(cli, "_migrate", _rec("migrate"))
    monkeypatch.setattr(cli, "_require_no_pending_migrations", _rec("pending_migrations_check"))
    monkeypatch.setattr(cli, "_load", _rec("load"))
    monkeypatch.setattr(dbt_mod, "run_dbt", _rec("dbt build", 0))
    monkeypatch.setattr(cli, "_removed_dish_rows_block", _rec("publish pre-check", False))
    monkeypatch.setattr(cli, "_publish", _rec("publish", {}))
    monkeypatch.setattr(rpt, "write_dq_report", _rec("dq report", tmp_path / "dq.md"))
    monkeypatch.setattr(rpt, "export_marts", _rec("export marts", {}))
    monkeypatch.setattr(rpt, "write_run_report", _rec("run report", tmp_path / "run_report.md"))
    _without_db_state(monkeypatch, "db_up", state_error=STOP_ERRORS["dropped_connection"]())
    ext = _stage_ext(tmp_path)
    _folder(ext)
    capsys.readouterr()
    code = cli.main(["all", "--skip-fetch", "--offline", "--external-dir", str(ext), "--staging-dir",
                     str(tmp_path / "staging"), "--database-url", FAKE_URL])
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert code != 0, f"all must exit non-zero (AC-11-104 (f))\n{text[-3000:]}"
    assert not {"migrate", "load", "dbt build", "publish"} & set(calls), f"database steps ran: {calls}"
    assert any(_is_required_line(ln) for ln in text.splitlines()), f"no `database_required` line:\n{text[-3000:]}"


# ------------------------------------------------------------------ control: with the database, nothing changes


def test_control_with_the_database_the_sheet_and_d_are_approved_as_before(monkeypatch, tmp_path):
    """AC-11-104 Unchanged with the database (AC-11-102 control 2): status `approved`; the dishes not on the sheet get
    their `sheet` rows (D included: no `wrong` on its current H1), D gets its `owner_review` row from file 2, and the
    sheet's `ok` rows give their `owner_review` rows."""
    d = _folder(tmp_path)
    approvals, verdicts, _, step = _run_with_db(monkeypatch, d)
    assert step.notes.get("status") == "approved", step.notes
    sheet_rows = _kind(approvals, cd.KIND_SHEET)
    assert {r["dish_id"] for r in sheet_rows} == set(NOT_ON_SHEET), step.notes
    own_d = [(r["draft_sha256"], r["review_id"]) for r in _kind(approvals, cd.KIND_OWNER) if r["dish_id"] == D]
    assert own_d == [(H1, _sha(d / REVIEW_2))]
    sheet_sha = _sha(d / cd.SHEET_FILE)
    own_sheet = {(r["dish_id"], r["draft_sha256"]) for r in _kind(approvals, cd.KIND_OWNER)
                 if r["review_id"] == sheet_sha}
    assert own_sheet == {(i, H0) for i in SHEET_IDS}
    assert _verdict_keys(verdicts) == ALL_VERDICTS
    assert STATUS not in json.dumps(step.notes, default=str)
