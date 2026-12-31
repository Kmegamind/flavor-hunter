"""#431: the Claude label delivery, its loader and the migration (AC-11-108) [safety].

Contract these tests assume (named by the spec or proposed by the test writer, see .agent-handoff/431/tests.md):

- CLI `flavor-pipeline load-claude-labels --labels <csv> --manifest <file> --inputs <inputs.json>
  [--database-url URL]`: exit 0 on an accepted delivery, exit 1 with the first problem on stderr otherwise, nothing
  written;
- `inputs.json` is a JSON array of dish objects (as `python -m flavor_pipeline.label claude-inputs` writes it);
- `manifest.json`: `label_version`, `labels_sha256`, `row_count`, `inputs_sha256`, `pass_a`, `pass_b`;
- one migration `supabase/migrations/<version>_dietary_claude_labels.sql`, version newer than 20261229200100, that
  adds `raw.dietary_claude_labels`, `raw.dietary_label_reviews`, `raw.dietary_label_batch_approvals` and the
  `claude_label` status source;
- `flavor-pipeline load` never truncates `raw.dietary_claude_labels` (it is written only by this loader).

The fixture delivery is written here from the synthetic scenario of claude_label_scenario.py (invented data only):
three pending dishes, every pair of their rules_to_label, input hashes by the formula of AC-11-107.
"""

from __future__ import annotations

import csv
import hashlib
import json
import re
import shutil
import uuid
from pathlib import Path

import claude_label_scenario as cs
import psycopg
import pytest
from conftest import STAGING_FIXTURES

from flavor_pipeline import cli
from flavor_pipeline.migrate import MIGRATIONS_DIR

# one xdist worker per module (`--dist loadgroup`), so its module-scoped databases are built once
pytestmark = pytest.mark.xdist_group("claude_labels_load")
REPO = Path(__file__).resolve().parents[2]
TABLE = "raw.dietary_claude_labels"
CSV_COLUMNS = ["dish_id", "rule", "status_a", "reason_a", "status_b", "reason_b", "input_sha256", "label_version"]
TABLE_COLUMNS = [*CSV_COLUMNS, "label_sha256", "source", "_loaded_at"]
REVIEW_COLUMNS = ["dish_id", "rule", "label_version", "label_sha256", "verdict", "review_id", "review_file",
                  "recorded_at", "source"]
APPROVAL_COLUMNS = ["label_version", "rule", "review_id", "n_checked", "approved_at"]
LAST_MIGRATION_BEFORE = "20261229200100"
DISHES = ("T-P001/ref", "T-P002/ref", "T-P003/ref")
FISH_BALLS = cs.FISH_BALLS  # pending, fish_free not_compatible from evidence: not in its rules_to_label
LEGACY = "T-7/ref"  # a legacy catalog dish: never in scope


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.fixture(scope="module")
def base(tmp_path_factory):
    """The scenario built and published, no dish switched (every relabel-era dish is pending, so in scope)."""
    admin = cs.admin_or_skip()
    name, url, _ = cs.build_base(admin, tmp_path_factory.mktemp("cll_base"), "cllbase", switched=())
    try:
        assert cs.table_exists(url, TABLE), f"{TABLE} (AC-11-108 Migration) does not exist yet"
        yield {"admin": admin, "name": name, "url": url, "sha": cs.expected_input_sha(url),
               "unknown": cs.unknown_rules(url)}
    finally:
        cs.drop_db(admin, name)


@pytest.fixture
def db(base):
    """A fresh copy of the base for a test that writes."""
    name, url = cs.new_db(base["admin"], "cllc", template=base["name"])
    try:
        yield url
    finally:
        cs.drop_db(base["admin"], name)


def _inputs_rows(base, dishes=DISHES) -> list[dict]:
    out = []
    facts = {d: (n, r, m) for d, n, r, m in cs.rows(base["url"], "select dish_id, canonical_name, region, meal_role "
                                                                 "from marts.dim_dish")}
    for d in dishes:
        n, r, m = facts[d]
        out.append({"dish_id": d, "canonical_name": n, "variant_label": None, "version_note": None,
                    "country_code": None, "region": r, "meal_role": m, "flavour_grammar": {},
                    "hidden_ingredient_risks": None, "removed_by_rule": None,
                    # a legacy dish has no unknown rules of its own here: the test sets its rules_to_label
                    "rules_to_label": base["unknown"].get(d, []), "input_sha256": base["sha"].get(d, "9" * 64)})
    return out


