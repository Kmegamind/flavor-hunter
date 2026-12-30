"""#355: per-dish approval over every review file, the failed sheet-wide pass and the next sheet (AC-11-56 [safety]).

The gate and the `sheet` command run without a database server: the current state of the pending drafts is injected
by replacing `composition_draft.state_from_db` (as in test_composition_draft_gate_snapshot.py), and the review files
and the marked sheet are written by hand into a temporary draft folder (outside git).

- Owner review (the one per-dish rule): the gate reads every `spot_check_composition_owner_reviewed_*.csv` in the
  draft folder plus the marked current sheet; every `ok` row on the dish's current hash approves that dish
  (`owner_review`), whatever its `picked_as` group and whether or not its sheet's sheet-wide pass passes; a `wrong`
  on the same hash in any review file blocks it; a changed hash never approves; counts are given per file.
- Fail: a sheet with a `wrong` row writes no `sheet` row, so an unflagged pending dish the owner did not see does not
  switch; it cancels no per-dish approval.
- Next sheet: only dishes without a matching approval; (1) commons, (2) a fresh sample from unflagged non-common
  dishes, (3) `changed_draft`, `wrong_fixed` (whatever the hash), `flagged`; the opening lines count each group, the
  dishes approved by the review files and the flagged dishes.

Synthetic data only.
"""

import csv
import hashlib
import json
import re
from pathlib import Path

from flavor_pipeline import composition_draft as cd

LV = "relabel-v2.4"
OLD, NEW = "a" * 64, "b" * 64
N_DISHES = 40
REVIEW_A = "spot_check_composition_owner_reviewed_2026-12-27.csv"
REVIEW_B = "spot_check_composition_owner_reviewed_2026-12-27b.csv"
FAKE_URL = "postgresql://fixture.invalid/none"


def _ids() -> list[str]:
    return [f"X-{i:02d}/ref" for i in range(N_DISHES)]


def _dish(dish_id: str, h: str = OLD, common: bool = False, region: str = "China") -> dict:
    return {"dish_id": dish_id, "concept_id": dish_id.split("/")[0], "canonical_name": f"Fixture {dish_id}",
            "variant_label": "", "version_note": "", "label_version": LV, "draft_sha256": h,
            "is_structure_known": True, "country_ok": True, "country_code": "CN", "country_source": "",
            "is_common": common, "is_common_version": common, "region": region, "meal_role": "main",
            "pop_global": 0.1}


def _state(current: list[dict], flagged: dict[str, list[str]] | None = None) -> cd.State:
    return cd.State([dict(x) for x in current], dict(flagged or {}))


def _patch(monkeypatch, st: cd.State) -> None:
    monkeypatch.setattr(cd, "state_from_db", lambda url: st)


def _write_review(d: Path, name: str, rows: list[tuple[str, str, str]], picked_as: str = "sample") -> Path:
    """A review file: (dish_id, draft_sha256, verdict) rows, a comment line and extra columns."""
    d.mkdir(parents=True, exist_ok=True)
    p = d / name
    with p.open("w", newline="", encoding="utf-8") as f:
        f.write("# Owner review (invented test file).\n")
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["dish_id", "picked_as", "draft_sha256", "verdict", "note"])
        for dish_id, h, verdict in rows:
            w.writerow([dish_id, picked_as, h, verdict, ""])
    return p


