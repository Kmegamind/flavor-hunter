"""#355: corrections of delivered relabel rows and balanced parentheses in version labels (AC-11-60 [safety]).

Seed side: `data/seed/relabel_corrections.json` holds the 2026-12-27 entries; the catalog seed names EA-KR-042/ref
"Gejang". Load side: `flavor-pipeline load` upserts the file into `raw.relabel_corrections` (a migration; key
`dish_id`; `reason` and `issue` not null; at least one of `canonical_name`, `variant_label`, `merged_into` set) and
refuses a bad file before writing. dbt side: `stg_relabel__dishes` applies the corrections (a set name or label
replaces the delivered one; a merged row and its flavour-source rows leave staging, `dim_dish` and `public.dishes`;
raw keeps them); a correction never changes a `draft_sha256`; the error-severity tests
`assert_variant_label_parentheses_balanced` and the merge-target check (a dbt test whose name starts with
`assert_relabel_correction`) fail on broken copies and pass on the corrections. Live-step guard: the read-only
pre-check counts the user rows that name a dish a correction removes.

Contract assumed by these tests (see .agent-handoff/355/tests.md):
- `flavor_pipeline.load.load(url, staging_dir, ..., relabel_corrections_path=<file>)`; a bad file raises ValueError
  before anything is written;
- the corrections file is a JSON object with `version` and a list of entries (`corrections`);
- `flavor_pipeline.relabel_corrections.removed_dish_user_rows(url) -> dict[str, int]`: for every dish id that
  `raw.relabel_corrections` merges away, the number of rows per `public` table (outside the catalog tables) with a
  dish id or version id column that name it; only tables with a count above 0; read-only.

The scenario uses invented ids (T-CN3 for EA-CN-003, T-KR42 for EA-KR-042). Synthetic fixture data only.
"""

import csv
import json
import os
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_relabel_catalog_safety import _admin_url, _relabel

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt, target_dir
from flavor_pipeline.load import load
from flavor_pipeline.migrate import MIGRATIONS_DIR, migrate

REPO = Path(__file__).resolve().parents[2]
SEED_FILE = REPO / "data/seed/relabel_corrections.json"
CATALOG_SEED = REPO / "data/seed/catalog/dishes.csv"
PARENS = "assert_variant_label_parentheses_balanced"
RUN_ALONE = ("assert_composition_draft_complete", "assert_dietary_draft_never_permissive",
             "assert_catalog_dish_has_country", PARENS)

KEPT = "T-CN3/soupy_sesame_peanut"
MERGED = "T-CN3/overseas"
RENAMED = "T-KR42/yangnyeom"
SPLIT_LABEL = "soupy sesame-peanut (Taiwan"  # the delivered label, split before the delivery
FULL_LABEL = "soupy sesame-peanut (Taiwan, overseas)"
NEW_ROWS = {
    # dish_id -> (concept, canonical_name, variant_label, version_note, is_common_version)
    KEPT: ("T-CN3", "Fixture sesame noodles", SPLIT_LABEL, "Taiwan / overseas style.", "True"),
    MERGED: ("T-CN3", "Fixture sesame noodles", "overseas)", "Invented fragment row.", "False"),
    RENAMED: ("T-KR42", "Ganjang gejang", "yangnyeom", "Invented fixture: spicy marinated crab.", "True"),
}
GRAMMAR = json.dumps({"base": [{"ingredient": "garlic", "prominence": 0.6, "drives": ["umami"]}],
                      "body": [{"ingredient": "steamed greens", "prominence": 0.8, "drives": ["richness"]}],
                      "accent": []})
CORRECTIONS = [
    {"dish_id": KEPT, "variant_label": FULL_LABEL, "reason": "label split at the comma inside parentheses",
     "issue": "#355"},
    {"dish_id": MERGED, "merged_into": KEPT, "reason": "fragment of the split label", "issue": "#355"},
    {"dish_id": RENAMED, "canonical_name": "Gejang", "reason": "concept renamed", "issue": "#355"},
]


def _corrections_file(d: Path, entries: list[dict], version: str = "0.0.1-test") -> Path:
    d.mkdir(parents=True, exist_ok=True)
    p = d / "relabel_corrections.json"
    p.write_text(json.dumps({"version": version, "source": "test", "corrections": entries}), encoding="utf-8")
    return p


