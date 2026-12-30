"""#264 review-fix round (review-correctness round 3): the gate without a database server (AC-11-56 [safety]).

The current state of the pending drafts is injected by replacing `composition_draft.state_from_db`, so the gate takes
its database path (`database_url` set) and runs in milliseconds. The sheet and `drafts.csv` (the snapshot of the
drafts the `sheet` command saw) are written by hand into a temporary draft folder.

- AC-11-56 Fail ("a changed draft -> the sheet-wide pass fails and no dish switches through it"): a pending dish not
  on the sheet whose draft changed after the sheet was written (current hash != its drafts.csv hash) gets no `sheet`
  approval; dishes whose current hash equals the drafts.csv hash are approved on that hash; the label-composition
  re-check on the current drafts is kept (coordinator brief, 2026-12-27).
- AC-11-56 Sheet 1 / Verdict: only sampled rows that are still in the unflagged pool count as sampled; a sheet 1 whose
  sampled rows are all flagged by the re-check does not pass the unflagged group.
- AC-11-56 Owner review: a review file that is not UTF-8, or a machine without a git binary, is refused (no row from
  it, a message, no traceback); the `status` command prints the refusal and exits non-zero.

Synthetic data only.
"""

import csv
from pathlib import Path

import pytest
from conftest import block_database_url

from flavor_pipeline import composition_draft as cd

LV = "relabel-v2.4"
OLD, NEW = "a" * 64, "b" * 64
N_DISHES = 24  # 10 sampled on the sheet, 14 not on it
CHANGED = "X-12/ref"  # not on the sheet; its draft changes after the sheet was written


def _ids() -> list[str]:
    return [f"X-{i:02d}/ref" for i in range(N_DISHES)]


def _dish(dish_id: str, h: str = OLD) -> dict:
    return {"dish_id": dish_id, "label_version": LV, "draft_sha256": h, "is_structure_known": True,
            "country_ok": True, "country_code": "CN", "country_source": "", "is_common": False, "region": "China",
            "pop_global": 0.1}


def _write(d: Path, sheet_ids: list[str], snapshot: dict[str, str], verdict: str = "ok") -> Path:
    """The sheet (rows for sheet_ids, marked `verdict`, hashes from the snapshot) and drafts.csv (the snapshot)."""
    d.mkdir(parents=True, exist_ok=True)
    with (d / cd.DRAFTS_FILE).open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cd.DRAFTS_COLUMNS, lineterminator="\n")
        w.writeheader()
        for i, h in snapshot.items():
            w.writerow({"dish_id": i, "label_version": LV, "draft_sha256": h, "is_structure_known": "True",
                        "country_code": "CN", "country_source": "", "is_common": "False", "flagged": "False",
                        "owner_approved": "False", "required": "False"})
    with (d / cd.SHEET_FILE).open("w", newline="", encoding="utf-8") as f:
        f.write("# Spot check of the draft composition (synthetic test sheet).\n")
        w = csv.DictWriter(f, fieldnames=cd.SHEET_COLUMNS, extrasaction="ignore", lineterminator="\n")
        w.writeheader()
        for i in sheet_ids:
            w.writerow({"dish_id": i, "picked_as": cd.GROUP_SAMPLE, "canonical_name": f"Fixture {i}",
                        "draft_sha256": snapshot[i], "verdict": verdict})
    return d


def _gate_with(monkeypatch, d: Path, current: list[dict], flagged: dict[str, list[str]] | None = None):
    st = cd.State([dict(x) for x in current], dict(flagged or {}))
    monkeypatch.setattr(cd, "state_from_db", lambda url: st)
    return cd.gate(d, database_url="postgresql://fixture.invalid/none")


def _sheet_rows(rows):
    return [r for r in rows if r.get("approval_kind", cd.KIND_SHEET) == cd.KIND_SHEET]


def _kinds(rows) -> dict[str, tuple[str, str]]:
    """dish_id -> (approval_kind, draft_sha256); one row per dish and review (key (dish_id, review_id))."""
    out: dict[str, tuple[str, str]] = {}
    for r in rows:
        assert r["dish_id"] not in out, f"two approval rows for {r['dish_id']} from one sheet"
        out[r["dish_id"]] = (r.get("approval_kind", cd.KIND_SHEET), r["draft_sha256"])
    return out


# ------------------------------------------------------------------ 1. a draft changed after the sheet was written