def _write_sheet(d: Path, rows: list[tuple[str, str, str, str]], snapshot: dict[str, str]) -> Path:
    """The marked current sheet: (dish_id, picked_as, draft_sha256, verdict) rows, and drafts.csv (the snapshot)."""
    d.mkdir(parents=True, exist_ok=True)
    with (d / cd.DRAFTS_FILE).open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cd.DRAFTS_COLUMNS, lineterminator="\n")
        w.writeheader()
        for i, h in snapshot.items():
            w.writerow({"dish_id": i, "label_version": LV, "draft_sha256": h, "is_structure_known": "True",
                        "country_code": "CN", "country_source": "", "is_common": "False", "flagged": "False",
                        "owner_approved": "False", "required": "False"})
    p = d / cd.SHEET_FILE
    with p.open("w", newline="", encoding="utf-8") as f:
        f.write("# Spot check of the draft composition (synthetic test sheet).\n")
        w = csv.DictWriter(f, fieldnames=cd.SHEET_COLUMNS, extrasaction="ignore", lineterminator="\n")
        w.writeheader()
        for dish_id, picked, h, verdict in rows:
            w.writerow({"dish_id": dish_id, "picked_as": picked, "canonical_name": f"Fixture {dish_id}",
                        "draft_sha256": h, "verdict": verdict})
    return p


def _gate(monkeypatch, d: Path, st: cd.State):
    _patch(monkeypatch, st)
    return cd.gate(d, database_url=FAKE_URL)


def _owner(rows) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    for r in rows:
        if r.get("approval_kind") == cd.KIND_OWNER:
            out.setdefault(r["dish_id"], []).append(r)
    return out


def _sheet(rows) -> list[dict]:
    return [r for r in rows if r.get("approval_kind", cd.KIND_SHEET) == cd.KIND_SHEET]


def _sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


# ------------------------------------------------------------------ a failed sheet keeps its per-dish oks


def test_ok_sample_row_on_a_failing_sheet_is_approved_per_dish(monkeypatch, tmp_path):
    """AC-11-56 Owner review / Fail (#355): on a sheet with one `wrong` row, every `ok` `sample` row on an unchanged
    hash gets one `owner_review` approval (review id = the sheet's sha256); the `wrong` row gets nothing; no `sheet`
    row is written; an unflagged pending dish the owner did not see gets no row at all."""
    ids = _ids()
    d = tmp_path / cd.DRAFT_DIR
    sheet_ids = ids[:10]
    sheet = _write_sheet(d, [(i, cd.GROUP_SAMPLE, OLD, "wrong" if i == ids[0] else "ok") for i in sheet_ids],
                         {i: OLD for i in ids})
    rows, step = _gate(monkeypatch, d, _state([_dish(i) for i in ids]))
    own = _owner(rows)
    assert set(own) == set(sheet_ids[1:]), step.notes
    for i in sheet_ids[1:]:
        assert [(r["draft_sha256"], r["review_id"]) for r in own[i]] == [(OLD, _sha(sheet))]
    assert _sheet(rows) == [], "a wrong row fails the sheet-wide pass"
    assert not {r["dish_id"] for r in rows} & set(ids[10:]), "an unseen unflagged dish switched on a failed sheet"
    assert ids[0] not in {r["dish_id"] for r in rows}


def test_ok_sample_row_on_a_changed_hash_is_not_approved(monkeypatch, tmp_path):
    """AC-11-56 Owner review: an `ok` row whose hash differs from the current draft never approves (the draft changed
    since the review), on a failing sheet as anywhere."""
    ids = _ids()
    d = tmp_path / cd.DRAFT_DIR
    _write_sheet(d, [(i, cd.GROUP_SAMPLE, OLD, "wrong" if i == ids[0] else "ok") for i in ids[:10]],
                 {i: OLD for i in ids})
    current = [_dish(i, NEW if i == ids[1] else OLD) for i in ids]
    rows, _ = _gate(monkeypatch, d, _state(current))
    assert ids[1] not in _owner(rows)
    assert ids[2] in _owner(rows)