def _edit_dishes(header, rows):
    template = next(r for r in rows if r["dish_id"] == "T-N1/ref")
    for dish_id, (concept, name, label, note, common) in NEW_ROWS.items():
        r = dict(template)
        r.update(dish_id=dish_id, concept_id=concept, canonical_name=name, variant_label=label, version_note=note,
                 is_common_version=common, region="China", subregion="", flavour_grammar=GRAMMAR,
                 rubric_version="v2.4")
        rows.append(r)
    return header, rows


def _edit_sources(header, rows):
    template = next(r for r in rows if r["dish_id"] == "T-N1/ref")
    for dish_id in NEW_ROWS:
        r = dict(template)
        r["dish_id"] = dish_id
        rows.append(r)
    return header, rows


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


def _build_and_publish(url: str) -> None:
    assert run_dbt(["build", "--exclude", *RUN_ALONE], url) == 0, "dbt build failed"
    pub.publish(url, gates_exit_code=0)


def _results() -> dict[str, dict]:
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"].split(".")[2]: r for r in results["results"]}


def _test_nodes() -> dict[str, dict]:
    manifest = json.loads((target_dir() / "manifest.json").read_text(encoding="utf-8"))
    return {n["name"]: n for n in manifest["nodes"].values() if n["resource_type"] == "test"}


def _merge_check_names() -> list[str]:
    return sorted(n for n in _test_nodes() if n.startswith("assert_relabel_correction"))


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    """The corrections scenario, loaded with the test corrections file, built and published."""
    rl = _relabel()
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "corr355")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    tmp = tmp_path_factory.mktemp("corr355")
    corrections = _corrections_file(tmp / "seed", CORRECTIONS)
    try:
        migrate(url)
        load(url, STAGING_FIXTURES, relabel_corrections_path=corrections)
        _build_and_publish(url)
        rl.load_relabel(url, *make_relabel_delivery(tmp, edit_dishes=_edit_dishes, edit_sources=_edit_sources))
        _build_and_publish(url)
        yield {"admin": admin, "name": name, "url": url, "corrections": corrections}
    finally:
        _drop(admin, name)


@pytest.fixture
def clone(built):
    name, url = _new_db(built["admin"], "corr355c", template=built["name"])
    try:
        yield url
    finally:
        _drop(built["admin"], name)


# ------------------------------------------------------------------------------- seed files


def _entries(data) -> list[dict]:
    if isinstance(data, list):
        return data
    lists = [v for v in data.values() if isinstance(v, list)]
    assert len(lists) == 1, "the corrections file holds one list of entries"
    return lists[0]


def test_seed_file_holds_the_2026_12_27_entries():
    """AC-11-60: `data/seed/relabel_corrections.json` is versioned and holds exactly the 2026-12-27 entries, one per
    dish id, each with a `reason` and an `issue`."""
    assert SEED_FILE.exists(), f"{SEED_FILE} is missing"
    data = json.loads(SEED_FILE.read_text(encoding="utf-8"))
    assert isinstance(data, dict) and data.get("version"), "the file needs a `version`"
    entries = _entries(data)
    by_id = {e["dish_id"]: e for e in entries}
    assert len(by_id) == len(entries), "one entry per dish id"
    # #373 (AC-11-98, owner question Q2, default: rename) adds EA-JP-N001/ref "Salmon shioyaki"; its own checks are
    # test_q2_corrections_file_holds_the_salmon_shioyaki_entry (test_composition_draft_373.py). If the owner says no
    # rename, drop it from this set too.
    assert set(by_id) == {"EA-CN-003/soupy_sesame_peanut", "EA-CN-003/overseas", "EA-KR-042/yangnyeom",
                          "EA-JP-N001/ref"}
    assert by_id["EA-CN-003/soupy_sesame_peanut"].get("variant_label") == FULL_LABEL
    assert by_id["EA-CN-003/overseas"].get("merged_into") == "EA-CN-003/soupy_sesame_peanut"
    assert by_id["EA-KR-042/yangnyeom"].get("canonical_name") == "Gejang"
    for e in entries:
        assert (e.get("reason") or "").strip() and (e.get("issue") or "").strip(), e["dish_id"]
        assert any(e.get(k) for k in ("canonical_name", "variant_label", "merged_into")), e["dish_id"]


