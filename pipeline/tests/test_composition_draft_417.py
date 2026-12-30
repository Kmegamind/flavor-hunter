"""#417: the composition gate without the database state fails closed (AC-11-104 [safety]).

When the gate decides from `drafts.csv` instead of the database, either because (1) no database URL is configured
or (2) the read of the current drafts (`composition_draft.state_from_db`) raises a `psycopg` error
(`database_unavailable`), then it cannot see the `wrong` verdicts recorded in the database nor the approvals that
AC-11-67 Later wrong voids, yet its rows are loaded by the next `load`. So, with a sheet or a review file in the folder:

- (a) no `sheet` approval row at all; with a current sheet and no refused file the status is
  `sheet_wide_needs_database` and the notes say the sheet-wide pass needs the database;
- (b) no per-dish `owner_review` row for a dish with a `wrong` on ANY hash in any review file (a refused file's
  scannable `wrong` rows count, AC-11-83), counted under `blocked_by_wrong`;
- (c) every other per-dish `ok` still approves; verdict rows and refused-wrong rows are still returned.

Control: with the database (`state_from_db` returns the same dishes, `from_database=True`) nothing changes.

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
STATUS = "sheet_wide_needs_database"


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


def _write_review(d: Path, name: str, rows: list[tuple[str, str, str]]) -> Path:
    """A review file of (dish_id, draft_sha256, verdict) rows."""
    p = d / name
    with p.open("w", newline="", encoding="utf-8") as f:
        f.write("# Owner review (invented test file).\n")
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["dish_id", "picked_as", "draft_sha256", "verdict", "note"])
        for dish_id, h, verdict in rows:
            w.writerow([dish_id, cd.GROUP_SAMPLE, h, verdict, ""])
    return p


def _folder(tmp_path: Path, file_1_rows: list[tuple[str, str, str]] | None = None) -> Path:
    """drafts.csv (with removed_by_rule) of 24 unflagged pending dishes, a fully `ok` sheet that would pass the
    sheet-wide pass, file 1 (`wrong` on D's H0) and file 2 (`ok` on D's current H1)."""
    d = tmp_path / cd.DRAFT_DIR
    d.mkdir(parents=True, exist_ok=True)
    with (d / cd.DRAFTS_FILE).open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cd.DRAFTS_COLUMNS, lineterminator="\n")
        w.writeheader()
        for i in IDS:
            w.writerow({"dish_id": i, "label_version": LV, "draft_sha256": _current(i), "is_structure_known": "True",
                        "country_code": "CN", "country_source": "", "is_common": "False", "flagged": "False",
                        cd.REMOVED_COLUMN: "", "owner_approved": "False", "required": "False"})
    with (d / cd.SHEET_FILE).open("w", newline="", encoding="utf-8") as f:
        f.write("# Spot check of the draft composition (synthetic test sheet).\n")
        w = csv.DictWriter(f, fieldnames=cd.SHEET_COLUMNS, extrasaction="ignore", lineterminator="\n")
        w.writeheader()
        for i in SHEET_IDS:
            w.writerow({"dish_id": i, "picked_as": cd.GROUP_SAMPLE, "canonical_name": f"Fixture {i}",
                        "draft_sha256": _current(i), "verdict": "ok"})
    _write_review(d, REVIEW_1, file_1_rows if file_1_rows is not None else [(D, H0, "wrong")])
    _write_review(d, REVIEW_2, [(D, H1, "ok")])
    return d


def _sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


class _FakeConn:
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _raise_state(url):
    raise psycopg.errors.UndefinedTable('relation "intermediate.int_composition_draft" does not exist')


def _run_without_db_state(monkeypatch, d: Path, case: str):
    """Gate the folder without the database state: case `no_url` (1), or (2) `state_from_db` raising a psycopg error
    while the expected-id connection works (`db_up`, a fresh database before `dbt build`) or fails too (`db_down`)."""
    if case == "no_url":
        def _no_call(url):
            raise AssertionError("state_from_db called without a database URL")
        monkeypatch.setattr(cd, "state_from_db", _no_call)
        return cd.gate_all(d, None)
    monkeypatch.setattr(cd, "state_from_db", _raise_state)
    if case == "db_up":
        monkeypatch.setattr(psycopg, "connect", lambda *a, **k: _FakeConn())
        monkeypatch.setattr(cd, "expected_review_ids", lambda conn: {})
    else:
        def _down(*a, **k):
            raise psycopg.OperationalError("connection refused (fixture)")
        monkeypatch.setattr(psycopg, "connect", _down)
    return cd.gate_all(d, FAKE_URL)


def _run_with_db(monkeypatch, d: Path):
    monkeypatch.setattr(cd, "state_from_db", lambda url: _db_state())
    return cd.gate_all(d, FAKE_URL)


def _kind(rows, kind: str) -> list[dict]:
    return [r for r in rows if r.get("approval_kind") == kind]


CASES = ["no_url", "db_up", "db_down"]


# ------------------------------------------------------------------ (a) no `sheet` row without the database state


@pytest.mark.parametrize("case", CASES)
def test_no_sheet_rows_and_status_sheet_wide_needs_database(monkeypatch, tmp_path, case):
    """AC-11-104 (a): without the database state, a current sheet that would pass writes no `sheet` row for any dish
    (none for D), and the status is `sheet_wide_needs_database`."""
    d = _folder(tmp_path)
    approvals, _, _, step = _run_without_db_state(monkeypatch, d, case)
    sheet_rows = _kind(approvals, cd.KIND_SHEET)
    assert sheet_rows == [], f"sheet rows without the database state: {sorted(r['dish_id'] for r in sheet_rows)}"
    assert step.notes.get("status") == STATUS, step.notes


@pytest.mark.parametrize("case", CASES)
def test_notes_say_the_sheet_wide_pass_needs_the_database(monkeypatch, tmp_path, case):
    """AC-11-104 (a): the gate's notes say that the sheet-wide pass needs the database."""
    d = _folder(tmp_path)
    _, _, _, step = _run_without_db_state(monkeypatch, d, case)
    texts = [v for v in step.notes.values() if isinstance(v, str)]
    assert any("sheet-wide" in t.lower() and "database" in t.lower() for t in texts), step.notes


