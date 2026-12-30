"""AC-11-85 Labelled rows (D6, coordinator default 2026-12-29) [safety]: labelled gluten `compatible` /
`omit_on_request` rows of the seed catalog with a plain soy sauce are corrected in `data/seed/catalog/dishes.csv`
through the #128 label-correction path, and nothing else in the file changes.

The rows to correct are the ones the coordinator confirms from the warn list after the dry run, so this file does not
name them. It checks the path generically against the file before Batch B (fixtures/soy_sauce_corrections/
before_batch_b.json, written once on 2026-12-29 by `test_write_before_fixture` with FH_WRITE_BEFORE_FIXTURE=1 from
commit 3a85cdc):

- every row and column other than `gluten_status` and `label_version` is byte-identical (a sha256 over the file with
  those two columns blanked), and no row is added, removed or reordered;
- a row whose `gluten_status` or `label_version` changed went from `compatible` or `omit_on_request` to
  `not_compatible`, got `label_version` `v2.0.4-draft`, has a required soy-sauce match (AC-11-85, the reference
  matcher of test_wheat_evidence.py) and is named in the README changelog; tamari, gluten-free and wheat-free soy
  sauce never give that match, so such a row cannot be corrected here;
- the README's byte count and sha256 equal the file's.

With no correction yet (before the coordinator's list) every check passes trivially except the README check, which
always applies. No database needed.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
from pathlib import Path

import pytest
from test_wheat_evidence import _required_items, spec_lists
from test_wheat_evidence import soy_sauce_match as _ssm

HERE = Path(__file__).parent
REPO = HERE.parents[1]
DISHES = REPO / "data" / "seed" / "catalog" / "dishes.csv"
README = REPO / "data" / "seed" / "catalog" / "README.md"
BEFORE = HERE / "fixtures" / "soy_sauce_corrections" / "before_batch_b.json"
MASKED = ("gluten_status", "label_version")
NEW_LABEL_VERSION = "v2.0.4-draft"


def soy_sauce_match(text: str) -> bool:
    """AC-11-85 soy-sauce match over the spec's lists (the before fixture was written before the seed held them)."""
    return _ssm(text, spec_lists())


def _read() -> tuple[list[str], list[dict[str, str]]]:
    with DISHES.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        return list(reader.fieldnames or []), list(reader)


def _masked_sha(header: list[str], rows: list[dict[str, str]]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=header, lineterminator="\n")
    w.writeheader()
    for r in rows:
        w.writerow({**r, **dict.fromkeys(MASKED, "")})
    return hashlib.sha256(buf.getvalue().encode("utf-8")).hexdigest()


def _candidate(row: dict[str, str]) -> bool:
    """A row the correction may change: labelled gluten compatible or omit_on_request with a required soy-sauce
    match (AC-11-85 Labelled rows)."""
    if row["gluten_status"] not in ("compatible", "omit_on_request"):
        return False
    grammar = json.loads(row["flavour_grammar"]) if row["flavour_grammar"].strip() else None
    return any(soy_sauce_match(i) for i in _required_items(grammar))


def _labels_sha(rows: list[dict[str, str]], skip: set[str]) -> str:
    text = "".join(f"{r['dish_id']}|{r['gluten_status']}|{r['label_version']}\n" for r in rows
                   if r["dish_id"] not in skip)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


@pytest.mark.skipif(os.environ.get("FH_WRITE_BEFORE_FIXTURE") != "1",
                    reason="writes the before fixture; run once on the file before Batch B")
def test_write_before_fixture():
    header, rows = _read()
    candidates = {r["dish_id"]: [r[c] for c in MASKED] for r in rows if _candidate(r)}
    BEFORE.parent.mkdir(parents=True, exist_ok=True)
    BEFORE.write_text(json.dumps({
        "about": "dishes.csv before Batch B (written by pipeline/tests/test_soy_sauce_label_corrections.py): sha256 "
                 "of the file with gluten_status and label_version blanked; the dish ids in order (sha256); sha256 of "
                 "dish_id|gluten_status|label_version over every row that is not a candidate; and each candidate "
                 "(labelled gluten compatible or omit_on_request with a required soy-sauce match) with its two "
                 "values.",
        "masked_sha256": _masked_sha(header, rows),
        "header": header,
        "ids_sha256": hashlib.sha256("\n".join(r["dish_id"] for r in rows).encode("utf-8")).hexdigest(),
        "others_sha256": _labels_sha(rows, set(candidates)),
        "candidates": candidates,
    }, indent=1) + "\n", encoding="utf-8")


@pytest.fixture(scope="module")
def before() -> dict:
    assert BEFORE.exists(), f"{BEFORE.name} is missing"
    return json.loads(BEFORE.read_text(encoding="utf-8"))


