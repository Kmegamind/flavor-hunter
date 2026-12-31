"""#431: the owner's spot-check sheet of the Claude labels, the per-rule gate and the report (AC-11-110, AC-11-111)
[safety]. K = 10 `compatible` rows per rule (owner decision 2026-12-30, Open question 8).

Contract these tests assume (named by the spec or proposed by the test writer, see .agent-handoff/431/tests.md):

- `python -m flavor_pipeline.label claude-sheet --external-dir <dir> --database-url <url> --seed <n>` writes
  `<dir>/claude_dietary_labels/spot_check_claude_labels.csv`: `#` lines first, then a CSV header and the rows;
- `python -m flavor_pipeline.label claude-status --external-dir <dir> --database-url <url>` prints the report;
- `flavor-pipeline stage` (DATABASE_URL set) runs the gate on every `spot_check_claude_labels*.csv` in that folder and
  writes the staging files `dietary_label_reviews.csv` (the verdict rows to record) and
  `dietary_label_batch_approvals.csv` (one row per approved batch); `flavor-pipeline load` appends them to
  `raw.dietary_label_reviews` (append-only, key dish_id + rule + review_id) and `raw.dietary_label_batch_approvals`;
- `flavor_pipeline.label.claude`: `K`, `upper_bound_text(n)`, `pooled_bound_text(ns)`, `wilson_interval(k, n)`.

Throwaway `fh_test_*` databases and the synthetic scenario of claude_label_scenario.py (invented data only).
"""

from __future__ import annotations

import csv
import hashlib
import io
import math
import re
import shutil
import subprocess
import sys
from collections import Counter
from pathlib import Path

import claude_label_scenario as cs
import pytest
from conftest import FIXTURES, STAGING_FIXTURES

# one xdist worker per module (`--dist loadgroup`), so its module-scoped databases are built once
pytestmark = pytest.mark.xdist_group("claude_labels_gate")
REPO = Path(__file__).resolve().parents[2]
SHEET = "spot_check_claude_labels.csv"
REVIEWS_STAGING = "dietary_label_reviews.csv"
APPROVALS_STAGING = "dietary_label_batch_approvals.csv"
SHEET_COLUMNS = ("label_version", "rule", "dish_id", "canonical_name", "variant_label", "country_code", "region",
                 "ingredients", "hidden_ingredient_risks", "reason_a", "reason_b", "label_sha256", "verdict", "note")
SEED = 431
K = 10
ASIAN = ("China", "Japan", "Korea", "Thailand", "Vietnam", "Philippines", "Malaysia, Singapore, Indonesia",
         "Myanmar, Cambodia, Laos", "India", "Other South Asia")
FAMOUS = ("US", "FR", "IT")

PLAIN = [*cs.CHINA, *cs.JAPAN, *cs.MALAY, *cs.US]  # switched plain dishes, every rule unknown, no lexicon hit
SOY_CANDIDATES = ("T-P001/ref", "T-P002/ref", "T-P003/ref")
NOT_CANDIDATES = {  # (dish, rule) of stored rows that are never sheet candidates
    ("T-P004/ref", "soy_free"),  # not_compatible
    ("T-P006/ref", "soy_free"),  # passes disagree
    ("T-P007/ref", "soy_free"),  # stale input hash
    ("T-P008/ref", "soy_free"),  # evidence missing
    (cs.WALNUT, "tree_nut_free"),  # lexicon hit (optional walnut)
}