def test_ok_on_a_flagged_dish_in_a_failing_sheet_is_approved_per_dish(monkeypatch, tmp_path):
    """AC-11-56 Owner review: whatever the row's group and whether or not the dish is flagged."""
    ids = _ids()
    d = tmp_path / cd.DRAFT_DIR
    _write_sheet(d, [(i, cd.GROUP_SAMPLE, OLD, "wrong" if i == ids[0] else "ok") for i in ids[:10]]
                 + [(ids[20], cd.GROUP_FLAGGED, OLD, "ok")], {i: OLD for i in ids})
    rows, _ = _gate(monkeypatch, d, _state([_dish(i) for i in ids], flagged={ids[20]: ["peanut"]}))
    assert ids[20] in _owner(rows)
    assert ids[20] not in {r["dish_id"] for r in _sheet(rows)}


# ------------------------------------------------------------------ every review file is read


def test_every_review_file_in_the_folder_is_read(monkeypatch, tmp_path):
    """AC-11-56 Owner review (#355): the gate reads every `spot_check_composition_owner_reviewed_*.csv`: an `ok` on
    the current hash in either file approves its dish, under that file's sha256; the counts name each file."""
    ids = _ids()
    d = tmp_path / cd.DRAFT_DIR
    a = _write_review(d, REVIEW_A, [(ids[11], OLD, "ok")])
    b = _write_review(d, REVIEW_B, [(ids[12], OLD, "ok")], picked_as=cd.GROUP_WRONG)
    c = _write_review(d, "spot_check_composition_owner_reviewed_2026-12-30.csv", [(ids[13], OLD, "ok")])
    rows, step = _gate(monkeypatch, d, _state([_dish(i) for i in ids]))
    own = _owner(rows)
    assert {i: [r["review_id"] for r in own.get(i, [])] for i in ids[11:14]} == {
        ids[11]: [_sha(a)], ids[12]: [_sha(b)], ids[13]: [_sha(c)]}
    notes = json.dumps(step.notes, default=str)
    for p in (a, b, c):
        assert p.name in notes or _sha(p) in notes, f"no per-file counts for {p.name}: {notes}"


def test_a_wrong_in_any_review_file_blocks_an_ok_on_the_same_hash(monkeypatch, tmp_path):
    """AC-11-56 Owner review (#355): an `ok` whose hash another review file marks `wrong` for that dish approves
    nothing, whichever file comes first; the marked current sheet is a review file too."""
    ids = _ids()
    d = tmp_path / cd.DRAFT_DIR
    _write_review(d, REVIEW_A, [(ids[14], OLD, "ok"), (ids[15], OLD, "wrong"), (ids[16], OLD, "wrong")])
    _write_review(d, REVIEW_B, [(ids[14], OLD, "wrong"), (ids[15], OLD, "ok")])
    _write_sheet(d, [(i, cd.GROUP_SAMPLE, OLD, "ok") for i in ids[:10]] + [(ids[16], cd.GROUP_WRONG, OLD, "ok")],
                 {i: OLD for i in ids})
    rows, step = _gate(monkeypatch, d, _state([_dish(i) for i in ids]))
    own = _owner(rows)
    assert not {ids[14], ids[15], ids[16]} & set(own), {k: v for k, v in own.items() if k in ids[14:17]}
    assert ids[16] not in {r["dish_id"] for r in rows}, step.notes


def test_a_wrong_on_an_older_hash_does_not_block_an_ok_on_the_current_hash(monkeypatch, tmp_path):
    """AC-11-56 Owner review: the block is per hash. Marked `wrong` on the old draft, fixed, then `ok` on the new
    current draft: approved on the new hash."""
    ids = _ids()
    d = tmp_path / cd.DRAFT_DIR
    _write_review(d, REVIEW_A, [(ids[17], OLD, "wrong")])
    b = _write_review(d, REVIEW_B, [(ids[17], NEW, "ok")])
    current = [_dish(i, NEW if i == ids[17] else OLD) for i in ids]
    rows, _ = _gate(monkeypatch, d, _state(current))
    assert [(r["draft_sha256"], r["review_id"]) for r in _owner(rows).get(ids[17], [])] == [(NEW, _sha(b))]