def _label_rows(inputs: list[dict], version: str = cs.V1) -> list[dict]:
    out = []
    for x in inputs:
        for rule in x["rules_to_label"]:
            r = cs.label(x["dish_id"], rule, "compatible", "unknown", sha={x["dish_id"]: x["input_sha256"]},
                         version=version)
            out.append({k: r[k] for k in CSV_COLUMNS})
    return out


def make_delivery(dest: Path, base, *, inputs=None, labels=None, edit_rows=None, edit_manifest=None,
                  header=None, version: str = cs.V1, raw_labels_text: str | None = None) -> tuple[Path, Path, Path]:
    """Write inputs.json, labels.csv and manifest.json into `dest` (outside the repo) and return (labels, manifest,
    inputs). Edits apply before the hashes and the row count are written, so the edited delivery passes every check
    but the one it is about; `edit_manifest(m)` runs last."""
    dest.mkdir(parents=True, exist_ok=True)
    inputs = inputs if inputs is not None else _inputs_rows(base)
    rows = labels if labels is not None else _label_rows(inputs, version)
    if edit_rows is not None:
        rows = edit_rows(rows) or rows
    p_in, p_lab, p_man = dest / "inputs.json", dest / "labels.csv", dest / "manifest.json"
    p_in.write_text(json.dumps(inputs, ensure_ascii=False, indent=1), encoding="utf-8")
    if raw_labels_text is not None:
        p_lab.write_text(raw_labels_text, encoding="utf-8")
    else:
        cols = header or CSV_COLUMNS
        with p_lab.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore", lineterminator="\n")
            w.writeheader()
            w.writerows(rows)
    m = {"label_version": version, "labels_sha256": _sha(p_lab), "row_count": len(rows),
         "inputs_sha256": _sha(p_in), "pass_a": "session-a-2026-12-30", "pass_b": "session-b-2026-12-30"}
    if edit_manifest is not None:
        edit_manifest(m)
    p_man.write_text(json.dumps(m, indent=1), encoding="utf-8")
    return p_lab, p_man, p_in


def _run(url: str, lab: Path, man: Path, inp: Path, capsys) -> tuple[int, str, str]:
    code = cli.main(["load-claude-labels", "--labels", str(lab), "--manifest", str(man), "--inputs", str(inp),
                     "--database-url", url])
    out = capsys.readouterr()
    return code, out.out, out.err


def _table(url: str) -> list[tuple]:
    return cs.rows(url, f"select {', '.join(TABLE_COLUMNS[:-1])}, _loaded_at::text from {TABLE} "
                        "order by dish_id, rule")


def _refused(base, tmp_path, capsys, pattern: str, **kw) -> None:
    """The delivery is refused: exit 1, the problem named on stderr, the table unchanged (empty)."""
    before = _table(base["url"])
    code, out, err = _run(base["url"], *make_delivery(tmp_path / "d", base, **kw), capsys)
    assert code == 1, f"accepted (exit {code}): {out[-500:]}"
    assert re.search(pattern, err, re.I), f"stderr does not name the problem ({pattern}): {err[-500:]}"
    assert _table(base["url"]) == before == []


# ------------------------------------------------------------------------------------------------ migration


def _migration() -> Path:
    files = sorted(MIGRATIONS_DIR.glob("*_dietary_claude_labels.sql"))
    assert len(files) == 1, f"expected one migration *_dietary_claude_labels.sql, found {files}"
    return files[0]


def test_one_migration_newer_than_every_other():
    """AC-11-108 Migration: one migration, newer than every migration on main (last 20261229200100)."""
    m = _migration()
    version = m.name.split("_", 1)[0]
    assert version > LAST_MIGRATION_BEFORE
    others = [p.name.split("_", 1)[0] for p in MIGRATIONS_DIR.glob("*.sql") if p != m]
    assert all(version > v for v in others), "the migration must be the newest"