def _claude():
    try:
        from flavor_pipeline.label import claude
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.label.claude (the #431 Claude label path) does not exist yet: {e}")
    return claude


def _labels(sha: dict[str, str]) -> list[dict]:
    out = []
    for rule in cs.RULES:
        if rule == "soy_free":
            continue
        for d in (*PLAIN, cs.PENDING_PLAIN):
            out.append(cs.label(d, rule, sha=sha))
    for d in SOY_CANDIDATES:
        out.append(cs.label(d, "soy_free", sha=sha))
    out.append(cs.label("T-P004/ref", "soy_free", "not_compatible", sha=sha))
    out.append(cs.label("T-P006/ref", "soy_free", "compatible", "not_compatible", sha=sha))
    out.append(cs.label("T-P007/ref", "soy_free", sha=sha, input_sha256="0" * 64))
    out.append(cs.label("T-P008/ref", "soy_free", sha=sha, reason_a="the dish is plain steamed vegetables"))
    out.append(cs.label(cs.WALNUT, "tree_nut_free", sha=sha))
    return out


def _candidates(labels: list[dict]) -> set[tuple[str, str]]:
    return {(r["dish_id"], r["rule"]) for r in labels} - NOT_CANDIDATES - {
        (r["dish_id"], r["rule"]) for r in labels if r["status_a"] != "compatible" or r["status_b"] != "compatible"}


@pytest.fixture(scope="module")
def base(tmp_path_factory):
    """The scenario with the labels above stored and rebuilt; no batch approved, no verdict recorded."""
    admin = cs.admin_or_skip()
    name, url, _ = cs.build_base(admin, tmp_path_factory.mktemp("clg_base"), "clgbase")
    try:
        assert cs.table_exists(url, "raw.dietary_claude_labels"), \
            "raw.dietary_claude_labels (AC-11-108 Migration) does not exist yet"
        labels = _labels(cs.expected_input_sha(url))
        cs.insert_labels(url, labels)
        cs.rebuild_and_publish(url)
        yield {"admin": admin, "name": name, "url": url, "labels": labels,
               "by_key": {(r["dish_id"], r["rule"]): r for r in labels}}
    finally:
        cs.drop_db(admin, name)


@pytest.fixture
def clone(base):
    name, url = cs.new_db(base["admin"], "clgc", template=base["name"])
    try:
        yield url
    finally:
        cs.drop_db(base["admin"], name)


def label_cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-m", "flavor_pipeline.label", *args], cwd=REPO, capture_output=True,
                          text=True, check=False)


def _ext(tmp: Path) -> Path:
    """An external dir with the raw fixtures `stage` needs and an empty label folder."""
    ext = tmp / "external"
    for sub in ("worldcuisines", "wikidata", "llm_origins"):
        shutil.copytree(FIXTURES / sub, ext / sub)
    (ext / "claude_dietary_labels").mkdir(parents=True)
    return ext


def _write_sheet(url: str, ext: Path, seed: int = SEED) -> Path:
    r = label_cli("claude-sheet", "--external-dir", str(ext), "--database-url", url, "--seed", str(seed))
    assert r.returncode == 0, f"claude-sheet exited {r.returncode}: {r.stderr[-2000:]}"
    path = ext / "claude_dietary_labels" / SHEET
    assert path.exists(), f"claude-sheet wrote no {path}"
    return path


def split(path: Path) -> tuple[list[str], list[str], list[dict[str, str]]]:
    """(`#` lines, header, rows)."""
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    i = next(i for i, ln in enumerate(lines) if not ln.startswith("#"))
    reader = csv.DictReader(io.StringIO("".join(lines[i:])))
    rows = list(reader)
    return lines[:i], list(reader.fieldnames or []), rows


def mark(src: Path, dest: Path, default: str = "ok", verdicts: dict[tuple[str, str], str] | None = None,
         edit=None) -> Path:
    """Copy the sheet to `dest` with every row marked `default` (or per (dish_id, rule)), keeping the `#` lines."""
    pre, header, rows = split(src)
    for r in rows:
        r["verdict"] = (verdicts or {}).get((r["dish_id"], r["rule"]), default)
    if edit is not None:
        rows = edit(rows) or rows
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=header, lineterminator="\n")
    w.writeheader()
    w.writerows(rows)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text("".join(pre) + buf.getvalue(), encoding="utf-8")
    return dest


