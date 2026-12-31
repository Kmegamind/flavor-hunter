"""#412: AC-11-106 [safety]: a pending dish whose name texts are outside the norm guard's allow set ("name-held")
never switches through a sheet-wide pass (docs/features/11-data-model.md AC-11-106 Tests 1 to 5; AC-11-56 Sheet 1,
Verdict, Switch, Report and AC-11-77 cite it).

A dish is name-held when any of its `canonical_name`, `variant_label` or `version_note`, as the gate reads them from
the database, holds a character for which `flavor_pipeline.unicode_classes.guard_passes` is false, or differs from its
NFC form (a null field passes). The fixture dishes are modelled on the three held dishes live (EA-CN-N007/cold,
EA-CN-N012/ref, ME-TR-017/zeytinya_l; their texts are not copied): otherwise identical pending dishes (unflagged, no
removal, known structure, country China), only their name texts differ.

One throwaway `fh_test_*` database: the synthetic delivery of draft_scenario.py plus the HELD and PLAIN rows below,
built and published; tests that load approvals work on a clone (template copy). The gate and the `sheet` command run
against the real database state (`gate(draft_dir, database_url=url)`, `write_sheet`), so the tests do not depend on
where the implementation keeps the name-held set. Synthetic data only; non-ASCII text written as Unicode escapes.
"""

from __future__ import annotations

import csv
import io
import json
import re
import unicodedata
from pathlib import Path

import draft_scenario as sc
import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from test_composition_draft_review import (
    _admin_or_skip,
    _drop,
    _load_approvals,
    _new_db,
    _rebuild_and_publish,
    _rows,
)
from test_relabel_catalog_safety import _relabel

from flavor_pipeline import composition_draft as cd
from flavor_pipeline import report as rpt
from flavor_pipeline import unicode_classes as uc
from flavor_pipeline.config import Config
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

SEED = 412
GRAMMAR = sc._grammar([sc._item("garlic"), sc._item("olive oil")],
                      [sc._item("braised green beans with tomato", 0.8, ["richness"])])

# dish_id -> (canonical_name, variant_label, version_note); "" is a blank (null) field
A = "T-H01/ref"  # Test 1: U+0131 (dotless i, outside the allow set) and U+011F (allowed) in the canonical name
B = "T-H02/ref"  # Test 1: the same name in plain letters
HELD: dict[str, tuple[str, str, str]] = {
    A: ("Zeytinya\u011fl\u0131 fasulye", "", ""),
    "T-H03/olive_oil": ("Zeytinyagli fasulye", "zeytinya\u011fl\u0131 style", ""),  # Test 2: variant_label
    # Test 2: version_note
    "T-H04/ref": ("Zeytinyagli fasulye", "", "Green beans cooked in olive oil (zeytinya\u011fl\u0131)."),
    "T-H05/ref": ("Chiles jalapen\u0303o rellenos", "", ""),  # Test 2: not NFC (n + U+0303)
    # Test 2: a CJK character; in the version_note, because an English canonical name in Han script fails the catalog
    # test assert_search_names_script_matches_lang (AC-08-22) before the gate is reached
    "T-H06/ref": ("Steamed green beans", "", "Steamed plain (\u6e05\u84b8) with garlic."),
}
PLAIN: dict[str, tuple[str, str, str]] = {
    B: ("Zeytinyagli fasulye", "", ""),  # null variant_label and version_note
    "T-H07/ref": ("Cr\u00e8me br\u00fbl\u00e9e beans", "", "Invented fixture: allowed Latin letters only, NFC."),
}
ALL = {**HELD, **PLAIN}
REVIEW_1 = "spot_check_composition_owner_reviewed_2026-12-30.csv"
REVIEW_2 = "spot_check_composition_owner_reviewed_2026-12-30b.csv"
OLDER = "f" * 64


def spec_held(name: str | None, label: str | None, note: str | None) -> bool:
    """AC-11-106 Which dishes, from the spec: a field holds a character `guard_passes` refuses, or is not NFC."""
    return any(t is not None and (any(not uc.guard_passes(c) for c in t) or unicodedata.normalize("NFC", t) != t)
               for t in (name, label, note))