def test_catalog_seed_names_ea_kr_042_ref_gejang():
    """AC-11-60: the catalog row EA-KR-042/ref gets the canonical name "Gejang"; its version label stays
    "soy-marinated"."""
    with CATALOG_SEED.open(newline="", encoding="utf-8") as f:
        row = next(r for r in csv.DictReader(f) if r["dish_id"] == "EA-KR-042/ref")
    assert (row["canonical_name"], row["variant_label"]) == ("Gejang", "soy-marinated")


def test_corrections_migration_exists():
    """AC-11-60: a migration newer than the last one on main adds raw.relabel_corrections."""
    hits = [f for f in sorted(MIGRATIONS_DIR.glob("*.sql"))
            if f.name.split("_", 1)[0] > "20261227440000"
            and "relabel_corrections" in f.read_text(encoding="utf-8").lower()]
    assert hits, "no migration after 20261227440000 adds raw.relabel_corrections"


# ------------------------------------------------------------------------------- load


def test_raw_table_columns_and_key(built):
    """AC-11-60: raw.relabel_corrections, key `dish_id`; `reason` and `issue` not null."""
    url = built["url"]
    cols = dict(_rows(url, "select column_name, is_nullable from information_schema.columns "
                           "where table_schema = 'raw' and table_name = 'relabel_corrections'"))
    assert {c: cols.get(c) for c in ("dish_id", "canonical_name", "variant_label", "merged_into", "reason",
                                     "issue")} == {"dish_id": "NO", "canonical_name": "YES", "variant_label": "YES",
                                                   "merged_into": "YES", "reason": "NO", "issue": "NO"}, cols
    pk = _rows(url, """
        select a.attname from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = 'raw.relabel_corrections'::regclass and i.indisprimary""")
    assert [r[0] for r in pk] == ["dish_id"]


def test_raw_table_check_refuses_an_entry_that_sets_nothing(clone):
    """AC-11-60: a table check that at least one of canonical_name, variant_label, merged_into is set."""
    with psycopg.connect(clone, autocommit=True) as c, pytest.raises(psycopg.errors.IntegrityError):
        c.execute("insert into raw.relabel_corrections (dish_id, reason, issue) values ('T-9/ref', 'r', '#355')")


def test_load_fills_the_raw_table_with_non_null_reason_and_issue(built):
    """AC-11-60, spec rule 4: every entry is a row; `reason` and `issue` are non-null on every row; each of
    `canonical_name`, `variant_label`, `merged_into` is null exactly on the entries that do not set it."""
    rows = _rows(built["url"], "select dish_id, canonical_name, variant_label, merged_into, reason, issue "
                               "from raw.relabel_corrections")
    got = {r[0]: r[1:] for r in rows}
    assert set(got) == {e["dish_id"] for e in CORRECTIONS}
    for e in CORRECTIONS:
        name, label, merged, reason, issue = got[e["dish_id"]]
        assert reason and issue
        assert (name, label, merged) == (e.get("canonical_name"), e.get("variant_label"), e.get("merged_into"))


BAD_FILES = {
    "duplicate_dish_id": [*CORRECTIONS, {"dish_id": RENAMED, "canonical_name": "Other", "reason": "r",
                                         "issue": "#355"}],
    "sets_nothing": [*CORRECTIONS, {"dish_id": "T-9/ref", "reason": "r", "issue": "#355"}],
    "missing_reason": [*CORRECTIONS[:2], {"dish_id": RENAMED, "canonical_name": "Gejang", "issue": "#355"}],
}