def test_a_refused_review_file_does_not_stop_the_others(monkeypatch, tmp_path):
    """AC-11-56 Owner review: a refused file writes no row and says why; another valid file still approves."""
    ids = _ids()
    d = tmp_path / cd.DRAFT_DIR
    _write_review(d, REVIEW_A, [(ids[18], OLD, "fine")])
    _write_review(d, REVIEW_B, [(ids[19], OLD, "ok")])
    rows, step = _gate(monkeypatch, d, _state([_dish(i) for i in ids]))
    assert ids[18] not in _owner(rows) and ids[19] in _owner(rows)
    assert "refus" in json.dumps(step.notes, default=str).lower()


# ------------------------------------------------------------------ the next sheet


def _sheet_rows(path: Path) -> tuple[str, dict[str, dict[str, str]]]:
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    idx = next(i for i, ln in enumerate(lines) if ln.startswith("dish_id,"))
    rows = list(csv.DictReader(lines[idx:]))
    return "".join(lines[:idx]), {r["dish_id"]: r for r in rows}


def test_next_sheet_groups_and_counts(monkeypatch, tmp_path):
    """AC-11-56 Next sheet (#355), with two review files (as the 2026-12-27 and 2026-12-27b reviews):

    - approved per dish (ok on the current hash, in either file; or wrong on an old hash and ok on the new one):
      not on the sheet;
    - `wrong_fixed`: every dish of a `wrong` row, whatever its current hash (same hash, or changed by the fix);
    - `changed_draft`: an `ok` row whose hash differs from the current draft;
    - `flagged`: a flagged non-common pending dish without an approval;
    - `common`: the pending commons; `sample`: SAMPLE_SIZE rows drawn only from unflagged, non-common dishes
      outside the other groups;
    - the opening lines state each group's count, the number approved by the review files and the flagged count."""
    ids = _ids()
    commons = ids[:4]
    approved_a, approved_b, w_same, w_changed, w_fixed_ok, changed, flagged = ids[4:11]
    d = tmp_path / cd.DRAFT_DIR
    _write_review(d, REVIEW_A, [(approved_a, OLD, "ok"), (w_same, OLD, "wrong"), (w_fixed_ok, OLD, "wrong"),
                                (changed, OLD, "ok")])
    _write_review(d, REVIEW_B, [(approved_b, OLD, "ok"), (w_same, OLD, "wrong"), (w_changed, OLD, "wrong"),
                                (w_fixed_ok, NEW, "ok")])
    new_hash = {w_changed, w_fixed_ok, changed}
    current = [_dish(i, NEW if i in new_hash else OLD, common=i in commons) for i in ids]
    _patch(monkeypatch, _state(current, flagged={flagged: ["peanut"]}))
    # 17 uncapped rows; room for the capped `flagged` row (the default became 10 in #373, AC-11-77)
    path = Path(cd.write_sheet(FAKE_URL, d, seed=355, max_rows=20))
    pre, rows = _sheet_rows(path)

    def group(i: str) -> str:
        return rows[i]["picked_as"]

    for i in (approved_a, approved_b, w_fixed_ok):
        assert i not in rows, f"{i} is approved per dish and must not be on the next sheet"
    assert cd.GROUP_WRONG in group(w_same) and cd.GROUP_WRONG in group(w_changed)
    assert cd.GROUP_CHANGED in group(changed)
    assert cd.GROUP_FLAGGED in group(flagged)
    for i in commons:
        assert cd.GROUP_COMMON in group(i)
    sampled = [i for i, r in rows.items() if r["picked_as"].strip() == cd.GROUP_SAMPLE]
    assert len(sampled) == cd.SAMPLE_SIZE
    assert not set(sampled) & ({*commons, approved_a, approved_b, w_same, w_changed, w_fixed_ok, changed, flagged})
    assert all(r["picked_as"].strip() for r in rows.values())
    assert len(rows) == 4 + cd.SAMPLE_SIZE + 2 + 1 + 1
    text = pre.lower()
    for name, n in ((cd.GROUP_COMMON, 4), (cd.GROUP_SAMPLE, cd.SAMPLE_SIZE), (cd.GROUP_CHANGED, 1),
                    (cd.GROUP_WRONG, 2), (cd.GROUP_FLAGGED, 1)):
        assert re.search(rf"{name}\W{{0,3}}{n}\b", text), f"opening lines lack `{name} {n}`:\n{pre}"
    assert re.search(r"approved[^\n]*\b3\b", text), f"opening lines lack the 3 dishes approved by the reviews:\n{pre}"