def test_a_draft_changed_after_the_sheet_gets_no_sheet_approval(monkeypatch, tmp_path):
    """AC-11-56 Fail: the sheet was written when X-12 had hash OLD (drafts.csv); a corrected relabel then changed its
    draft to NEW. X-12 is not on the sheet, so no sheet ever covered NEW: it gets no `sheet` approval, on any hash."""
    ids = _ids()
    d = _write(tmp_path / cd.DRAFT_DIR, ids[:10], {i: OLD for i in ids})
    current = [_dish(i, NEW if i == CHANGED else OLD) for i in ids]
    rows, _ = _gate_with(monkeypatch, d, current)
    got = {r["dish_id"]: r["draft_sha256"] for r in _sheet_rows(rows)}
    assert CHANGED not in got, f"{CHANGED} approved through the sheet on {got.get(CHANGED, '')[:8]}..."
    assert NEW not in got.values()


def test_unchanged_drafts_are_still_approved_on_their_snapshot_hash(monkeypatch, tmp_path):
    """AC-11-56 Switch (coordinator brief 2026-12-27): every other unflagged pending dish, whose current hash equals
    its drafts.csv hash, still gets one `sheet` row on exactly that hash."""
    ids = _ids()
    d = _write(tmp_path / cd.DRAFT_DIR, ids[:10], {i: OLD for i in ids})
    current = [_dish(i, NEW if i == CHANGED else OLD) for i in ids]
    rows, _ = _gate_with(monkeypatch, d, current)
    # AC-11-56 Switch (e68c730): an `ok` sample row on a passing sheet qualifies for both kinds under the same key
    # (dish_id, review_id) and is written once, as `owner_review`; the dishes not on the sheet get `sheet` rows
    expected = {i: (cd.KIND_OWNER if i in ids[:10] else cd.KIND_SHEET, OLD) for i in ids if i != CHANGED}
    assert _kinds(rows) == expected


def test_a_dish_missing_from_the_snapshot_gets_no_sheet_approval(monkeypatch, tmp_path):
    """AC-11-56 Fail: a pending dish that appeared after the sheet was written (not in drafts.csv) was never covered by
    the sheet: no `sheet` row."""
    ids = _ids()
    d = _write(tmp_path / cd.DRAFT_DIR, ids[:10], {i: OLD for i in ids if i != CHANGED})
    rows, _ = _gate_with(monkeypatch, d, [_dish(i) for i in ids])
    assert CHANGED not in {r["dish_id"] for r in _sheet_rows(rows)}


def test_the_flag_recheck_on_the_current_drafts_is_kept(monkeypatch, tmp_path):
    """AC-11-56 Switch: a dish flagged by the re-check on the current drafts gets no `sheet` row even though its hash
    equals the drafts.csv hash (it was unflagged when the sheet was written)."""
    ids = _ids()
    late = "X-15/ref"
    d = _write(tmp_path / cd.DRAFT_DIR, ids[:10], {i: OLD for i in ids})
    rows, _ = _gate_with(monkeypatch, d, [_dish(i) for i in ids], flagged={late: ["peanut"]})
    got = {r["dish_id"] for r in _sheet_rows(rows)}
    assert late not in got and late not in _kinds(rows)
    # the 10 sampled `ok` rows are written as `owner_review` (same key, AC-11-56 Switch, e68c730)
    assert got == set(ids) - {late} - set(ids[:10])
    assert {i for i, (k, _) in _kinds(rows).items() if k == cd.KIND_OWNER} == set(ids[:10])


# ------------------------------------------------------------------ 2. sheet 1: only unflagged sampled rows count


def test_sheet_1_with_every_sampled_row_flagged_since_does_not_pass(monkeypatch, tmp_path):
    """AC-11-56 Sheet 1 / Verdict: the sheet-wide pass needs SAMPLE_SIZE sampled rows from the unflagged pool. When the
    re-check now flags all 10 sampled rows (e.g. after a lexicon edit, which changes no hash), zero unflagged rows
    were checked: the unflagged group gets no `sheet` row."""
    ids = _ids()
    d = _write(tmp_path / cd.DRAFT_DIR, ids[:10], {i: OLD for i in ids})
    rows, step = _gate_with(monkeypatch, d, [_dish(i) for i in ids], flagged={i: ["peanut"] for i in ids[:10]})
    assert _sheet_rows(rows) == [], step.notes
    assert step.notes.get("status") != "approved", step.notes