@pytest.mark.parametrize("case", sorted(BAD_FILES))
def test_load_refuses_a_bad_corrections_file_before_writing(test_db, tmp_path, case):
    """AC-11-60: a duplicate dish id, an entry setting none of the three fields or a missing `reason` refuses the
    file: `load` raises and `raw.relabel_corrections` keeps what it had (here: the good file's rows)."""
    migrate(test_db)
    good = _corrections_file(tmp_path / "good", CORRECTIONS)
    load(test_db, STAGING_FIXTURES, relabel_corrections_path=good)
    before = sorted(_rows(test_db, "select dish_id, canonical_name, variant_label, merged_into, reason, issue "
                                   "from raw.relabel_corrections"))
    assert len(before) == len(CORRECTIONS)
    bad = _corrections_file(tmp_path / case, BAD_FILES[case])
    with pytest.raises(ValueError):
        load(test_db, STAGING_FIXTURES, relabel_corrections_path=bad)
    after = sorted(_rows(test_db, "select dish_id, canonical_name, variant_label, merged_into, reason, issue "
                                  "from raw.relabel_corrections"))
    assert after == before


# ------------------------------------------------------------------------------- dbt: corrections applied


def test_a_set_label_replaces_the_delivered_one(built):
    """AC-11-60: the corrected `variant_label` replaces the delivered one in staging, dim_dish and public.dishes;
    raw keeps the delivered label."""
    url = built["url"]
    for table in ("staging.stg_relabel__dishes", "marts.dim_dish", "public.dishes"):
        schema, name = table.split(".")
        got = _rows(url, sql.SQL("select variant_label from {} where dish_id = %s").format(
            sql.Identifier(schema, name)).as_string(), (KEPT,))
        assert got == [(FULL_LABEL,)], (table, got)
    assert _rows(url, "select variant_label from raw.relabel_dishes where dish_id = %s", (KEPT,)) == [(SPLIT_LABEL,)]


def test_a_set_canonical_name_replaces_the_delivered_one(built):
    """AC-11-60: the corrected `canonical_name` ("Gejang") replaces the delivered one; raw keeps the delivered name."""
    url = built["url"]
    for table in ("staging.stg_relabel__dishes", "marts.dim_dish", "public.dishes"):
        schema, name = table.split(".")
        got = _rows(url, sql.SQL("select canonical_name from {} where dish_id = %s").format(
            sql.Identifier(schema, name)).as_string(), (RENAMED,))
        assert got == [("Gejang",)], (table, got)
    assert _rows(url, "select canonical_name from raw.relabel_dishes where dish_id = %s", (RENAMED,)) == [
        ("Ganjang gejang",)]


def test_a_merged_row_leaves_staging_the_marts_and_the_app_but_raw_keeps_it(built):
    """AC-11-60: an entry with `merged_into` drops that row and its flavour-source rows from staging, so it is not in
    dim_dish and the publish leaves it out of public.dishes; raw keeps every delivered row."""
    url = built["url"]
    for table in ("staging.stg_relabel__dishes", "staging.stg_relabel__flavour_sources", "marts.dim_dish",
                  "public.dishes", "intermediate.int_composition_draft"):
        schema, name = table.split(".")
        got = _rows(url, sql.SQL("select count(*) from {} where dish_id = %s").format(
            sql.Identifier(schema, name)).as_string(), (MERGED,))
        assert got == [(0,)], table
    for table in ("raw.relabel_dishes", "raw.relabel_flavour_sources"):
        assert _rows(url, f"select count(*) from {table} where dish_id = %s", (MERGED,)) == [(1,)], table
    assert _rows(url, "select count(*) from public.dishes where dish_id = %s", (KEPT,)) == [(1,)]


def test_corrections_never_change_a_draft_sha256(built, clone):
    """AC-11-60, AC-11-55: a correction changes names only, so the kept and renamed dishes have the same
    `draft_sha256` with and without the corrections (an owner `ok` on them still stands)."""
    q = "select dish_id, draft_sha256 from intermediate.int_composition_draft where dish_id = any(%s)"
    with_corr = dict(_rows(built["url"], q, ([KEPT, RENAMED],)))
    assert set(with_corr) == {KEPT, RENAMED}
    with psycopg.connect(clone, autocommit=True) as c:
        c.execute("delete from raw.relabel_corrections")
    _build_and_publish(clone)
    assert dict(_rows(clone, q, ([KEPT, RENAMED],))) == with_corr


# ------------------------------------------------------------------------------- dbt: the two error tests