@pytest.fixture(scope="module")
def sheet(base, tmp_path_factory):
    ext = _ext(tmp_path_factory.mktemp("clg_sheet"))
    path = _write_sheet(base["url"], ext)
    return path


def _stage(ext: Path, url: str, staging: Path, mp: pytest.MonkeyPatch) -> tuple[list[dict], list[dict]]:
    """`flavor-pipeline stage` with DATABASE_URL set; returns the staged (reviews, approvals) rows."""
    from flavor_pipeline import cli

    mp.setenv("DATABASE_URL", url)
    code = cli.main(["stage", "--external-dir", str(ext), "--staging-dir", str(staging)])
    assert code == 0, f"stage exited {code}"
    out = []
    for name in (REVIEWS_STAGING, APPROVALS_STAGING):
        p = staging / name
        assert p.exists(), f"stage wrote no {name}"
        with p.open(newline="", encoding="utf-8") as f:
            out.append(list(csv.DictReader(f)))
    return out[0], out[1]


def _load_gate_files(url: str, staging: Path, dest: Path) -> None:
    """`flavor-pipeline load` of the committed staging fixtures plus every staged file of the Claude label gate
    (`dietary_label*.csv`: the reviews, the approvals and any other file the gate stages)."""
    from flavor_pipeline.load import load

    dest = Path(shutil.copytree(STAGING_FIXTURES, dest))
    names = {p.name for p in staging.glob("dietary_label*.csv")}
    assert {REVIEWS_STAGING, APPROVALS_STAGING} <= names
    for name in names:
        shutil.copy(staging / name, dest / name)
    load(url, dest)


def _approved(approvals: list[dict]) -> set[str]:
    return {a["rule"] for a in approvals if a["label_version"] == cs.V1}


# ------------------------------------------------------------------------------------------------ no database


def test_k_is_10():
    """AC-11-110 (owner decision 2026-12-30, Open question 8): K = 10 compatible rows per rule."""
    assert _claude().K == K


def test_staging_files_are_wired():
    """AC-11-110 Recording, Gate: the gate's staging files are loaded into the two raw tables."""
    from flavor_pipeline import load as ld
    from flavor_pipeline import run

    assert run.OUT.get("dietary_label_reviews") == REVIEWS_STAGING
    assert run.OUT.get("dietary_label_batch_approvals") == APPROVALS_STAGING
    tables = {t.table: t for t in ld.TABLES}
    assert "dietary_label_reviews" in tables and "dietary_label_batch_approvals" in tables
    assert tables["dietary_label_reviews"].append_key is not None, "raw.dietary_label_reviews is append-only"
    assert "dietary_claude_labels" not in tables, "raw.dietary_claude_labels is written only by load-claude-labels"


@pytest.mark.parametrize(("n", "text"), [(10, "0 of 10: below 25.9 %, not zero"),
                                         (100, "0 of 100: below 3.0 %, not zero")])
def test_upper_bound_text(n, text):
    """AC-11-111: for 0 wrong the one-sided 95 % upper bound 1 - 0.05^(1/n), written "0 of n: below X %, not zero"
    (0 of 10 about 26 %, 0 of 100 about 3 %), to one decimal."""
    assert _claude().upper_bound_text(n) == text
    assert f"{100 * (1 - 0.05 ** (1 / n)):.1f}" in text


def test_n_0_line():
    """AC-11-111: a rule with n = 0 prints "no rows checked: no `compatible` label applied"."""
    assert re.fullmatch(r"no rows checked: no `?compatible`? label applied", _claude().upper_bound_text(0))


def test_pooled_bound_and_its_caveat():
    """AC-11-111: pooled over the approved rules, the same bound on the summed n, marked as assuming one error rate
    shared by all rules."""
    text = _claude().pooled_bound_text([10] * 13)
    assert "0 of 130: below 2.3 %, not zero" in text
    assert re.search(r"one error rate", text, re.I) and re.search(r"shared|all rules", text, re.I)