def test_sheet_1_with_one_sampled_row_flagged_since_counts_9_sampled_and_does_not_pass(monkeypatch, tmp_path):
    """AC-11-56 Pass ("at least the rows required"): with one of the 10 sampled rows now flagged, only 9 sampled rows
    of the unflagged pool were checked while the pool holds more than 10 dishes: no `sheet` row."""
    ids = _ids()
    d = _write(tmp_path / cd.DRAFT_DIR, ids[:10], {i: OLD for i in ids})
    rows, step = _gate_with(monkeypatch, d, [_dish(i) for i in ids], flagged={ids[0]: ["peanut"]})
    assert _sheet_rows(rows) == [], step.notes
    if "sampled_rows" in step.notes:
        assert step.notes["sampled_rows"] == cd.SAMPLE_SIZE - 1, step.notes


# ------------------------------------------------------------------ 3. review file refusals without a traceback


def _review(d: Path, data: bytes) -> Path:
    p = d / cd.REVIEW_FILE
    p.write_bytes(data)
    return p


def _review_bytes(dish_id: str, h: str) -> bytes:
    return f"dish_id,draft_sha256,verdict,note\n{dish_id},{h},ok,fine\n".encode()


def _owner_rows(rows):
    return [r for r in rows if r.get("approval_kind") == cd.KIND_OWNER]


def _notes_text(step) -> str:
    return repr(step.notes).lower()


def test_a_review_file_that_is_not_utf8_is_refused_without_a_traceback(monkeypatch, tmp_path):
    """AC-11-56 Owner review: the gate refuses a file it cannot read as UTF-8 (here a Latin-1 note) and says why; it
    raises nothing and writes no row from the file."""
    ids = _ids()
    d = _write(tmp_path / cd.DRAFT_DIR, ids[:10], {i: OLD for i in ids}, verdict="")
    _review(d, b"dish_id,draft_sha256,verdict,note\n" + f"{ids[11]},{OLD},ok,".encode() + b"caf\xe9\n")
    rows, step = _gate_with(monkeypatch, d, [_dish(i) for i in ids])
    assert _owner_rows(rows) == []
    assert rows == []
    assert "refus" in _notes_text(step), step.notes


def test_a_review_file_is_refused_when_git_is_missing(monkeypatch, tmp_path):
    """AC-11-56 Owner review: the gate cannot tell whether git ignores the path without a git binary, so it refuses
    the file (fail closed) with a message instead of raising; no row from it."""
    ids = _ids()
    d = _write(tmp_path / cd.DRAFT_DIR, ids[:10], {i: OLD for i in ids}, verdict="")
    _review(d, _review_bytes(ids[11], OLD))
    empty = tmp_path / "no_git_here"
    empty.mkdir()
    monkeypatch.setenv("PATH", str(empty))
    monkeypatch.setattr(cd.shutil, "which", lambda *a, **k: None)
    rows, step = _gate_with(monkeypatch, d, [_dish(i) for i in ids])
    assert _owner_rows(rows) == []
    assert "refus" in _notes_text(step), step.notes


@pytest.mark.parametrize("case", ["not_utf8", "no_git"])
def test_status_command_prints_the_refusal_and_exits_non_zero(monkeypatch, tmp_path, capsys, case):
    """AC-11-56 Owner review (coordinator brief 2026-12-27): `python -m flavor_pipeline.composition_draft status` with
    a review file it refuses prints the refusal and exits non-zero, without a traceback."""
    ids = _ids()
    d = _write(tmp_path / "external" / cd.DRAFT_DIR, ids[:10], {i: OLD for i in ids}, verdict="")
    if case == "not_utf8":
        _review(d, b"dish_id,draft_sha256,verdict,note\n" + f"{ids[11]},{OLD},ok,".encode() + b"caf\xe9\n")
    else:
        _review(d, _review_bytes(ids[11], OLD))
        empty = tmp_path / "no_git_here"
        empty.mkdir()
        monkeypatch.setenv("PATH", str(empty))
        monkeypatch.setattr(cd.shutil, "which", lambda *a, **k: None)
    block_database_url(monkeypatch, tmp_path)  # #420: `status` reads DATABASE_URL and .env (AC-11-104 (1))
    try:
        code = cd.main(["status", "--external-dir", str(tmp_path / "external")])
    except SystemExit as e:  # argparse-style exits are fine; any other exception is a traceback
        code = e.code
    out = capsys.readouterr()
    assert code not in (0, None), f"exit code {code!r}"
    assert "refus" in (out.out + out.err).lower(), out
    assert "Traceback" not in out.out + out.err