def test_migration_adds_and_changes_no_existing_row():
    """AC-11-108 Migration: it adds the three raw tables and the claude_label status source and changes no existing
    row (no update, delete or truncate statement)."""
    text = re.sub(r"--[^\n]*", "", _migration().read_text(encoding="utf-8")).lower()
    for t in ("raw.dietary_claude_labels", "raw.dietary_label_reviews", "raw.dietary_label_batch_approvals"):
        assert f"create table {t}" in text, t
    assert "claude_label" in text
    assert not re.search(r"^\s*(update|delete\s+from|truncate)\b", text, re.M)


def _columns(url: str, table: str) -> list[str]:
    s, t = table.split(".")
    return [r[0] for r in cs.rows(url, "select column_name from information_schema.columns where table_schema = %s "
                                       "and table_name = %s order by ordinal_position", (s, t))]


def test_tables_have_the_named_columns_all_not_null(base):
    """AC-11-108 Table, AC-11-110 Recording and Gate: the named columns, every one not null (allowed null rate 0)."""
    for table, cols in ((TABLE, TABLE_COLUMNS), ("raw.dietary_label_reviews", REVIEW_COLUMNS),
                        ("raw.dietary_label_batch_approvals", APPROVAL_COLUMNS)):
        got = _columns(base["url"], table)
        assert set(cols) <= set(got), (table, sorted(set(cols) - set(got)))
        s, t = table.split(".")
        nullable = [r[0] for r in cs.rows(base["url"], "select column_name from information_schema.columns where "
                                                       "table_schema = %s and table_name = %s and is_nullable = 'YES'",
                                          (s, t))]
        assert not set(cols) & set(nullable), (table, nullable)


@pytest.mark.parametrize(("column", "value"), [
    ("rule", "kosher"), ("status_a", "maybe"), ("status_b", "yes"), ("source", "llm_draft"), ("dish_id", ""),
])
def test_label_table_checks_refuse_values_outside_the_lists(db, column, value):
    """AC-11-108 Table: table checks refuse a rule or status outside the lists, another source or a blank id."""
    r = cs.label("T-P001/ref", "tree_nut_free", sha={"T-P001/ref": "a" * 64})
    r = {**r, "source": "claude_label", column: value}
    with pytest.raises(psycopg.errors.CheckViolation):
        cs.execute(db, "insert into raw.dietary_claude_labels (dish_id, rule, status_a, reason_a, status_b, reason_b, "
                       "input_sha256, label_version, label_sha256, source) values (%(dish_id)s, %(rule)s, "
                       "%(status_a)s, %(reason_a)s, %(status_b)s, %(reason_b)s, %(input_sha256)s, %(label_version)s, "
                       "%(label_sha256)s, %(source)s)", r)


def test_reviews_are_append_only(db):
    """AC-11-110 Recording: raw.dietary_label_reviews refuses update, delete and truncate; verdict is ok or wrong."""
    r = cs.label("T-P001/ref", "tree_nut_free", sha={"T-P001/ref": "a" * 64})
    cs.insert_review(db, r, "ok")
    for stmt in ("update raw.dietary_label_reviews set verdict = 'wrong'", "delete from raw.dietary_label_reviews",
                 "truncate raw.dietary_label_reviews"):
        with pytest.raises(psycopg.Error):
            cs.execute(db, stmt)
    with pytest.raises(psycopg.errors.CheckViolation):
        cs.insert_review(db, {**r, "dish_id": "T-P002/ref"}, "fine")
    assert cs.rows(db, "select count(*) from raw.dietary_label_reviews")[0][0] == 1


def test_dish_dietary_status_source_allows_claude_label(base):
    """AC-11-108 Migration: claude_label joins the public.dish_dietary.status_source check; the old values stay."""
    defs = " ".join(r[0] for r in cs.rows(
        base["url"], "select pg_get_constraintdef(oid) from pg_constraint "
                     "where conrelid = 'public.dish_dietary'::regclass and contype = 'c'"))
    for v in ("label", "ingredients", "implied", "llm_draft", "claude_label"):
        assert f"'{v}'" in defs, v