def _changed(before: dict) -> dict[str, tuple[list[str], dict[str, str]]]:
    _, rows = _read()
    cands = before["candidates"]
    return {r["dish_id"]: (cands[r["dish_id"]], r) for r in rows
            if r["dish_id"] in cands and [r[c] for c in MASKED] != cands[r["dish_id"]]}


def test_no_other_row_or_column_changes(before):
    """AC-11-85 Labelled rows: no row added, removed or reordered, and no column other than gluten_status and
    label_version changes."""
    header, rows = _read()
    assert header == before["header"]
    ids = "\n".join(r["dish_id"] for r in rows)
    assert hashlib.sha256(ids.encode("utf-8")).hexdigest() == before["ids_sha256"]
    assert _masked_sha(header, rows) == before["masked_sha256"]


def test_only_candidate_rows_change_their_labels(before):
    """AC-11-85 Labelled rows [safety]: gluten_status and label_version change only on candidate rows (labelled
    gluten compatible or omit_on_request with a required soy-sauce match before Batch B)."""
    _, rows = _read()
    assert _labels_sha(rows, set(before["candidates"])) == before["others_sha256"]


def test_each_corrected_row_is_a_labelled_soy_sauce_row_made_not_compatible(before):
    """AC-11-85 Labelled rows [safety]: a changed row went from compatible or omit_on_request to not_compatible with
    label_version v2.0.4-draft, and a required item of its grammar has a soy-sauce match (so a tamari, gluten-free
    or wheat-free soy sauce row is never corrected). The correction only moves toward not_compatible."""
    bad = []
    for dish_id, (old, row) in _changed(before).items():
        old_gluten, _ = old
        grammar = json.loads(row["flavour_grammar"]) if row["flavour_grammar"].strip() else None
        hits = [i for i in _required_items(grammar) if soy_sauce_match(i)]
        if not (old_gluten in ("compatible", "omit_on_request") and row["gluten_status"] == "not_compatible"
                and row["label_version"] == NEW_LABEL_VERSION and hits):
            bad.append((dish_id, old, [row[c] for c in MASKED], hits))
    assert bad == []


def test_corrected_rows_are_in_the_readme_changelog(before):
    """AC-11-85 Labelled rows: the README gets a changelog entry naming each corrected dish id."""
    text = README.read_text(encoding="utf-8")
    assert [d for d in _changed(before) if d not in text] == []


def test_readme_byte_count_and_sha256_match_the_file(before):
    """AC-11-85 Labelled rows: once a row is corrected, the README records the file's new byte count and sha256.
    (Before any correction the README is already behind the file on main, 2026-12-29: the implementer fixes it with
    the first correction; the check applies from then on.)"""
    if not _changed(before):
        pytest.skip("no corrected row yet (the coordinator's list comes after the dry run)")
    data = DISHES.read_bytes()
    text = README.read_text(encoding="utf-8")
    assert re.search(rf"^{hashlib.sha256(data).hexdigest()}\s+dishes\.csv$", text, re.M), "sha256 line"
    assert f"`dishes.csv` | {len(data):,} bytes" in text, "byte count in the file table"


# ------------------------------------------------------------------------------- the confirmed correction (D6)
CONFIRMED = {"SEA-PH-026/ref": "soy-vinegar-chili dip"}  # Crispy pata; confirmed by the coordinator 2026-12-29


def test_confirmed_row_is_corrected_and_nothing_else_changes(before):
    """AC-11-85 Labelled rows (D6, coordinator confirmation 2026-12-29): SEA-PH-026/ref (Crispy pata, required item
    `soy-vinegar-chili dip`) goes from gluten `compatible` to `not_compatible` with label_version v2.0.4-draft; it is
    the only changed row, and no other column of it changes."""
    _, rows = _read()
    by_id = {r["dish_id"]: r for r in rows}
    for dish_id, item in CONFIRMED.items():
        assert before["candidates"][dish_id][0] == "compatible", "the fixture saw it labelled compatible"
        row = by_id[dish_id]
        assert (row["gluten_status"], row["label_version"]) == ("not_compatible", NEW_LABEL_VERSION)
        grammar = json.loads(row["flavour_grammar"])
        assert item in [i for i in _required_items(grammar) if soy_sauce_match(i)]
    assert set(_changed(before)) == set(CONFIRMED)


def test_confirmed_row_is_in_the_readme_changelog():
    """AC-11-85 Labelled rows: the README changelog names the corrected dish, its column and the matched text."""
    text = README.read_text(encoding="utf-8")
    for dish_id, item in CONFIRMED.items():
        line = next((ln for ln in text.splitlines() if dish_id in ln and "gluten_status" in ln), None)
        assert line is not None, f"no changelog line for {dish_id} gluten_status"
        assert item in line, line