@pytest.mark.parametrize(("k", "n"), [(8, 10), (6, 7), (130, 130), (0, 5)])
def test_wilson_interval(k, n):
    """AC-11-111: the agreement rate's 95 % Wilson interval."""
    z = 1.959963984540054
    p = k / n
    centre = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    lo, hi = _claude().wilson_interval(k, n)
    assert lo == pytest.approx(max(0.0, centre - half), abs=1e-4)
    assert hi == pytest.approx(min(1.0, centre + half), abs=1e-4)
    if (k, n) == (8, 10):
        assert (round(lo, 3), round(hi, 3)) == (0.490, 0.943)


# ------------------------------------------------------------------------------------------------ the sheet


def test_sheet_columns_and_opening_lines(sheet):
    """AC-11-110 Sheet, Verdict: the named columns, empty verdict and note, and `#` lines that state when a row is
    `ok` and when `wrong`."""
    pre, header, rows = split(sheet)
    assert set(SHEET_COLUMNS) <= set(header), sorted(set(SHEET_COLUMNS) - set(header))
    assert rows and all(r["verdict"] == "" and r["note"] == "" for r in rows)
    text = "".join(pre).lower()
    assert pre and "ok" in text and "wrong" in text and "reason" in text


def test_sheet_holds_only_candidates(base, sheet):
    """AC-11-110 Candidates: only stored rows that are combined compatible, in scope, with a current input hash and
    no lexicon hit; never a not_compatible, disagreeing, stale, evidence-missing or lexicon-hit row."""
    _, _, rows = split(sheet)
    cand = _candidates(base["labels"])
    keys = [(r["dish_id"], r["rule"]) for r in rows]
    assert len(keys) == len(set(keys))
    assert set(keys) <= cand
    assert not set(keys) & NOT_CANDIDATES
    for r in rows:
        stored = base["by_key"][(r["dish_id"], r["rule"])]
        assert r["label_sha256"] == stored["label_sha256"]
        assert r["label_version"] == cs.V1
        assert (r["reason_a"], r["reason_b"]) == (stored["reason_a"], stored["reason_b"])


def test_sheet_has_min_k_candidates_per_rule(sheet):
    """AC-11-110 Sheet: per rule, min(K, candidates of that rule) rows: 10 for every rule with enough candidates, 3 for
    soy_free (3 candidates)."""
    _, _, rows = split(sheet)
    per_rule = Counter(r["rule"] for r in rows)
    assert per_rule == {**{rule: K for rule in cs.RULES if rule != "soy_free"}, "soy_free": len(SOY_CANDIDATES)}


def test_sheet_weighting(sheet):
    """AC-11-110 Sheet, as AC-11-56 Sheet 1 and AC-11-77: per rule of 10 rows, at least 6 from the Asian regions, at
    least half of those from China (rounded up), at most floor(K / 5) = 2 famous US, FR or IT dishes."""
    _, _, rows = split(sheet)
    for rule in cs.RULES:
        mine = [r for r in rows if r["rule"] == rule]
        if len(mine) < K:
            continue
        asian = [r for r in mine if r["region"] in ASIAN]
        china = [r for r in asian if r["region"] == "China"]
        famous = [r for r in mine if r["country_code"] in FAMOUS]
        assert len(asian) >= 6, (rule, len(asian))
        assert len(china) >= math.ceil(len(asian) / 2), (rule, len(china), len(asian))
        assert len(famous) <= K // 5, (rule, len(famous))


def test_sheet_prefers_dishes_already_picked(sheet):
    """AC-11-110 Sheet: the sampler prefers dishes already picked for another rule, so the owner reads few dishes
    (about 10 when every rule has enough candidates on the same dishes)."""
    _, _, rows = split(sheet)
    dishes = {r["dish_id"] for r in rows}
    assert len(dishes) <= K + len(SOY_CANDIDATES), sorted(dishes)