# ------------------------------------------------------------------------------------------------ refusals


def test_refuses_a_path_git_would_commit(base, tmp_path, capsys):
    """AC-11-108 Loader: a path git would commit (inside the repo and not git-ignored) is refused."""
    inside = REPO / "pipeline" / f"tmp_claude_delivery_{uuid.uuid4().hex[:6]}"
    try:
        lab, man, inp = make_delivery(inside, base)
        code, _, err = _run(base["url"], lab, man, inp, capsys)
        assert code == 1 and re.search(r"git|commit", err, re.I), err
        assert _table(base["url"]) == []
    finally:
        shutil.rmtree(inside, ignore_errors=True)


def test_refuses_a_labels_sha256_mismatch(base, tmp_path, capsys):
    _refused(base, tmp_path, capsys, r"sha256|labels", edit_manifest=lambda m: m.update(labels_sha256="0" * 64))


def test_refuses_an_inputs_sha256_mismatch(base, tmp_path, capsys):
    _refused(base, tmp_path, capsys, r"sha256|inputs", edit_manifest=lambda m: m.update(inputs_sha256="0" * 64))


def test_refuses_a_row_count_mismatch(base, tmp_path, capsys):
    _refused(base, tmp_path, capsys, r"row.?count|rows", edit_manifest=lambda m: m.update(row_count=m["row_count"] + 1))


def test_refuses_a_label_version_that_differs_from_the_manifest(base, tmp_path, capsys):
    def edit(rows):
        rows[3]["label_version"] = "claude-2026-12-30.2"
    _refused(base, tmp_path, capsys, r"label_version", edit_rows=edit)


@pytest.mark.parametrize("passes", [("same", "same"), ("session-a", ""), ("", "session-b"), ("  ", "session-b")])
def test_refuses_equal_or_blank_pass_ids(base, tmp_path, capsys, passes):
    """AC-11-108 Loader, AC-11-109 Two passes: pass_a and pass_b are two different non-blank ids."""
    _refused(base, tmp_path, capsys, r"pass", edit_manifest=lambda m: m.update(pass_a=passes[0], pass_b=passes[1]))


def test_refuses_a_repeated_pair(base, tmp_path, capsys):
    def edit(rows):
        rows.append(dict(rows[0]))
    _refused(base, tmp_path, capsys, r"repeat|duplicate|twice", edit_rows=edit)


@pytest.mark.parametrize(("column", "value"), [("rule", "kosher"), ("status_a", "maybe"), ("status_b", "Compatible")])
def test_refuses_a_rule_or_status_outside_the_lists(base, tmp_path, capsys, column, value):
    def edit(rows):
        rows[0][column] = value
    _refused(base, tmp_path, capsys, rf"{column.split('_')[0]}|{value}", edit_rows=edit)


@pytest.mark.parametrize(("reason", "why"), [
    ("", "blank"), ("   ", "blank"), ("no nuts", "short"), ("x" * 241, "long"),
    ("ingredient list has no nut;\nno nut in the sauce", "line break"),
])
def test_refuses_a_bad_reason(base, tmp_path, capsys, reason, why):
    """AC-11-108 Files: a reason is one line of plain English, 10 to 240 characters."""
    def edit(rows):
        rows[1]["reason_b"] = reason
    _refused(base, tmp_path, capsys, r"reason", edit_rows=edit)


def test_accepts_reasons_of_exactly_10_and_240_characters(db, base, tmp_path, capsys):
    def edit(rows):
        rows[0]["reason_a"] = "no nut: ok"  # 10 characters
        rows[1]["reason_b"] = "y" * 240
    code, _, err = _run(db, *make_delivery(tmp_path / "d", base, edit_rows=edit), capsys)
    assert code == 0, err