def _edit_dishes(header, rows):
    header, rows = sc.edit_dishes(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id, (name, label, note) in ALL.items():
        r = dict(template)
        r.update(dish_id=dish_id, concept_id=dish_id.split("/")[0], canonical_name=name, region="China",
                 subregion="", variant_label=label, version_note=note, is_common_version="True",
                 flavour_grammar=GRAMMAR, rubric_version="v2.4")
        rows.append(r)
    return header, rows


def _edit_sources(header, rows):
    header, rows = sc.edit_sources(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id in ALL:
        r = dict(template)
        r["dish_id"] = dish_id
        rows.append(r)
    return header, rows


@pytest.fixture(scope="module")
def hbase(tmp_path_factory):
    """The built scenario: dict(admin, name, url)."""
    rl = _relabel()
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "h412")
    except psycopg.OperationalError as e:
        import os

        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        _rebuild_and_publish(url)
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("h412"), edit_dishes=_edit_dishes,
                                                    edit_sources=_edit_sources))
        _rebuild_and_publish(url)
        yield {"admin": admin, "name": name, "url": url}
    finally:
        _drop(admin, name)


@pytest.fixture
def clone(hbase):
    name, url = _new_db(hbase["admin"], "h412c", template=hbase["name"])
    try:
        yield url
    finally:
        _drop(hbase["admin"], name)


def _pending_names(url: str) -> dict[str, tuple[str | None, str | None, str | None]]:
    return {d: (n, lb, nt) for d, n, lb, nt in _rows(
        url, "select dish_id, canonical_name, variant_label, version_note from marts.dim_dish "
             "where source = 'relabel_pending'")}


def _held_in_db(url: str) -> set[str]:
    return {d for d, t in _pending_names(url).items() if spec_held(*t)}


def _hashes(url: str) -> dict[str, str]:
    return dict(_rows(url, "select dish_id, draft_sha256 from intermediate.int_composition_draft"))


def _sources(url: str) -> dict[str, str]:
    return dict(_rows(url, "select dish_id, source from public.dishes"))


def _tokens(line: str) -> list[str]:
    """Whole numbers in a line, not parts of an AC id or a word (so `AC-11-106` gives none)."""
    return [t.replace(",", "") for t in re.findall(r"(?<![\w-])\d[\d,]*(?![\w-])", line)]


def _count_line(lines: list[str], n: int) -> list[str]:
    return [ln for ln in lines if "name-held" in ln.lower() and str(n) in _tokens(ln)]


class _Spy:
    """Wraps composition_draft.sample_rows: records every candidate pool, and optionally leaves dishes out of it."""

    def __init__(self, monkeypatch, leave_out: set[str] = frozenset()):
        self.pools: list[set[str]] = []
        self.leave_out = set(leave_out)
        self._orig = cd.sample_rows
        monkeypatch.setattr(cd, "sample_rows", self)

    def __call__(self, candidates, n, seed):
        self.pools.append({c["dish_id"] for c in candidates})
        return self._orig([c for c in candidates if c["dish_id"] not in self.leave_out], n, seed)


def _write_review(d: Path, name: str, rows: list[tuple[str, str, str]]) -> Path:
    d.mkdir(parents=True, exist_ok=True)
    buf = io.StringIO()
    buf.write("# Owner review of the composition sheet (invented test file, #412).\n")
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["dish_id", "picked_as", "draft_sha256", "verdict", "note"])
    for dish_id, h, verdict in rows:
        w.writerow([dish_id, "flagged", h, verdict, ""])
    p = d / name
    p.write_text(buf.getvalue(), encoding="utf-8")
    return p


def _report_md(url: str, ext: Path, tmp_path: Path) -> str:
    staging = tmp_path / "report_staging"
    staging.mkdir(parents=True, exist_ok=True)
    (staging / "dq_report.json").write_text(json.dumps({
        "run_id": "t412", "started_at": "2026-12-30T00:00:00+00:00", "inputs": {}, "outputs": {},
        "fetch_failures": []}), encoding="utf-8")
    cfg = Config(catalog_csv=tmp_path / "c.csv", catalog_countries_json=tmp_path / "c.json", external_dir=ext,
                 staging_dir=staging, config_file=None, origins={})
    rep = rpt.build_run_report(cfg, dbt_build_exit_code=0, published={"dishes": 1}, database_url=url)
    return rpt.render_run_report_markdown(rep)