def test_parentheses_test_is_error_severity_and_passes_with_the_corrections(built):
    url = built["url"]
    code = run_dbt(["test", "--select", PARENS], url)
    nodes = _test_nodes()
    assert PARENS in nodes, f"dbt test {PARENS} not found"
    assert nodes[PARENS]["config"]["severity"].lower() == "error"
    assert _results()[PARENS]["status"] == "pass"
    assert code == 0


def test_parentheses_test_lists_exactly_the_split_rows_without_the_corrections(clone):
    """AC-11-60: on the delivery without the corrections the test fails with exactly the two split rows."""
    with psycopg.connect(clone, autocommit=True) as c:
        c.execute("delete from raw.relabel_corrections")
    _build_and_publish(clone)
    code = run_dbt(["test", "--select", PARENS], clone)
    r = _results()[PARENS]
    assert (r["status"], r["failures"]) == ("fail", 2)
    assert code != 0


@pytest.mark.parametrize("label", ["a (b", "a) (b", "a (b))", "(a"])
def test_parentheses_test_fails_on_a_broken_label(clone, label):
    """AC-11-60: fails when a label closes a parenthesis it has not opened or ends with one still open."""
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute("update raw.relabel_corrections set variant_label = %s where dish_id = %s",
                         (label, KEPT)).rowcount == 1
    assert run_dbt(["run", "--select", "+dim_dish"], clone) == 0
    code = run_dbt(["test", "--select", PARENS], clone)
    assert _results()[PARENS]["status"] == "fail", label
    assert code != 0


def test_merge_target_test_is_error_severity_and_passes_on_the_corrections(built):
    url = built["url"]
    run_dbt(["test", "--select", "test_type:singular"], url)
    names = _merge_check_names()
    assert names, "no dbt test named assert_relabel_correction* (the merge-target check, AC-11-60)"
    nodes = _test_nodes()
    for n in names:
        assert nodes[n]["config"]["severity"].lower() == "error", n
        assert _results()[n]["status"] == "pass", n


MERGE_BROKEN = {
    "target_in_another_concept": f"update raw.relabel_corrections set merged_into = 'T-7/egg' "
                                 f"where dish_id = '{MERGED}'",
    "target_not_a_kept_row": f"update raw.relabel_corrections set merged_into = '{MERGED}' where dish_id = '{MERGED}'",
}
SKIPPED_WARN = "assert_warn_relabel_correction_skipped"


@pytest.mark.parametrize("case", sorted(MERGE_BROKEN))
def test_merge_target_test_fails_on_a_broken_copy(clone, case):
    """AC-11-60: the error test fails when `merged_into` names a dish id that is not a kept row of the same concept
    (another concept's row, or the merged row itself)."""
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute(MERGE_BROKEN[case]).rowcount == 1
    run_dbt(["run", "--select", "+dim_dish"], clone)
    names = _merge_check_names()
    assert names, "no dbt test named assert_relabel_correction*"
    code = run_dbt(["test", "--select", *names], clone)
    assert any(_results().get(n, {}).get("status") == "fail" for n in names), case
    assert code != 0


def test_a_correction_for_an_unknown_dish_id_is_skipped_and_listed_by_the_warn_test(clone):
    """AC-11-60 (e68c730): an entry naming a dish id the relabel does not have is skipped (no row changes) and a
    warn-severity dbt test lists it; the error merge-target test still passes and the build does not fail."""
    q = "select dish_id, canonical_name, variant_label from marts.dim_dish order by dish_id"
    before = _rows(clone, q)
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute("insert into raw.relabel_corrections (dish_id, canonical_name, reason, issue) "
                         "values ('T-NOPE/ref', 'Nothing', 'test', '#355')").rowcount == 1
    assert run_dbt(["build", "--exclude", *RUN_ALONE], clone) == 0, "an unknown dish id must not fail the build"
    assert _rows(clone, q) == before
    names = _merge_check_names()
    assert names, "no dbt test named assert_relabel_correction*"
    nodes = _test_nodes()
    assert SKIPPED_WARN in nodes, f"dbt test {SKIPPED_WARN} not found"
    assert nodes[SKIPPED_WARN]["config"]["severity"].lower() == "warn"
    code = run_dbt(["test", "--select", *names, SKIPPED_WARN], clone)
    results = _results()
    assert {n: results[n]["status"] for n in names} == {n: "pass" for n in names}
    assert (results[SKIPPED_WARN]["status"], results[SKIPPED_WARN]["failures"]) == ("warn", 1)
    assert code == 0