def test_refuses_a_pair_not_in_rules_to_label(base, tmp_path, capsys):
    """AC-11-108 Loader: a pair not in that dish's rules_to_label in inputs.json is refused."""
    inputs = _inputs_rows(base)
    first = inputs[0]
    dropped = first["rules_to_label"][0]
    rows = _label_rows(inputs)
    first["rules_to_label"] = first["rules_to_label"][1:]
    _refused(base, tmp_path, capsys, rf"rules_to_label|{dropped}", inputs=inputs, labels=rows)


def test_refuses_a_missing_pair_of_rules_to_label(base, tmp_path, capsys):
    def edit(rows):
        return rows[1:]
    _refused(base, tmp_path, capsys, r"rules_to_label|missing|no row", edit_rows=edit)


def test_refuses_an_input_sha256_that_differs_from_inputs_json(base, tmp_path, capsys):
    def edit(rows):
        rows[2]["input_sha256"] = "5" * 64
    _refused(base, tmp_path, capsys, r"input_sha256", edit_rows=edit)


def test_refuses_a_dish_not_in_scope_in_the_database(base, tmp_path, capsys):
    """AC-11-108 Loader, AC-11-107 Scope: a legacy catalog dish is never in scope, even when inputs.json lists it."""
    inputs = _inputs_rows(base, dishes=(*DISHES, LEGACY))
    inputs[-1]["rules_to_label"] = ["soy_free"]
    _refused(base, tmp_path, capsys, rf"scope|{re.escape(LEGACY)}", inputs=inputs)


@pytest.mark.parametrize("header", [
    [*CSV_COLUMNS, "extra"], [c for c in CSV_COLUMNS if c != "reason_b"],
])
def test_refuses_a_labels_file_without_exactly_the_columns(base, tmp_path, capsys, header):
    """AC-11-108 Files: labels.csv has exactly the named columns."""
    _refused(base, tmp_path, capsys, r"column|header", header=header)


def test_refuses_a_blank_cell(base, tmp_path, capsys):
    """AC-11-108 Files: each column non-blank on every row."""
    def edit(rows):
        rows[0]["dish_id"] = " "
    _refused(base, tmp_path, capsys, r"blank|empty|dish_id", edit_rows=edit)


# ------------------------------------------------------------------------------------------------ accepted


def test_an_accepted_delivery_writes_the_rows_with_their_hash(db, base, tmp_path, capsys):
    """AC-11-108 Table: one row per pair, the labels.csv columns plus label_sha256 (sha256 of the JSON array of the
    eight fields, no spaces, no ASCII escaping), source claude_label and _loaded_at, none null."""
    lab, man, inp = make_delivery(tmp_path / "d", base)
    code, _, err = _run(db, lab, man, inp, capsys)
    assert code == 0, err
    with lab.open(newline="", encoding="utf-8") as f:
        delivered = list(csv.DictReader(f))
    got = {(r[0], r[1]): r for r in _table(db)}
    assert len(got) == len(delivered)
    for d in delivered:
        r = got[(d["dish_id"], d["rule"])]
        assert list(r[:8]) == [d[c] for c in CSV_COLUMNS]
        assert r[8] == cs.label_sha256(d)
        assert r[9] == "claude_label"
        assert all(v is not None for v in r)


def test_label_sha256_keeps_non_ascii_text_unescaped(db, base, tmp_path, capsys):
    """AC-11-108 Table: the hash is over the UTF-8 text with no ASCII escaping."""
    def edit(rows):
        rows[0]["reason_a"] = "ingredient list has no nut; no nut in the cr\u00e8me sauce"
    lab, man, inp = make_delivery(tmp_path / "d", base, edit_rows=edit)
    code, _, err = _run(db, lab, man, inp, capsys)
    assert code == 0, err
    with lab.open(newline="", encoding="utf-8") as f:
        first = next(csv.DictReader(f))
    got = cs.rows(db, f"select label_sha256 from {TABLE} where dish_id = %s and rule = %s",
                  (first["dish_id"], first["rule"]))[0][0]
    escaped = hashlib.sha256(json.dumps([first[c] for c in CSV_COLUMNS], separators=(",", ":")).encode()).hexdigest()
    assert got == cs.label_sha256(first) != escaped


