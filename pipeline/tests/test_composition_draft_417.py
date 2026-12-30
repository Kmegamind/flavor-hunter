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
  error, SQLSTATE 42P01, naming a draft model, with the expected-id connection working) makes `stage` and `all` exit
  non-zero; `all` stops before migrate, load, `dbt build` and publish. The carve-out is reported: status
  `draft_not_built` and one line naming the relation in the notes, the run report and the printed output; `all`
  then goes on to migrate. With the host down too, a missing draft model stops the run (fails closed).
- (1) `status` without `--database-url` reads DATABASE_URL and the repo's `.env` as the gate does; the no-URL tests
  block both (`conftest.block_database_url`), since CI sets DATABASE_URL.

The undefined-column carve-out (SQLSTATE 42703) and the built-schema check need a real database: they live in
test_composition_draft_gate.py (#420 section), on the built fixture database.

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
from conftest import block_database_url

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
DRAFT_MODEL = "intermediate.int_composition_draft"
DRAFT_MODEL_MISSING = f'relation "{DRAFT_MODEL}" does not exist'
NOT_BUILT = "draft_not_built"  # AC-11-104 (f): the status of the not-built-yet carve-out


def _read_failed() -> psycopg.Error:
    """A failed draft read that is not the not-built-yet carve-out (AC-11-104 (2), (f)): the default of `db_up` and
    `db_down` in the (a)-(e) tests, whose status is `database_required` in both ways."""
    return psycopg.OperationalError("server closed the connection unexpectedly (fixture)")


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
    monkeypatch.setattr(cd, "state_from_db", _raiser(state_error or _read_failed()))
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
    block_database_url(monkeypatch, tmp_path)  # #420: neither DATABASE_URL nor .env (AC-11-104 (1))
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


ENV_URL = "postgresql://from-environment.invalid/none"
DOTENV_URL = "postgresql://from-dotenv.invalid/none"
FLAG_URL = "postgresql://from-flag.invalid/none"


@pytest.mark.parametrize("source", ["environment", "dotenv", "flag_over_environment"])
def test_status_without_the_flag_reads_database_url_like_the_gate(monkeypatch, tmp_path, capsys, source):
    """AC-11-104 When it happens (1), #420 review finding 1: `status` without `--database-url` reads DATABASE_URL from
    the environment, else from the repo's `.env`, as the gate does (cli `_gate_database_url`); a flag still wins. With
    that URL it reads the drafts from the database (stubbed here): no `database_required` line, the gate decides as
    with the database, and the with-database lines (expected review ids) are printed."""
    ext = tmp_path / "external"
    _folder(ext)
    block_database_url(monkeypatch, tmp_path)
    argv = ["status", "--external-dir", str(ext)]
    if source == "environment":
        monkeypatch.setenv("DATABASE_URL", ENV_URL)
        want = ENV_URL
    elif source == "dotenv":
        dotenv = tmp_path / "dotenv-fixture"
        dotenv.write_text(f"DATABASE_URL={DOTENV_URL}\n", encoding="utf-8")
        monkeypatch.setattr("flavor_pipeline.database.DOTENV", dotenv)
        want = DOTENV_URL
    else:
        monkeypatch.setenv("DATABASE_URL", ENV_URL)
        argv += ["--database-url", FLAG_URL]
        want = FLAG_URL
    read_from: list[str] = []

    def _state(url):
        read_from.append(url)
        return _db_state()

    monkeypatch.setattr(cd, "state_from_db", _state)
    monkeypatch.setattr(psycopg, "connect", lambda *a, **k: _FakeConn())
    monkeypatch.setattr(cd, "expected_review_ids", lambda conn: {})
    monkeypatch.setattr(cd, "standing_approvals_on_wrong", lambda conn: 0)
    monkeypatch.setattr(cd, "refused_wrong_counts", lambda conn: None)
    capsys.readouterr()
    code = cd.main(argv)
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert read_from and set(read_from) == {want}, \
        f"{source}: status must read the drafts from {want} (AC-11-104 (1)); state_from_db got {read_from}\n{text}"
    assert STATUS not in text, f"{source}: `database_required` although a database URL is configured\n{text}"
    assert "expected review ids:" in text, text
    assert code == 0, text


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


def _gate_notes(staging: Path) -> dict:
    """The composition gate's notes as the run report (dq_report.json) holds them."""
    rep = json.loads((staging / "dq_report.json").read_text(encoding="utf-8"))
    gates = [s for s in rep["steps"] if s.get("step") == "composition_draft_gate"]
    assert len(gates) == 1, [s.get("step") for s in rep["steps"]]
    return gates[0]["notes"]


def _assert_staged_without_approvals(staging: Path, status: str = STATUS) -> None:
    """AC-11-104 (a), (c): 0 approval rows staged, the verdict rows of both files and the sheet staged; the run
    report holds the gate's status (`database_required`, or `draft_not_built` in the (f) carve-out)."""
    assert _staged(staging, "composition_draft_approvals.csv") == []
    got = {(r["dish_id"], r["draft_sha256"], r["verdict"], r["review_file"])
           for r in _staged(staging, "composition_owner_reviews.csv")}
    assert got == ALL_VERDICTS, sorted(got ^ ALL_VERDICTS)
    assert _gate_notes(staging).get("status") == status, f"run report: gate status is not {status}"


def not_built_line(notes: dict, *names: str) -> str | None:
    """AC-11-104 (f): the carve-out's line in the gate's notes: a sentence (not the bare name) naming every one of
    `names` (the relation, and the column for 42703); None when there is none."""
    for v in notes.values():
        if isinstance(v, str) and all(n in v for n in names) and v.strip() not in names:
            return v
    return None


def assert_not_built_reported(notes: dict, report_notes: dict, printed: str, *names: str) -> None:
    """AC-11-104 (f): status `draft_not_built`, and one line naming `names` in the notes, the run report and the
    printed output (the same line)."""
    assert notes.get("status") == NOT_BUILT, f"status is not {NOT_BUILT}: {notes}"
    line = not_built_line(notes, *names)
    assert line, f"no line naming {names} in the gate's notes: {notes}"
    assert line in printed, f"the line naming {names} is not printed: {line!r}\n{printed[-3000:]}"
    assert not_built_line(report_notes, *names) == line, f"the run report lacks the line naming {names}"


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


DB_DOWN_STOP_ERRORS = {
    "draft_model_missing_42P01": lambda: psycopg.errors.UndefinedTable(DRAFT_MODEL_MISSING),
    "draft_model_column_missing_42703": lambda: psycopg.errors.UndefinedColumn(
        "column d.flavour_grammar_relabel does not exist"),
}


@pytest.mark.parametrize("error", sorted(DB_DOWN_STOP_ERRORS))
def test_f_stage_with_the_host_down_stops_even_on_a_missing_draft_model(monkeypatch, tmp_path, capsys, error):
    """AC-11-104 (f) fails closed (#420 review item 6 (ii)): the carve-out holds only while the expected-id connection
    works. A draft read naming a missing draft model (42P01) or a missing column (42703) while every connection fails
    is a database fault: `stage` prints the `database_required` line and exits non-zero, still staging 0 approval
    rows and the verdict rows."""
    _without_db_state(monkeypatch, "db_down", state_error=DB_DOWN_STOP_ERRORS[error]())
    capsys.readouterr()
    code, staging = _stage(monkeypatch, tmp_path, FAKE_URL)
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert code != 0, f"db_down/{error}: stage must exit non-zero (AC-11-104 (f))\n{text[-3000:]}"
    assert any(_is_required_line(ln) for ln in text.splitlines()), f"no `database_required` line:\n{text[-3000:]}"
    _assert_staged_without_approvals(staging)


def test_f_gate_with_the_host_down_and_a_missing_draft_model_is_database_required(monkeypatch, tmp_path):
    """AC-11-104 (b), (f): a missing draft model with every connection failing is not the carve-out: status
    `database_required`, no approval row, the verdict rows returned."""
    d = _folder(tmp_path)
    url = _without_db_state(monkeypatch, "db_down", state_error=psycopg.errors.UndefinedTable(DRAFT_MODEL_MISSING))
    approvals, verdicts, _, step = cd.gate_all(d, url)
    assert approvals == []
    assert step.notes.get("status") == STATUS, step.notes
    assert _verdict_keys(verdicts) == ALL_VERDICTS


def test_f_gate_with_a_missing_draft_model_reports_draft_not_built(monkeypatch, tmp_path):
    """AC-11-104 (f) carve-out, reported: an undefined-table error (42P01) naming a draft model with the host up gives
    status `draft_not_built` (not `database_required`), no approval row of either kind, the verdict rows returned as
    (c) says, and a line in the notes naming the relation."""
    d = _folder(tmp_path)
    url = _without_db_state(monkeypatch, "db_up", state_error=psycopg.errors.UndefinedTable(DRAFT_MODEL_MISSING))
    approvals, verdicts, _, step = cd.gate_all(d, url)
    assert approvals == [], [(r["dish_id"], r["approval_kind"]) for r in approvals]
    assert step.notes.get("status") == NOT_BUILT, step.notes
    assert not_built_line(step.notes, DRAFT_MODEL), f"no line naming {DRAFT_MODEL} in the notes: {step.notes}"
    assert _verdict_keys(verdicts) == ALL_VERDICTS


def test_f_stage_with_a_url_goes_on_when_the_draft_model_does_not_exist(monkeypatch, tmp_path, capsys):
    """AC-11-104 (f) carve-out: an undefined-table error (42P01) naming a draft model (a fresh database before its
    first `dbt build`) keeps exit 0, with 0 approval rows and the verdict rows staged. It is reported, never
    swallowed: status `draft_not_built`, and one line naming the relation in the notes, the run report and the
    printed output."""
    _without_db_state(monkeypatch, "db_up", state_error=psycopg.errors.UndefinedTable(DRAFT_MODEL_MISSING))
    capsys.readouterr()
    code, staging = _stage(monkeypatch, tmp_path, FAKE_URL)
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert code == 0, text[-3000:]
    _assert_staged_without_approvals(staging, status=NOT_BUILT)
    notes = _gate_notes(staging)
    assert_not_built_reported(notes, notes, text, DRAFT_MODEL)


def _all(monkeypatch, tmp_path, capsys, way: str, state_error: Exception) -> tuple[int, list[str], str]:
    """`flavor-pipeline all --skip-fetch --offline --database-url FAKE_URL` on the AC-11-104 folder with every
    database step replaced by a recorder; returns (exit code, the steps called in order, printed output)."""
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
    _without_db_state(monkeypatch, way, state_error=state_error)
    ext = _stage_ext(tmp_path)
    _folder(ext)
    capsys.readouterr()
    code = cli.main(["all", "--skip-fetch", "--offline", "--external-dir", str(ext), "--staging-dir",
                     str(tmp_path / "staging"), "--database-url", FAKE_URL])
    out = capsys.readouterr()
    return code, calls, out.out + "\n" + out.err


DB_STEPS = ("migrate", "load", "dbt build", "publish")


@pytest.mark.parametrize("way", ["db_up", "db_down"])
def test_f_all_with_a_url_stops_before_the_database_steps(monkeypatch, tmp_path, capsys, way):
    """AC-11-104 (f): `flavor-pipeline all` with a failed draft read (dropped connection), with the host up or down
    (#420 review item 6 (iv)), exits non-zero and never calls migrate, load, `dbt build` or publish."""
    code, calls, text = _all(monkeypatch, tmp_path, capsys, way, STOP_ERRORS["dropped_connection"]())
    assert code != 0, f"{way}: all must exit non-zero (AC-11-104 (f))\n{text[-3000:]}"
    assert not set(DB_STEPS) & set(calls), f"{way}: database steps ran: {calls}"
    assert any(_is_required_line(ln) for ln in text.splitlines()), f"no `database_required` line:\n{text[-3000:]}"


def test_f_all_on_a_fresh_database_goes_on_to_migrate(monkeypatch, tmp_path, capsys):
    """AC-11-104 (f) carve-out, Unchanged with the database (#420 review item 6 (iii)): `all` on a fresh database (the
    draft read names a missing draft model, 42P01, with the host up) approves nothing in its stage step and goes on:
    migrate, load, `dbt build` and publish run in that order and the run exits 0; the stage step reports
    `draft_not_built` with a line naming the relation."""
    code, calls, text = _all(monkeypatch, tmp_path, capsys, "db_up",
                             psycopg.errors.UndefinedTable(DRAFT_MODEL_MISSING))
    assert code == 0, f"all must go on past the carve-out (AC-11-104 (f))\n{calls}\n{text[-3000:]}"
    ran = [c for c in calls if c in DB_STEPS]
    assert ran == list(DB_STEPS), f"database steps after the carve-out: {calls}"
    notes = _gate_notes(tmp_path / "staging")
    assert_not_built_reported(notes, notes, text, DRAFT_MODEL)
    assert _staged(tmp_path / "staging", "composition_draft_approvals.csv") == []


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