def test_skipped_warn_test_lists_nothing_on_the_corrections(built):
    """AC-11-60: on the corrections of the scenario every entry names a delivered dish: the warn test lists 0."""
    run_dbt(["test", "--select", SKIPPED_WARN], built["url"])
    r = _results()[SKIPPED_WARN]
    assert (r["status"], r["failures"]) == ("pass", 0)


def test_a_corrected_name_that_triggers_a_rule_changes_the_draft_sha256(built, clone):
    """AC-11-60 (e68c730): a correction changes names only, but a corrected canonical name that triggers a
    `description` rule (`carbonara` adds egg) or the hidden-form step changes the draft and so its `draft_sha256`;
    the dish then needs a new owner ok. A name that triggers nothing leaves the hash unchanged (tested above)."""
    q = "select draft_sha256 from intermediate.int_composition_draft where dish_id = %s"
    before = _rows(built["url"], q, (RENAMED,))
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute("update raw.relabel_corrections set canonical_name = 'Fixture carbonara' where dish_id = %s",
                         (RENAMED,)).rowcount == 1
    _build_and_publish(clone)
    assert _rows(clone, q, (RENAMED,)) != before
    names = [r[0] for r in _rows(clone, "select ingredient from intermediate.int_dish_ingredients_draft "
                                        "where dish_id = %s", (RENAMED,))]
    assert "egg" in names, names
    status = _rows(clone, "select status::text from intermediate.int_dietary_derived_draft "
                          "where dish_id = %s and rule = 'egg_free'", (RENAMED,))
    assert status == [("not_compatible",)]


# ------------------------------------------------------------------------------- live-step pre-check


def _precheck():
    try:
        from flavor_pipeline import relabel_corrections
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.relabel_corrections (the AC-11-60 pre-check) does not exist yet: {e}")
    return relabel_corrections.removed_dish_user_rows


def test_precheck_finds_no_user_row_on_a_clean_database(built):
    """AC-11-60 Owner gates: no user row names the merged dish, so the pre-check reports nothing."""
    assert _precheck()(built["url"]) == {}


def test_precheck_counts_user_rows_that_name_a_removed_dish(clone):
    """AC-11-60 Owner gates [stop]: when user rows name EA-CN-003/overseas (here T-CN3/overseas, published before
    the corrections), the read-only pre-check counts them per table, so the live step stops and goes to the owner;
    it changes no row."""
    with psycopg.connect(clone, autocommit=True) as c:
        c.execute("delete from raw.relabel_corrections")
    _build_and_publish(clone)
    assert _rows(clone, "select count(*) from public.dishes where dish_id = %s", (MERGED,)) == [(1,)]
    uid = str(uuid.uuid4())
    with psycopg.connect(clone, autocommit=True) as c:
        c.execute("insert into auth.users (id) values (%s)", (uid,))
        c.execute("insert into public.meal_logs (user_id, dish_id, source) values (%s, %s, 'today')", (uid, MERGED))
        c.execute("insert into public.user_favourites (user_id, position, dish_id) values (%s, 1, %s)", (uid, MERGED))
        for e in CORRECTIONS:
            c.execute("insert into raw.relabel_corrections (dish_id, canonical_name, variant_label, merged_into, "
                      "reason, issue) values (%s, %s, %s, %s, %s, %s)",
                      (e["dish_id"], e.get("canonical_name"), e.get("variant_label"), e.get("merged_into"),
                       e["reason"], e["issue"]))
    snapshot = _rows(clone, "select (select count(*) from public.meal_logs), (select count(*) from "
                            "public.user_favourites), (select count(*) from public.dishes)")
    got = _precheck()(clone)
    assert got.get("public.meal_logs") == 1 and got.get("public.user_favourites") == 1, got
    assert sum(got.values()) >= 2
    assert not [t for t in got if t.split(".")[-1] in ("dishes", "dish_dietary", "dish_ingredients")], got
    assert _rows(clone, "select (select count(*) from public.meal_logs), (select count(*) from "
                        "public.user_favourites), (select count(*) from public.dishes)") == snapshot