def test_loading_the_same_files_twice_changes_nothing(db, base, tmp_path, capsys):
    """AC-11-108 Table: loading the same files twice leaves the table byte-identical."""
    files = make_delivery(tmp_path / "d", base)
    assert _run(db, *files, capsys)[0] == 0
    first = _table(db)
    assert _run(db, *files, capsys)[0] == 0
    assert _table(db) == first


def test_a_newer_delivery_replaces_only_its_pairs(db, base, tmp_path, capsys):
    """AC-11-108 Table: a row of a newer delivery replaces the row of the same pair; other rows stay as they were."""
    assert _run(db, *make_delivery(tmp_path / "d1", base), capsys)[0] == 0
    first = {(r[0], r[1]): r for r in _table(db)}
    one = _inputs_rows(base, dishes=DISHES[:1])
    assert _run(db, *make_delivery(tmp_path / "d2", base, inputs=one, version=cs.V2), capsys)[0] == 0
    after = {(r[0], r[1]): r for r in _table(db)}
    assert set(after) == set(first)
    for key, r in after.items():
        if key[0] == DISHES[0]:
            assert r[7] == cs.V2, key
        else:
            assert r == first[key], key


def _first(rows: list[dict], field: str, value: str) -> None:
    rows[0][field] = value


SAME_VERSION_CHANGES = {
    # name -> edit of the second delivery's rows (same label_version as the stored rows)
    "status_a": lambda rows: _first(rows, "status_a", "not_compatible"),
    "status_b": lambda rows: _first(rows, "status_b", "compatible"),  # pass b's status
    "reason_a": lambda rows: _first(rows, "reason_a", "ingredient list has no nut in the standard preparation"),
    "reason_b": lambda rows: _first(rows, "reason_b", "the recipe has no nut, and no nut in the sauce either"),
}


@pytest.mark.parametrize("change", sorted(SAME_VERSION_CHANGES))
def test_refuses_a_changed_row_under_a_stored_label_version(db, base, tmp_path, capsys, change):
    """AC-11-108 Table, AC-11-110 Gate [safety] (safety review round 1, finding 1): a batch approval covers the rows
    of its label_version as they were checked, so a delivery under a label_version that already has stored rows may
    not change any of them (a fixed batch needs a new label_version and a new sheet, AC-11-110 Block). It is
    refused (exit 1, the label_version named) and the table is unchanged."""
    assert _run(db, *make_delivery(tmp_path / "d1", base), capsys)[0] == 0
    before = _table(db)
    code, out, err = _run(db, *make_delivery(tmp_path / "d2", base, edit_rows=SAME_VERSION_CHANGES[change]), capsys)
    assert code == 1, f"accepted (exit {code}): {out[-500:]}"
    assert re.search(r"label_version|already", err, re.I), err[-500:]
    assert _table(db) == before


def test_refuses_a_new_pair_under_a_stored_label_version(db, base, tmp_path, capsys):
    """AC-11-108, AC-11-110 [safety] (safety review round 1, finding 1): a second delivery under the same
    label_version that adds a pair (a dish relabelled after the first delivery) is refused, so an approval of that
    version never covers a row that was not on its sheet; the table is unchanged."""
    first = _inputs_rows(base, dishes=DISHES[:2])
    assert _run(db, *make_delivery(tmp_path / "d1", base, inputs=first), capsys)[0] == 0
    before = _table(db)
    code, out, err = _run(db, *make_delivery(tmp_path / "d2", base), capsys)  # DISHES[:2] unchanged + DISHES[2]
    assert code == 1, f"accepted (exit {code}): {out[-500:]}"
    assert re.search(r"label_version|already", err, re.I), err[-500:]
    assert _table(db) == before


def test_reloading_identical_files_under_a_stored_label_version_still_succeeds(db, base, tmp_path, capsys):
    """AC-11-108 Table: the refusal above does not touch a byte-identical reload: it succeeds and changes nothing."""
    files = make_delivery(tmp_path / "d", base)
    assert _run(db, *files, capsys)[0] == 0
    before = _table(db)
    code, _, err = _run(db, *files, capsys)
    assert code == 0, err
    assert _table(db) == before