# ------------------------------------------------------------------------------- the fixture itself


def test_fixture_names_are_stored_as_written(hbase):
    """Precondition: the database holds the fixture name texts unchanged (the NFD name stays decomposed), so the
    held set is exactly HELD; B and the allowed-Latin name are not held (AC-11-106 Which dishes, Tests 2)."""
    names = _pending_names(hbase["url"])
    for dish_id, (n, lb, nt) in ALL.items():
        assert names[dish_id] == (n, lb or None, nt or None), dish_id
    held = _held_in_db(hbase["url"])
    assert set(HELD) <= held
    assert not set(PLAIN) & held


def test_fixture_dishes_are_unflagged_eligible_and_not_removal_dishes(hbase):
    """Precondition: every fixture dish is pending, unflagged, not a removal dish, with a known structure and a country,
    so only its name texts tell A from B."""
    st = cd.state_from_db(hbase["url"])
    by_id = st.by_id
    for dish_id in ALL:
        assert dish_id in by_id, dish_id
        assert dish_id not in st.flagged and dish_id not in st.removed, dish_id
        assert st.eligible(dish_id) and not by_id[dish_id]["is_common"], dish_id
    assert len({_hashes(hbase["url"])[i] for i in ALL}) == 1, "the fixture drafts should be identical"


# ------------------------------------------------------------------------------- Tests 4: never sampled


def test_name_held_dish_is_never_in_the_sample_pool(hbase, tmp_path, monkeypatch):
    """AC-11-106 Rule, Tests 4 (AC-11-56 Sheet 1 group (2)) [safety]: no name-held dish is drawn into the sample: the
    pool the sample is drawn from holds B and the allowed-Latin dish but no held dish, and no held dish is on the sheet
    as `sample`."""
    spy = _Spy(monkeypatch)
    path = cd.write_sheet(hbase["url"], tmp_path / cd.DRAFT_DIR, seed=SEED)
    assert spy.pools, "write_sheet drew no sample"
    pool = set().union(*spy.pools)
    assert set(PLAIN) <= pool
    assert pool & _held_in_db(hbase["url"]) == set(), "a name-held dish is in the sample pool"
    _, _, rows = sc.split_sheet(path)
    sampled = {r["dish_id"] for r in rows if cd.GROUP_SAMPLE in (r.get("picked_as") or "")}
    assert not sampled & set(HELD)


# ------------------------------------------------------------------------------- Tests 5: counts on the sheet


def test_sheet_opening_lines_state_the_name_held_count(hbase, tmp_path):
    """AC-11-106 Counts, Tests 5: the sheet's opening lines state how many pending dishes are name-held (counts only,
    no dish ids or texts)."""
    n = len(_held_in_db(hbase["url"]))
    assert n >= len(HELD)
    path = cd.write_sheet(hbase["url"], tmp_path / cd.DRAFT_DIR, seed=SEED)
    pre, _, _ = sc.split_sheet(path)
    hits = _count_line([ln for ln in pre if ln.startswith("#")], n)
    assert hits, f"no opening line states the name-held count {n}: {pre}"
    assert not any(d in ln for ln in hits for d in HELD), "the count line must not name dishes"


def test_run_report_states_the_name_held_count(hbase, tmp_path):
    """AC-11-106 Counts, AC-11-56 Report, Tests 5: the run report written with a database states the number of
    name-held dishes still relabel_pending."""
    n = len(_held_in_db(hbase["url"]))
    md = _report_md(hbase["url"], tmp_path / "ext", tmp_path)
    assert _count_line(md.splitlines(), n), f"the run report states no name-held count {n}"


# ------------------------------------------------------------------------------- Tests 1 and 2: no `sheet` row