# ------------------------------------------------------------------ (b) a `wrong` on any hash blocks D


@pytest.mark.parametrize("case", CASES)
def test_dish_with_a_wrong_on_an_old_hash_gets_no_owner_review_row(monkeypatch, tmp_path, case):
    """AC-11-104 (b): D has `wrong` on H0 in file 1 and `ok` on its current H1 in file 2; without the database state
    D gets no approval row at all, and file 2 counts the row under `blocked_by_wrong`."""
    d = _folder(tmp_path)
    approvals, _, _, step = _run_without_db_state(monkeypatch, d, case)
    assert D not in {r["dish_id"] for r in approvals}, [r for r in approvals if r["dish_id"] == D]
    counts = step.notes["review_files"][REVIEW_2]
    assert counts["blocked_by_wrong"] == 1 and counts["approved"] == 0, counts


@pytest.mark.parametrize("case", CASES)
def test_a_refused_files_scannable_wrong_on_an_old_hash_blocks_too(monkeypatch, tmp_path, case):
    """AC-11-104 (b) with AC-11-83: file 1 is refused (a verdict that is not `ok` or `wrong`) but its `wrong` row on
    D's H0 is scannable; without the database state D gets no row, the status stays `review_file_refused`, no
    `sheet` row is written and the refused-wrong row is still returned (c)."""
    d = _folder(tmp_path, [(D, H0, "wrong"), (IDS[21], H0, "fine")])
    approvals, _, refused_rows, step = _run_without_db_state(monkeypatch, d, case)
    assert D not in {r["dish_id"] for r in approvals}, [r for r in approvals if r["dish_id"] == D]
    assert _kind(approvals, cd.KIND_SHEET) == []
    assert step.notes.get("status") == cd.REVIEW_FILE_REFUSED, step.notes
    assert any(r["dish_id"] == D and r["review_file"] == REVIEW_1 for r in refused_rows), refused_rows


# ------------------------------------------------------------------ (c) other per-dish oks and the verdicts stay


@pytest.mark.parametrize("case", CASES)
def test_other_per_dish_oks_still_approve_and_verdicts_are_returned(monkeypatch, tmp_path, case):
    """AC-11-104 (c): the sheet's `ok` rows on unchanged drafts still give one `owner_review` row each (review id =
    the sheet's sha256), and the verdict rows of both files and the sheet are returned. A guard against blocking
    too much: it passes before the fix too; D's own row is the subject of (b)."""
    d = _folder(tmp_path)
    approvals, verdicts, _, step = _run_without_db_state(monkeypatch, d, case)
    own = [r for r in _kind(approvals, cd.KIND_OWNER) if r["dish_id"] != D]
    sheet_sha = _sha(d / cd.SHEET_FILE)
    assert sorted((r["dish_id"], r["draft_sha256"], r["review_id"]) for r in own) == sorted(
        (i, H0, sheet_sha) for i in SHEET_IDS), json.dumps(step.notes, default=str)
    got = {(v["dish_id"], v["draft_sha256"], v["verdict"], v["review_file"]) for v in verdicts}
    want = {(D, H0, "wrong", REVIEW_1), (D, H1, "ok", REVIEW_2)} | {(i, H0, "ok", cd.SHEET_FILE) for i in SHEET_IDS}
    assert got == want


# ------------------------------------------------------------------ control: with the database, nothing changes


def test_control_with_the_database_the_sheet_and_d_are_approved_as_before(monkeypatch, tmp_path):
    """AC-11-104 Unchanged with the database (AC-11-102 control 2): the dishes not on the sheet get their `sheet`
    rows (D included: no `wrong` on its current H1) and D gets its `owner_review` row from file 2; status `approved`."""
    d = _folder(tmp_path)
    approvals, _, _, step = _run_with_db(monkeypatch, d)
    assert step.notes.get("status") == "approved", step.notes
    sheet_rows = _kind(approvals, cd.KIND_SHEET)
    assert {r["dish_id"] for r in sheet_rows} == set(NOT_ON_SHEET), step.notes
    own_d = [(r["draft_sha256"], r["review_id"]) for r in _kind(approvals, cd.KIND_OWNER) if r["dish_id"] == D]
    assert own_d == [(H1, _sha(d / REVIEW_2))]