def test_a_pair_no_longer_unknown_is_loaded_and_counted(db, base, tmp_path, capsys):
    """AC-11-108 Loader: a pair whose status is no longer `unknown` in the database is loaded (the derivation ignores
    it, AC-11-107 (c)) and counted in the loader's output."""
    inputs = _inputs_rows(base, dishes=(*DISHES, FISH_BALLS))
    assert "fish_free" not in inputs[-1]["rules_to_label"]
    inputs[-1]["rules_to_label"] = sorted([*inputs[-1]["rules_to_label"], "fish_free"])
    code, out, err = _run(db, *make_delivery(tmp_path / "d", base, inputs=inputs), capsys)
    assert code == 0, err
    assert (FISH_BALLS, "fish_free") in {(r[0], r[1]) for r in _table(db)}
    assert re.search(r"no longer[^\n]*\b1\b|\b1\b[^\n]*no longer", out, re.I), out


# ------------------------------------------------------------------------------------------------ retired versions
# #436, AC-11-108 Loader (rewritten 2026-12-31, coordinator default: stricter only) [safety]: a label_version with no
# stored row but a row in raw.dietary_label_reviews or raw.dietary_label_batch_approvals is retired and refused.

TYPO = "claude-2026-12-30.l"  # a mistyped version name a `wrong` review row was recorded under (AC-11-110 w15)
V3 = "claude-2027-01-02.1"


def _retired(version: str) -> str:
    return (rf"label_version '?{re.escape(version)}'? has review or approval rows but no stored label rows: a retired "
            r"label_version cannot be used again; deliver under a new label_version; nothing was loaded")


def _side_tables(url: str) -> tuple[list[tuple], list[tuple]]:
    return (cs.rows(url, "select dish_id, rule, label_version, label_sha256, verdict, review_id "
                         "from raw.dietary_label_reviews order by 1, 2, 3, 6"),
            cs.rows(url, "select label_version, rule, review_id, n_checked from raw.dietary_label_batch_approvals "
                         "order by 1, 2, 3"))


def _assert_retired_refused(db, files, version: str, capsys) -> None:
    before, side = _table(db), _side_tables(db)
    code, out, err = _run(db, *files, capsys)
    assert code == 1, f"accepted (exit {code}): {out[-500:]}"
    assert re.search(_retired(version), err), f"stderr lacks the retired-version message: {err[-800:]}"
    assert _table(db) == before, "no row may be written"
    assert _side_tables(db) == side, "reviews and approvals unchanged"


def test_r1_a_replaced_version_delivered_again_word_for_word_is_refused(db, base, tmp_path, capsys):
    """AC-11-108 Loader (r1): V1 delivered and approved, every V1 pair replaced under V2, then the V1 files delivered
    again word for word: refused with the retired-version message; the V2 rows and the V1 approval stay."""
    v1 = make_delivery(tmp_path / "d1", base)
    assert _run(db, *v1, capsys)[0] == 0
    cs.insert_approvals(db, cs.V1, ("tree_nut_free",), review_id="b" * 64)
    assert _run(db, *make_delivery(tmp_path / "d2", base, version=cs.V2), capsys)[0] == 0
    assert {r[7] for r in _table(db)} == {cs.V2}, "fixture: every V1 pair replaced under V2"
    _assert_retired_refused(db, v1, cs.V1, capsys)


def test_r2_a_replaced_version_with_a_new_pair_is_refused(db, base, tmp_path, capsys):
    """AC-11-108 Loader (r2): as (r1), with one pair added to the second V1 delivery: refused."""
    first = _inputs_rows(base, dishes=DISHES[:2])
    assert _run(db, *make_delivery(tmp_path / "d1", base, inputs=first), capsys)[0] == 0
    cs.insert_approvals(db, cs.V1, ("tree_nut_free",), review_id="b" * 64)
    assert _run(db, *make_delivery(tmp_path / "d2", base, inputs=first, version=cs.V2), capsys)[0] == 0
    assert {r[7] for r in _table(db)} == {cs.V2}
    _assert_retired_refused(db, make_delivery(tmp_path / "d3", base), cs.V1, capsys)  # DISHES[:2] + DISHES[2]