def test_passing_sheet_gives_b_a_sheet_row_and_no_held_dish_one(clone, tmp_path, monkeypatch):
    """AC-11-106 Rule, Tests 1 and 2, AC-11-56 Switch [safety]: on a sheet that passes the sheet-wide pass with none of
    the fixture dishes on it, B (plain letters, null label and note) and the allowed-Latin dish get a `sheet` approval
    row and switch to `catalog` after `dbt build`; A (U+0131 in its name) and the dishes held by their variant_label,
    version_note, a non-NFC name or a CJK character get no approval row and stay `relabel_pending`."""
    d = tmp_path / "ext" / cd.DRAFT_DIR
    _Spy(monkeypatch, leave_out=set(ALL))
    path = cd.write_sheet(clone, d, seed=SEED)
    _, _, rows = sc.split_sheet(path)
    assert not {r["dish_id"] for r in rows} & set(ALL), "the sheet must not hold a fixture dish for this test"
    sc.write_marked(path)
    approvals, step = cd.gate(d, database_url=clone)
    assert step.notes.get("status") == "approved", step.notes
    kinds = {(r["dish_id"], r["approval_kind"]) for r in approvals}
    for dish_id in PLAIN:
        assert (dish_id, cd.KIND_SHEET) in kinds, dish_id
    held_rows = sorted(r["dish_id"] for r in approvals if r["dish_id"] in HELD)
    assert held_rows == [], f"a name-held dish got an approval row from the sheet-wide pass: {held_rows}"
    _load_approvals(clone, approvals, tmp_path / "staging")
    _rebuild_and_publish(clone)
    src = _sources(clone)
    for dish_id in PLAIN:
        assert src[dish_id] == "catalog", dish_id
    for dish_id in HELD:
        assert src[dish_id] == "relabel_pending", dish_id


# ------------------------------------------------------------------------------- Tests 3: per-dish ok, and counts of 0


def test_per_dish_ok_switches_a_held_dish_only_on_its_current_hash(clone, tmp_path):
    """AC-11-106 Rule, Tests 3, AC-11-56 Owner review [safety]: a review file whose row for A is `ok` on A's unchanged
    draft_sha256 gives one `owner_review` row and A switches after `dbt build`, with no sheet-wide pass at all; the same
    row for another held dish on an older hash gives no row and that dish stays relabel_pending. Then, once every held
    dish is approved per dish, the run report and the sheet state a name-held count of 0 (Counts: 0 is printed)."""
    ext = tmp_path / "ext"
    d = ext / cd.DRAFT_DIR
    hashes = _hashes(clone)
    vl = "T-H03/olive_oil"
    _write_review(d, REVIEW_1, [(A, hashes[A], "ok"), (vl, OLDER, "ok")])
    approvals, verdicts, _ = cd.gate_with_verdicts(d, database_url=clone)
    own = [(r["dish_id"], r["approval_kind"]) for r in approvals]
    assert own == [(A, cd.KIND_OWNER)], own
    _load_approvals(clone, approvals, tmp_path / "staging1", verdicts)
    _rebuild_and_publish(clone)
    src = _sources(clone)
    assert src[A] == "catalog"
    assert src[vl] == "relabel_pending"
    rest = [i for i in HELD if i != A]
    hashes = _hashes(clone)
    others = sorted(_held_in_db(clone) - set(HELD))
    _write_review(d, REVIEW_2, [(i, hashes[i], "ok") for i in [*rest, *others]])
    approvals, verdicts, _ = cd.gate_with_verdicts(d, database_url=clone)
    assert {r["dish_id"] for r in approvals if r["approval_kind"] == cd.KIND_OWNER} >= set(rest)
    _load_approvals(clone, approvals, tmp_path / "staging2", verdicts)
    _rebuild_and_publish(clone)
    assert _held_in_db(clone) == set(), "every held dish should have switched through its per-dish ok"
    md = _report_md(clone, ext, tmp_path)
    assert _count_line(md.splitlines(), 0), "the run report must print a name-held count of 0"
    path = cd.write_sheet(clone, d, seed=SEED + 1)
    pre, _, _ = sc.split_sheet(path)
    assert _count_line([ln for ln in pre if ln.startswith("#")], 0), "the sheet must print a name-held count of 0"