def test_sheet_rows_are_grouped_by_dish(sheet):
    """AC-11-110 Sheet: rows are grouped by dish (each dish's rows are consecutive)."""
    _, _, rows = split(sheet)
    seen, last = set(), None
    for r in rows:
        if r["dish_id"] != last:
            assert r["dish_id"] not in seen, f"{r['dish_id']} appears in two groups"
            seen.add(r["dish_id"])
            last = r["dish_id"]


def test_sheet_is_seeded_and_repeatable(base, sheet, tmp_path):
    """AC-11-110 Sheet: the same seed gives the same file byte for byte; another seed another sample."""
    again = _write_sheet(base["url"], _ext(tmp_path / "a"))
    assert again.read_bytes() == sheet.read_bytes()
    other = _write_sheet(base["url"], _ext(tmp_path / "b"), seed=SEED + 1)
    assert {(r["dish_id"], r["rule"]) for r in split(other)[2]} != {(r["dish_id"], r["rule"]) for r in split(sheet)[2]}


# ------------------------------------------------------------------------------------------------ the gate


def _gate_ext(tmp: Path, sheet: Path, name: str = "spot_check_claude_labels_reviewed.csv", **mark_kw) -> Path:
    ext = _ext(tmp)
    if name:
        mark(sheet, ext / "claude_dietary_labels" / name, **mark_kw)
    return ext


def test_all_ok_approves_every_rule_and_records_every_row(base, sheet, clone, tmp_path, monkeypatch):
    """AC-11-110 Gate, Recording: a fully marked file, no `wrong`, enough unchanged rows: one approval per rule
    (n_checked = its rows) and one recorded verdict per row (review_id = sha256 of the file, source claude_label)."""
    ext = _gate_ext(tmp_path, sheet)
    review = ext / "claude_dietary_labels" / "spot_check_claude_labels_reviewed.csv"
    reviews, approvals = _stage(ext, clone, tmp_path / "staging", monkeypatch)
    _, _, rows = split(sheet)
    per_rule = Counter(r["rule"] for r in rows)
    assert _approved(approvals) == set(cs.RULES)
    for a in approvals:
        assert int(a["n_checked"]) == per_rule[a["rule"]]
        assert a["review_id"] == hashlib.sha256(review.read_bytes()).hexdigest()
        assert all(str(a[c]).strip() for c in ("label_version", "rule", "review_id", "n_checked", "approved_at"))
    assert {(r["dish_id"], r["rule"]) for r in reviews} == {(r["dish_id"], r["rule"]) for r in rows}
    for r in reviews:
        assert r["verdict"] == "ok" and r["source"] == "claude_label"
        assert r["review_id"] == hashlib.sha256(review.read_bytes()).hexdigest()
        assert r["review_file"] == review.name
        assert r["label_sha256"] == base["by_key"][(r["dish_id"], r["rule"])]["label_sha256"]


def test_no_review_file_approves_nothing(clone, tmp_path, monkeypatch):
    """AC-11-110 Gate: no review file -> no approval."""
    _, approvals = _stage(_ext(tmp_path), clone, tmp_path / "staging", monkeypatch)
    assert approvals == []


def test_the_unmarked_sheet_approves_nothing(sheet, clone, tmp_path, monkeypatch):
    """AC-11-110 Gate: the sheet as written (nothing marked) approves nothing."""
    ext = _ext(tmp_path)
    shutil.copy(sheet, ext / "claude_dietary_labels" / SHEET)
    _, approvals = _stage(ext, clone, tmp_path / "staging", monkeypatch)
    assert approvals == []