# ------------------------------------------------------------------ a review file without the label_warn column


def _write_bare_review(d: Path, name: str, rows: list[tuple[str, str, str]], picked_as: str | None = None) -> Path:
    """A review file with only the required columns (dish_id, draft_sha256, verdict, note), or those plus
    `picked_as` when given; never a `label_warn` column (the spec accepts such a file: other columns are ignored)."""
    d.mkdir(parents=True, exist_ok=True)
    p = d / name
    header = ["dish_id", "draft_sha256", "verdict", "note"] + (["picked_as"] if picked_as is not None else [])
    with p.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(header)
        for dish_id, h, verdict in rows:
            w.writerow([dish_id, h, verdict, ""] + ([picked_as] if picked_as is not None else []))
    return p


def test_ok_in_a_four_column_review_does_not_approve_a_dish_flagged_now(monkeypatch, tmp_path):
    """AC-11-56 Owner review [safety] (#355, safety review round 1): a file without `label_warn` (and without
    `picked_as`) showed the owner no flag, so its `ok` never approves a dish the label-composition check flags now;
    the dish gets no row and is counted `flagged_since_review`."""
    ids = _ids()
    d = tmp_path / cd.DRAFT_DIR
    _write_bare_review(d, REVIEW_A, [(ids[21], OLD, "ok")])
    rows, step = _gate(monkeypatch, d, _state([_dish(i) for i in ids], flagged={ids[21]: ["shrimp"]}))
    assert ids[21] not in {r["dish_id"] for r in rows}, step.notes
    assert re.search(r"flagged_since_review\W{0,4}1\b", json.dumps(step.notes, default=str)), step.notes


def test_ok_in_a_review_without_label_warn_approves_a_flagged_pick(monkeypatch, tmp_path):
    """AC-11-56 Owner review (#355): without `label_warn`, a row whose `picked_as` names `flagged` showed the owner the
    flag (the sheet lists a flagged dish under that group), so its `ok` approves the dish flagged now."""
    ids = _ids()
    d = tmp_path / cd.DRAFT_DIR
    p = _write_bare_review(d, REVIEW_A, [(ids[22], OLD, "ok")], picked_as=cd.GROUP_FLAGGED)
    rows, step = _gate(monkeypatch, d, _state([_dish(i) for i in ids], flagged={ids[22]: ["shrimp"]}))
    assert [(r["draft_sha256"], r["review_id"]) for r in _owner(rows).get(ids[22], [])] == [(OLD, _sha(p))], \
        step.notes


def test_ok_in_a_four_column_review_still_approves_an_unflagged_dish(monkeypatch, tmp_path):
    """AC-11-56 Owner review (#355): the stricter reading of a file without `label_warn` touches only dishes flagged
    now; an `ok` on an unflagged dish's current hash in a 4-column file still approves it."""
    ids = _ids()
    d = tmp_path / cd.DRAFT_DIR
    p = _write_bare_review(d, REVIEW_A, [(ids[23], OLD, "ok")])
    rows, step = _gate(monkeypatch, d, _state([_dish(i) for i in ids]))
    assert [(r["draft_sha256"], r["review_id"]) for r in _owner(rows).get(ids[23], [])] == [(OLD, _sha(p))], \
        step.notes