def test_r3_a_version_with_only_a_wrong_review_row_is_refused(db, base, tmp_path, capsys):
    """AC-11-108 Loader (r3), AC-11-110 (w15): a version that has only a recorded `wrong` review row (no stored row,
    no approval) is refused."""
    cs.insert_review(db, {"dish_id": DISHES[0], "rule": "tree_nut_free", "label_version": TYPO,
                          "label_sha256": "0" * 64}, "wrong")
    _assert_retired_refused(db, make_delivery(tmp_path / "d", base, version=TYPO), TYPO, capsys)
    assert _table(db) == []


def test_r4_a_version_with_only_an_approval_row_is_refused(db, base, tmp_path, capsys):
    """AC-11-108 Loader (r4): a version that has only an approval row is refused."""
    cs.insert_approvals(db, V3, ("egg_free",), review_id="e" * 64)
    _assert_retired_refused(db, make_delivery(tmp_path / "d", base, version=V3), V3, capsys)
    assert _table(db) == []


def test_r5_a_version_never_seen_is_accepted(db, base, tmp_path, capsys):
    """AC-11-108 Loader (r5): a version in none of the three tables is accepted, also while other versions have
    review and approval rows."""
    cs.insert_review(db, {"dish_id": DISHES[0], "rule": "tree_nut_free", "label_version": TYPO,
                          "label_sha256": "0" * 64}, "wrong")
    cs.insert_approvals(db, V3, ("egg_free",), review_id="e" * 64)
    code, _, err = _run(db, *make_delivery(tmp_path / "d", base, version=cs.V2), capsys)
    assert code == 0, err
    assert _table(db) and {r[7] for r in _table(db)} == {cs.V2}


def test_r6_a_version_with_stored_rows_redelivered_byte_for_byte_is_accepted(db, base, tmp_path, capsys):
    """AC-11-108 Loader (r6): the retired check does not fire while stored rows exist: a version with stored rows,
    an approval and an `ok` review row, delivered again byte for byte, is accepted and nothing changes."""
    files = make_delivery(tmp_path / "d", base)
    assert _run(db, *files, capsys)[0] == 0
    stored = next(r for r in _table(db))
    cs.insert_review(db, {"dish_id": stored[0], "rule": stored[1], "label_version": cs.V1,
                          "label_sha256": stored[8]}, "ok")
    cs.insert_approvals(db, cs.V1, (stored[1],), review_id="b" * 64)
    before, side = _table(db), _side_tables(db)
    code, _, err = _run(db, *files, capsys)
    assert code == 0, err
    assert _table(db) == before and _side_tables(db) == side


@pytest.mark.parametrize("table", ["raw.dietary_label_reviews", "raw.dietary_label_batch_approvals"])
def test_a_missing_review_or_approval_table_is_a_named_error(db, base, tmp_path, capsys, table):
    """AC-11-108 Loader: without raw.dietary_label_reviews or raw.dietary_label_batch_approvals the loader cannot
    check for a retired version: it refuses with an error naming the table and writes nothing."""
    cs.execute(db, f"alter table {table} rename to {table.split('.')[1]}_gone")
    code, out, err = _run(db, *make_delivery(tmp_path / "d", base), capsys)
    assert code == 1, f"accepted (exit {code}): {out[-500:]}"
    assert table in err, f"stderr does not name {table}: {err[-500:]}"
    assert _table(db) == []


def test_flavor_pipeline_load_keeps_the_label_rows(db, base, tmp_path, capsys):
    """AC-11-108: raw.dietary_claude_labels is written only by load-claude-labels; `flavor-pipeline load` (truncate +
    COPY of the staging tables) keeps its rows."""
    from flavor_pipeline.load import load

    assert _run(db, *make_delivery(tmp_path / "d", base), capsys)[0] == 0
    before = _table(db)
    load(db, STAGING_FIXTURES)
    assert _table(db) == before != []