def test_a_partly_marked_file_approves_nothing(sheet, clone, tmp_path, monkeypatch):
    """AC-11-110 Gate: approved only when every row of the file is marked."""
    _, _, rows = split(sheet)
    first = (rows[0]["dish_id"], rows[0]["rule"])
    ext = _gate_ext(tmp_path, sheet, verdicts={first: ""})
    _, approvals = _stage(ext, clone, tmp_path / "staging", monkeypatch)
    assert approvals == []


def test_an_edited_label_hash_on_the_sheet_blocks_its_rule(sheet, clone, tmp_path, monkeypatch):
    """AC-11-110 Gate: every R row's label_sha256 must equal the current stored row."""
    def edit(rows):
        r = next(x for x in rows if x["rule"] == "tree_nut_free")
        r["label_sha256"] = "0" * 64
    ext = _gate_ext(tmp_path, sheet, edit=edit)
    _, approvals = _stage(ext, clone, tmp_path / "staging", monkeypatch)
    assert "tree_nut_free" not in _approved(approvals)


def test_a_label_changed_since_the_sheet_blocks_its_rule(base, sheet, clone, tmp_path, monkeypatch):
    """AC-11-110 Gate, AC-11-67: an `ok` counts only while the label hash is unchanged: a newer delivery of one pair
    on the sheet keeps its rule's batch unapproved."""
    _, _, rows = split(sheet)
    r = next(x for x in rows if x["rule"] == "dairy_free")
    stored = base["by_key"][(r["dish_id"], "dairy_free")]
    newer = cs.label(r["dish_id"], "dairy_free", sha={r["dish_id"]: stored["input_sha256"]},
                     reason_a="ingredient list has no milk; no butter or cream in the preparation")
    cs.execute(clone, "update raw.dietary_claude_labels set reason_a = %s, label_sha256 = %s "
                      "where dish_id = %s and rule = 'dairy_free'", (newer["reason_a"], newer["label_sha256"],
                                                                     r["dish_id"]))
    ext = _gate_ext(tmp_path, sheet)
    _, approvals = _stage(ext, clone, tmp_path / "staging", monkeypatch)
    assert "dairy_free" not in _approved(approvals)
    assert "egg_free" in _approved(approvals)


def test_fewer_rows_than_the_threshold_block_the_rule(sheet, clone, tmp_path, monkeypatch):
    """AC-11-110 Gate: R needs at least min(K, candidates of R) rows."""
    def edit(rows):
        drop = next(x for x in rows if x["rule"] == "sesame_free")
        return [x for x in rows if x is not drop]
    ext = _gate_ext(tmp_path, sheet, edit=edit)
    _, approvals = _stage(ext, clone, tmp_path / "staging", monkeypatch)
    assert "sesame_free" not in _approved(approvals)
    assert "peanut_free" in _approved(approvals)


def test_one_wrong_blocks_only_its_rule_also_after_the_file_is_deleted(sheet, clone, tmp_path, monkeypatch):
    """AC-11-110 Gate, Block: one `wrong` blocks its rule's batch and no other; once recorded it blocks for good, also
    after the review file is deleted and a new all-ok file is reviewed."""
    _, _, rows = split(sheet)
    bad = next((x["dish_id"], x["rule"]) for x in rows if x["rule"] == "tree_nut_free")
    ext = _gate_ext(tmp_path / "1", sheet, verdicts={bad: "wrong"})
    reviews, approvals = _stage(ext, clone, tmp_path / "staging1", monkeypatch)
    assert _approved(approvals) == set(cs.RULES) - {"tree_nut_free"}
    assert any((r["dish_id"], r["rule"], r["verdict"]) == (*bad, "wrong") for r in reviews)
    _load_gate_files(clone, tmp_path / "staging1", tmp_path / "load1")
    assert cs.rows(clone, "select count(*) from raw.dietary_label_reviews where verdict = 'wrong'")[0][0] == 1
    # the file is gone; a new review file marks every row ok
    ext2 = _gate_ext(tmp_path / "2", sheet, name="spot_check_claude_labels_reviewed_again.csv")
    _, approvals2 = _stage(ext2, clone, tmp_path / "staging2", monkeypatch)
    assert "tree_nut_free" not in _approved(approvals2)
    assert "egg_free" in _approved(approvals2)


@pytest.mark.parametrize("bad_hash", ["not-a-hash", "", "0" * 63])
def test_a_wrong_with_a_malformed_label_hash_refuses_the_file_and_blocks_for_good(sheet, clone, tmp_path,
                                                                                    monkeypatch, bad_hash):
    """AC-11-110 Recording, Gate, Block [safety] (safety review round 1, finding 3). AC-11-110 does not say what a row
    with a malformed label_sha256 cell does; the coordinator's default for a silent spec: the review file is refused
    and approves nothing. Block says a recorded `wrong` blocks its batch (label_version, rule) for good, so the
    `wrong` of that row must outlive the file (as composition keeps the `wrong` rows of refused files, AC-11-88):
    after the file is deleted and a new all-ok file is reviewed, that rule's batch is still not approved, while
    another rule's batch is."""
    _, _, rows = split(sheet)
    bad = next((x["dish_id"], x["rule"]) for x in rows if x["rule"] == "tree_nut_free")

    def edit(rs):
        r = next(x for x in rs if (x["dish_id"], x["rule"]) == bad)
        r["label_sha256"] = bad_hash

    ext = _gate_ext(tmp_path / "1", sheet, verdicts={bad: "wrong"}, edit=edit)
    _, approvals = _stage(ext, clone, tmp_path / "staging1", monkeypatch)
    assert approvals == [], "a review file with a malformed label_sha256 approves nothing"
    _load_gate_files(clone, tmp_path / "staging1", tmp_path / "load1")
    # the file is gone; a new review file marks every row ok
    ext2 = _gate_ext(tmp_path / "2", sheet, name="spot_check_claude_labels_reviewed_again.csv")
    _, approvals2 = _stage(ext2, clone, tmp_path / "staging2", monkeypatch)
    assert "tree_nut_free" not in _approved(approvals2), "the malformed-hash `wrong` was forgotten with its file"
    assert "egg_free" in _approved(approvals2)


def test_recording_is_append_only_and_a_second_run_adds_no_row(sheet, clone, tmp_path, monkeypatch):
    """AC-11-110 Recording: the verdicts are appended once; the same file staged and loaded again adds no row."""
    ext = _gate_ext(tmp_path, sheet)
    _stage(ext, clone, tmp_path / "s1", monkeypatch)
    _load_gate_files(clone, tmp_path / "s1", tmp_path / "l1")
    q = ("select dish_id, rule, label_version, label_sha256, verdict, review_id, review_file, recorded_at::text, "
         "source from raw.dietary_label_reviews order by dish_id, rule, review_id")
    first = cs.rows(clone, q)
    assert len(first) == len(split(sheet)[2])
    _stage(ext, clone, tmp_path / "s2", monkeypatch)
    _load_gate_files(clone, tmp_path / "s2", tmp_path / "l2")
    assert cs.rows(clone, q) == first


# ------------------------------------------------------------------------------------------------ the report


def test_status_before_any_check_says_no_rows_checked(base, tmp_path):
    """AC-11-111: with no batch checked, every rule prints the n = 0 line."""
    r = label_cli("claude-status", "--external-dir", str(_ext(tmp_path)), "--database-url", base["url"])
    assert r.returncode == 0, r.stderr[-2000:]
    assert len(re.findall(r"no rows checked: no `?compatible`? label applied", r.stdout)) >= len(cs.RULES)


def test_status_after_the_gate_prints_bounds_agreement_and_counts(sheet, clone, tmp_path, monkeypatch):
    """AC-11-111: per rule the bound of its n, the pooled bound with its caveat, the agreement of the two passes with
    its Wilson interval (soy_free: 6 of 7 rows agree), the combined_why counts, the identical-reason count and the
    visible-dish counts; counts, dish ids and names only."""
    claude = _claude()
    ext = _gate_ext(tmp_path, sheet)
    _stage(ext, clone, tmp_path / "s", monkeypatch)
    _load_gate_files(clone, tmp_path / "s", tmp_path / "l")
    r = label_cli("claude-status", "--external-dir", str(ext), "--database-url", clone)
    assert r.returncode == 0, r.stderr[-2000:]
    out = r.stdout
    assert claude.upper_bound_text(K) in out
    assert claude.upper_bound_text(len(SOY_CANDIDATES)) in out
    assert re.search(r"0 of 123: below 2\.4 %, not zero", out), "pooled bound on 12 x 10 + 3 rows"
    assert re.search(r"one error rate", out, re.I)
    lo, hi = claude.wilson_interval(6, 7)
    assert re.search(r"85\.7|0\.857|6 of 7", out), "soy_free agreement"
    assert f"{100 * lo:.1f}" in out or f"{lo:.3f}" in out
    assert f"{100 * hi:.1f}" in out or f"{hi:.3f}" in out
    for why in ("agreed", "disagree", "evidence_missing"):
        assert why in out
    assert re.search(r"identical", out, re.I) and re.search(r"visible", out, re.I)
    assert "@" not in out


def test_status_reports_per_label_version_and_counts_an_approved_later_version(base, clone, tmp_path):
    """AC-11-111 (correctness review round 1, finding 4): the report is per batch (label_version, rule). A `wrong` on
    V1 of tree_nut_free blocks V1 only; V2 of the same rule, approved with its reviewed rows and applied, shows as
    approved and counts in the pooled bound."""
    claude = _claude()
    v1_row = next(r for r in base["labels"] if r["rule"] == "tree_nut_free" and r["dish_id"] == cs.CHINA[0])
    cs.insert_review(clone, v1_row, "wrong", review_id="c" * 64)
    v2 = []
    for r in base["labels"]:
        if r["rule"] == "tree_nut_free":
            n = {**r, "label_version": cs.V2}
            n["label_sha256"] = cs.label_sha256(n)
            v2.append(n)
            cs.execute(clone, "update raw.dietary_claude_labels set label_version = %s, label_sha256 = %s "
                              "where dish_id = %s and rule = 'tree_nut_free'", (cs.V2, n["label_sha256"], r["dish_id"]))
    cs.insert_approvals(clone, cs.V2, ("tree_nut_free",), review_id="d" * 64, labels=v2)
    n_v2 = sum(1 for r in v2 if r["status_a"] == r["status_b"] == "compatible")
    cs.rebuild_and_publish(clone)
    applied = cs.derived(clone)[(cs.CHINA[1], "tree_nut_free")]
    assert applied == ("compatible", "claude_label", cs.V2), applied
    r = label_cli("claude-status", "--external-dir", str(_ext(tmp_path)), "--database-url", clone)
    assert r.returncode == 0, r.stderr[-2000:]
    lines = r.stdout.splitlines()
    v1 = [ln for ln in lines if "tree_nut_free" in ln and cs.V1 in ln]
    v2_lines = [ln for ln in lines if "tree_nut_free" in ln and cs.V2 in ln]
    assert v1 and all(re.search(r"blocked|wrong 1", ln) for ln in v1), v1
    assert v2_lines, "no report line for (V2, tree_nut_free)"
    assert any(re.search(r"approved:? (yes|true)", ln) and "blocked" not in ln for ln in v2_lines), \
        v2_lines
    assert any(claude.upper_bound_text(n_v2) in ln for ln in v2_lines), (n_v2, v2_lines)
    assert re.search(rf"0 of {n_v2}: below", next(ln for ln in lines if re.search(r"one error rate", ln, re.I))), \
        "the pooled bound counts the approved V2 batch (the only approved batch here)"
