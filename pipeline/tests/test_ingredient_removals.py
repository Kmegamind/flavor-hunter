"""#428: per-dish removal of one ingredient from a delivered relabel grammar item, and its first row, the oyster sauce
of EA-CN-007/clear_bone_broth (docs/features/11-data-model.md AC-11-112; cited by AC-11-55, AC-11-56, AC-11-60,
AC-11-76) [safety].

Three parts:

- The seed file `data/seed/dietary/relabel_ingredient_removals.csv` (dbt seed `relabel_ingredient_removals`, schema
  `seeds`): exactly the 2026-12-30 row of AC-11-112 (decided_by `owner`, coordinator decision 2026-12-30), its
  columns, and the dbt tests that guard it (`assert_ingredient_removal_valid`, error;
  `assert_warn_ingredient_removal_skipped`, warn; `not_null`, a uniqueness test and accepted values on the seed,
  error).
- One throwaway database (`fh_test_*`): the synthetic delivery of draft_scenario.py plus three invented pending rows
  of concept EA-CN-007 (FIXTURE). The rows carry the real dish ids, so the real seed row applies to them as it will on
  live; their grammars are invented, except the one accent item AC-11-112 quotes (no relabel row is copied into git,
  AC-11-51). The scenario is built once with the seed file (`built`) and once on a clone with the seed table emptied
  (`without`, the state before #428), and the two are compared: the item text is replaced in `stg_relabel__dishes`
  only, `raw` is unchanged, only `shellfish_free` of the dish moves (`not_compatible` -> `unknown`), only its
  `draft_sha256` changes, no catalog row changes.
- The owner side on clones of the built scenario: `removed_by_rule` shows the removal, the earlier `wrong` (old hash)
  no longer blocks, the dish is `wrong_fixed` and `removed_add` on the next sheet, an `ok` on the old hash approves
  nothing, a per-dish `ok` on the new hash switches it; a removal on a `source = catalog` dish sends it back to
  `relabel_pending`; broken seed copies fail the error tests; a row for an absent dish id is skipped and listed by the
  warn test.

#435 adds the raw-text checks (5) and (6) of AC-11-112: invented cases, each run through the staging macro and the
error test, the two agreeing (section "raw text" at the end).

Open question Q1 of the #428 spec (confirmed by the coordinator 2026-12-30): an absent dish id is skipped with a warn
test; tests named `test_q1_...`. Synthetic fixture data only.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import shutil
import uuid
from pathlib import Path

import draft_scenario as sc
import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_relabel_catalog_safety import _admin_url, _relabel

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import DBT_DIR, run_dbt, target_dir
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

REPO = Path(__file__).resolve().parents[2]
REMOVALS_FILE = REPO / "data" / "seed" / "dietary" / "relabel_ingredient_removals.csv"
SEED = "relabel_ingredient_removals"
SEED_TABLE = f"seeds.{SEED}"
SEED_NODE = f"seed.flavor_hunter.{SEED}"
VALID_TEST = "assert_ingredient_removal_valid"
SKIP_TEST = "assert_warn_ingredient_removal_skipped"
COLUMNS = ["dish_id", "tier", "item", "remove", "corrected_item", "decided_by", "decided_on", "issue", "reason"]
RUN_ALONE = ("assert_composition_draft_complete", "assert_dietary_draft_never_permissive",
             "assert_catalog_dish_has_country")
PERMISSIVE = sc.PERMISSIVE
NC, UNK = "not_compatible", "unknown"

# ------------------------------------------------------------------------------- the 2026-12-30 row (AC-11-112)

DISH = "EA-CN-007/clear_bone_broth"
REF = "EA-CN-007/ref"
SPLIT = "EA-CN-007/yuanyang_split"
ITEM = "sesame-oil garlic dip with oyster sauce, scallion and cilantro"
CORRECTED = "sesame-oil garlic dip with scallion and cilantro"
REASON = ("The owner marked the draft wrong (composition sheet 2026-12-30, row 17): the version note describes a "
          "sesame-oil garlic dip; the relabel added oyster sauce")
SPEC_ROW = {"dish_id": DISH, "tier": "accent", "item": ITEM, "remove": "oyster sauce", "corrected_item": CORRECTED,
            "decided_by": "owner", "decided_on": "2026-12-30", "issue": "#428", "reason": REASON}
REMOVED_TEXT = f'oyster sauce (ingredient removed, #428: "{ITEM}" -> "{CORRECTED}")'
# AC-11-112 Draft of EA-CN-007/clear_bone_broth: the 13 draft statuses after the removal
EXPECTED_AFTER = {"vegetarian": NC, "vegan": NC, "sesame_free": NC, "pork_free": NC, "halal": NC,
                  "gluten_free": UNK, "dairy_free": UNK, "peanut_free": UNK, "tree_nut_free": UNK, "fish_free": UNK,
                  "egg_free": UNK, "soy_free": UNK, "shellfish_free": UNK}
EXPECTED_BEFORE = {**EXPECTED_AFTER, "shellfish_free": NC}  # oyster sauce was the only shellfish evidence

# ------------------------------------------------------------------------------- the fixture rows (invented grammars)


def _item(ingredient: str, prominence: float, drives: list[str], optional: bool = False) -> dict:
    out: dict = {"ingredient": ingredient, "prominence": prominence, "drives": drives}
    if optional:
        out["optional"] = True
    return out


DISH_GRAMMAR = {
    "base": [_item("pork bone broth", 0.7, ["umami", "richness"])],
    "body": [_item("sliced lamb and napa cabbage", 0.8, ["richness"])],
    "accent": [_item(ITEM, 0.35, ["allium_pungent", "salty"]),
               _item("chopped cilantro", 0.15, ["herbaceous_green"], optional=True)],
}
# dish_id -> (canonical_name, variant_label, version_note, is_common_version, grammar)
FIXTURE: dict[str, tuple[str, str, str, str, dict]] = {
    REF: ("Fixture Chongqing hot pot", "", "Invented fixture row: the spicy tallow broth version.", "True",
          {"base": [_item("beef tallow chili broth", 0.8, ["chili_heat", "richness"])],
           "body": [_item("beef tripe and sliced beef", 0.8, ["richness"])],
           "accent": [_item("garlic and sesame-oil dip", 0.3, ["allium_pungent"])]}),
    DISH: ("Fixture Chongqing hot pot", "clear bone broth",
           "Invented fixture row: a clear bone broth version served with a sesame-oil garlic dip.", "False",
           DISH_GRAMMAR),
    SPLIT: ("Fixture Chongqing hot pot", "yuanyang split",
            "Invented fixture row: half spicy tallow broth, half clear broth.", "False",
            {"base": [_item("beef tallow chili broth", 0.6, ["chili_heat"]), _item("pork bone broth", 0.5, ["umami"])],
             "body": [_item("sliced beef and napa cabbage", 0.8, ["richness"])],
             "accent": [_item("garlic and sesame-oil dip", 0.3, ["allium_pungent"])]}),
}


# The fixture's `T-` dishes already use region China, and assert_region_has_one_parent allows one area prefix per
# region, so the `EA-` rows use a region no `T-` dish has (with a country code, so they can switch). The region plays
# no part in the removal.
FIXTURE_REGION = "Korea"


def _edit_dishes(header, rows):
    header, rows = sc.edit_dishes(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id, (name, label, note, common, grammar) in FIXTURE.items():
        r = dict(template)
        r.update(dish_id=dish_id, concept_id="EA-CN-007", canonical_name=name, region=FIXTURE_REGION,
                 subregion="", variant_label=label, version_note=note, is_common_version=common,
                 flavour_grammar=json.dumps(grammar), rubric_version="v2.4")
        rows.append(r)
    return header, rows


def _edit_sources(header, rows):
    header, rows = sc.edit_sources(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id in FIXTURE:
        r = dict(template)
        r["dish_id"] = dish_id
        rows.append(r)
    return header, rows


def _corrected_grammar() -> dict:
    """The delivered grammar with only the accent item's `ingredient` replaced (AC-11-112 Apply)."""
    g = json.loads(json.dumps(DISH_GRAMMAR))
    g["accent"][0]["ingredient"] = CORRECTED
    return g


# ------------------------------------------------------------------------------- the seed file (no database)


def _file_rows() -> tuple[list[str], list[dict[str, str]]]:
    assert REMOVALS_FILE.exists(), f"{REMOVALS_FILE.relative_to(REPO)} does not exist (AC-11-112 Removals file)"
    with REMOVALS_FILE.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        return list(reader.fieldnames or []), list(reader)


def test_seed_file_has_the_columns_of_the_spec():
    """AC-11-112 Removals file: the columns dish_id, tier, item, remove, corrected_item, decided_by, decided_on, issue
    and reason, in that order."""
    header, _ = _file_rows()
    assert header == COLUMNS


def test_seed_file_holds_exactly_the_2026_12_30_row():
    """AC-11-112 The 2026-12-30 row: the file holds one row, with exactly the values the AC gives (decided_by
    `owner`)."""
    _, rows = _file_rows()
    assert rows == [SPEC_ROW]


def test_seed_file_rows_are_complete_english_and_well_formed():
    """AC-11-112 Removals file (null rate 0): every column non-blank; tier base, body or accent; decided_by owner or
    coordinator; decided_on YYYY-MM-DD; issue `#<number>`; (dish_id, tier, item) unique; English only (ASCII)."""
    _, rows = _file_rows()
    assert rows, "the removals file has no row"
    keys = [(r["dish_id"], r["tier"], r["item"]) for r in rows]
    assert len(keys) == len(set(keys)), keys
    for r in rows:
        assert all((r.get(c) or "").strip() for c in COLUMNS), r
        assert r["tier"] in ("base", "body", "accent"), r
        assert r["decided_by"] in ("owner", "coordinator"), r
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", r["decided_on"]), r
        assert re.fullmatch(r"#\d+", r["issue"]), r
    assert REMOVALS_FILE.read_bytes().isascii(), "the removals file must be English only (AC-11-112)"


def test_seed_row_corrected_item_only_leaves_out_the_phrase_and_a_separator():
    """AC-11-112 Valid row (2) on the file's rows, in Python: the corrected item is the item with one contiguous run
    of words left out, holding `remove` and otherwise only and/or/with/plus (normalised words, AC-11-51)."""
    from flavor_pipeline.normalize import norm

    for r in _file_rows()[1]:
        item, corrected, remove = norm(r["item"]).split(), norm(r["corrected_item"]).split(), norm(r["remove"])
        assert len(corrected) < len(item), r
        i = next((k for k in range(len(corrected)) if item[k] != corrected[k]), len(corrected))
        cut = len(item) - len(corrected)
        assert item[:i] + item[i + cut:] == corrected, r
        run = " ".join(item[i:i + cut])
        assert remove in run, r
        assert set(run.replace(remove, "", 1).split()) <= {"and", "or", "with", "plus"}, r


def _test_file(name: str) -> Path:
    files = sorted((DBT_DIR / "tests").rglob(f"{name}.sql"))
    assert len(files) == 1, f"expected one dbt test file {name}.sql under pipeline/dbt/tests, found {files}"
    return files[0]


def _severity(name: str) -> str:
    m = re.search(r"severity\s*=\s*['\"](\w+)['\"]", _test_file(name).read_text(encoding="utf-8"))
    return m.group(1).lower() if m else "error"


def test_valid_row_test_is_error_severity():
    """AC-11-112 Valid row: `assert_ingredient_removal_valid` is an error-severity dbt test (publish stops)."""
    assert _severity(VALID_TEST) == "error"


def test_q1_skipped_row_test_is_warn_severity():
    """AC-11-112 Absent dish id (Q1): `assert_warn_ingredient_removal_skipped` is a warn-severity dbt test."""
    assert _severity(SKIP_TEST) == "warn"


# ------------------------------------------------------------------------------- database helpers


def _cd():
    from flavor_pipeline import composition_draft

    return composition_draft


def _admin_or_skip() -> str:
    from flavor_pipeline.database import with_dbname

    admin = _admin_url()
    if not admin:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    return with_dbname(admin, "postgres")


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


def _rows(url: str, query, params=()) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(query, params).fetchall()


def _results() -> dict[str, dict]:
    results = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
    return {r["unique_id"]: r for r in results["results"]}


def _by_name(results: dict[str, dict], name: str) -> dict | None:
    return next((r for uid, r in results.items() if uid.split(".")[-1] == name), None)


def _has_seed_table(url: str) -> bool:
    return _rows(url, "select to_regclass(%s) is not null", (SEED_TABLE,))[0][0]


def _require_seed_table(url: str) -> None:
    assert _has_seed_table(url), f"{SEED_TABLE} is not built by `dbt build` (AC-11-112 Removals file)"


def _query_test(url: str, test_name: str) -> list[dict]:
    """Run the compiled SQL of a singular dbt test and return its rows as dicts."""
    compiled = next((target_dir() / "compiled").rglob(f"{test_name}.sql"), None)
    assert compiled is not None, f"no compiled SQL for {test_name}"
    with psycopg.connect(url) as c:
        cur = c.execute(compiled.read_text(encoding="utf-8"))
        cols = [d.name for d in cur.description]
        return [dict(zip(cols, r, strict=True)) for r in cur.fetchall()]


def _build(url: str, *exclude: str) -> int:
    return run_dbt(["build", "--exclude", *RUN_ALONE, *exclude], url)


def _rebuild_without_seeds(url: str) -> None:
    """Rebuild every model from the seed tables as they are now (the seeds are not reloaded from the files)."""
    assert _build(url, "resource_type:seed") == 0, "dbt build failed"
    pub.publish(url, gates_exit_code=0)


def _snapshot(url: str) -> dict:
    """What AC-11-112 Dry run compares: pending draft hashes and statuses, the staging grammar and
    dim_dish.flavour_grammar_relabel per dish, raw, and the published rows of every catalog dish."""
    catalog = "(select dish_id from public.dishes where source = 'catalog')"
    return {
        "hash": dict(_rows(url, "select dish_id, draft_sha256 from intermediate.int_composition_draft")),
        "known": dict(_rows(url, "select dish_id, is_structure_known from intermediate.int_composition_draft")),
        "status": {(d, r): s for d, r, s in _rows(
            url, "select dish_id, rule, status::text from intermediate.int_dietary_derived_draft")},
        "stg": dict(_rows(url, "select dish_id, flavour_grammar from staging.stg_relabel__dishes")),
        "relabel": dict(_rows(url, "select dish_id, flavour_grammar_relabel from marts.dim_dish "
                                   "where flavour_grammar_relabel is not null")),
        "raw": {(d, v): g for d, v, g in _rows(
            url, "select dish_id, rubric_version, flavour_grammar::text from raw.relabel_dishes")},
        "draft_ing": {d: sorted(_rows(url, "select tier, ingredient from intermediate.int_dish_ingredients_draft "
                                           "where dish_id = %s", (d,))) for d in FIXTURE},
        "source": dict(_rows(url, "select dish_id, source from public.dishes")),
        "pub_dishes": set(_rows(url, f"select dish_id, source, flavour_grammar::text from public.dishes "
                                     f"where dish_id in {catalog}")),
        "pub_ing": set(_rows(url, f"select dish_id, tier, position, ingredient, is_optional from "
                                  f"public.dish_ingredients where dish_id in {catalog}")),
        "pub_diet": set(_rows(url, f"select dish_id, rule, status::text from public.dish_dietary "
                                   f"where dish_id in {catalog}")),
    }


def _write_review(path: Path, rows: list[dict]) -> Path:
    """An owner review file (invented, outside the repo) with the sheet's removed_by_rule column."""
    path.parent.mkdir(parents=True, exist_ok=True)
    buf = io.StringIO()
    buf.write("# Owner review (invented test file).\n")
    w = csv.DictWriter(buf, fieldnames=["dish_id", "picked_as", "label_warn", "removed_by_rule", "draft_sha256",
                                        "verdict", "note"], lineterminator="\n")
    w.writeheader()
    for r in rows:
        w.writerow({"note": "", "picked_as": "removed_add", "label_warn": "", "removed_by_rule": "", **r})
    path.write_text(buf.getvalue(), encoding="utf-8")
    return path


def _rid(*parts: str) -> str:
    return hashlib.sha256("|".join(parts).encode()).hexdigest()


def _record(c, dish: str, h: str, verdict: str, at: str) -> str:
    """A verdict of the current sheet (review_file spot_check_composition.csv, so no review file is expected)."""
    rid = _rid(verdict, dish, h, at)
    c.execute("insert into raw.composition_owner_reviews (dish_id, draft_sha256, verdict, review_id, review_file, "
              "recorded_at, source) values (%s, %s, %s, %s, 'spot_check_composition.csv', %s, 'composition_draft')",
              (dish, h, verdict, rid, at))
    return rid


def _approve(c, dish: str, at: str) -> None:
    lv, h = c.execute("select label_version, draft_sha256 from intermediate.int_composition_draft where dish_id = %s",
                      (dish,)).fetchone()
    rid = _record(c, dish, h, "ok", at)
    c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, sheet_sha256, "
              "approved_at, approval_kind, review_id) values (%s, %s, %s, %s, %s, 'owner_review', %s)",
              (dish, lv, h, rid, at, rid))


def _load_approvals(url: str, rows: list[dict], tmp: Path) -> None:
    cd = _cd()
    staging = Path(shutil.copytree(STAGING_FIXTURES, tmp / "stg"))
    with (staging / "composition_draft_approvals.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(cd.APPROVAL_COLUMNS), extrasaction="ignore", lineterminator="\r\n")
        w.writeheader()
        w.writerows(rows)
    load(url, staging)


def _groups(row: dict) -> set[str]:
    return {g.strip() for g in (row.get("picked_as") or "").split(";") if g.strip()}


# ------------------------------------------------------------------------------- the built scenario


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    """The scenario after one full `dbt build` (seeds from the files in the checkout) and, when it passed, publish:
    dict(admin, name, url, code, results, nodes, snap)."""
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "rm428")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        _relabel().load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("rm428"),
                                                            edit_dishes=_edit_dishes, edit_sources=_edit_sources))
        code = run_dbt(["build"], url)
        results = _results()
        nodes = json.loads((target_dir() / "manifest.json").read_text(encoding="utf-8"))["nodes"]
        if code == 0:
            pub.publish(url, gates_exit_code=0)
        yield {"admin": admin, "name": name, "url": url, "code": code, "results": results, "nodes": nodes,
               "snap": _snapshot(url)}
    finally:
        _drop(admin, name)


@pytest.fixture(scope="module")
def without(built):
    """A clone with the seed table emptied and every model rebuilt and published: the state before #428 (AC-11-112
    "without the row nothing changes"). Then the catalog case of AC-11-112 Apply on the same clone: EA-CN-007's
    three rows approved at their hashes and switched; the seed reloaded from the file and `dbt build` run again."""
    name, url = _new_db(built["admin"], "rm428w", template=built["name"])
    try:
        if _has_seed_table(url):
            with psycopg.connect(url, autocommit=True) as c:
                c.execute(f"delete from {SEED_TABLE}")
        _rebuild_without_seeds(url)
        snap = _snapshot(url)
        removed = dict(_cd().state_from_db(url).removed)  # before the approvals and the seed reload below
        with psycopg.connect(url, autocommit=True) as c:
            for dish in FIXTURE:
                _approve(c, dish, "2026-12-30T10:00:00+00:00")
        _rebuild_without_seeds(url)
        switched = dict(_rows(url, "select dish_id, source from public.dishes where dish_id = any(%s)",
                              (list(FIXTURE),)))
        code = _build(url)  # reloads the seed from the file in the checkout
        if code == 0:
            pub.publish(url, gates_exit_code=0)
        back = dict(_rows(url, "select dish_id, source from public.dishes where dish_id = any(%s)",
                          (list(FIXTURE),)))
        dim = dict(_rows(url, "select dish_id, source from marts.dim_dish where dish_id = any(%s)",
                         (list(FIXTURE),)))
        yield {"url": url, "snap": snap, "removed": removed, "switched": switched, "code": code, "back": back,
               "dim": dim}
    finally:
        _drop(built["admin"], name)


@pytest.fixture
def url(built):
    broken = sorted(uid for uid, r in built["results"].items()
                    if not uid.startswith("test.") and r.get("status") not in ("success", "pass", "skipped"))
    assert broken == [], f"dbt models or seeds failed on the #428 scenario: {broken}"
    return built["url"]


@pytest.fixture
def clone(built):
    assert built["code"] == 0, "the clean build must pass before broken copies can prove anything"
    name, url = _new_db(built["admin"], "rm428c", template=built["name"])
    try:
        yield url
    finally:
        _drop(built["admin"], name)


# ------------------------------------------------------------------------------- seed table and dbt tests in the build


def test_clean_build_passes(built):
    """AC-11-112: the fixture scenario with the real seed row builds (every error test passes)."""
    assert built["code"] == 0


def test_seed_table_is_built_with_the_file_row(url, built):
    """AC-11-112 Removals file (spec rule 4): `dbt build` loads the seed into seeds.relabel_ingredient_removals with
    the file's row; no column is null or blank (allowed null rate 0)."""
    assert (built["results"].get(SEED_NODE) or {}).get("status") == "success", f"dbt seed {SEED} did not run"
    _require_seed_table(url)
    got = _rows(url, f"select {', '.join(COLUMNS)} from {SEED_TABLE}")
    assert [tuple(str(v) for v in r) for r in got] == [tuple(SPEC_ROW[c] for c in COLUMNS)]
    blank = " or ".join(f"coalesce(trim({c}::text), '') = ''" for c in COLUMNS)
    assert _rows(url, f"select count(*) from {SEED_TABLE} where {blank}") == [(0,)]


def test_seed_has_error_not_null_unique_and_accepted_value_tests(built):
    """AC-11-112 Removals file: dbt `not_null` on every column, accepted values on `tier` and `decided_by`, and a
    uniqueness test on the seed, all error severity."""
    generic = [((n.get("test_metadata") or {}).get("name") or "", n.get("column_name"),
                n["config"]["severity"].lower())
               for n in built["nodes"].values()
               if n.get("resource_type") == "test" and n.get("test_metadata")
               and SEED_NODE in (n.get("depends_on") or {}).get("nodes", [])]
    assert {c for name, c, _ in generic if name == "not_null"} == set(COLUMNS), generic
    assert {"tier", "decided_by"} <= {c for name, c, _ in generic if name == "accepted_values"}, generic
    assert any("unique" in name for name, _, _ in generic), generic
    assert all(sev == "error" for _, _, sev in generic), generic


@pytest.mark.parametrize("name,severity", [(VALID_TEST, "error"), (SKIP_TEST, "warn")])
def test_dbt_tests_are_in_the_build_and_pass(built, name, severity):
    """AC-11-112 Valid row, Absent dish id: both tests are in the build with their severity and pass on the clean
    scenario: the real row passes `assert_ingredient_removal_valid` on its own text, and it is not skipped (the
    fixture has its dish id), so the warn test lists 0 rows (Dry run (6))."""
    node = next((n for uid, n in built["nodes"].items() if uid.split(".")[-1] == name), None)
    assert node is not None, f"dbt test {name} is not in the manifest"
    assert node["config"]["severity"].lower() == severity
    assert (_by_name(built["results"], name) or {}).get("status") == "pass"


# ------------------------------------------------------------------------------- Apply (AC-11-112)


def test_staging_grammar_has_the_corrected_item_and_nothing_else_changes(url, built):
    """AC-11-112 Apply [safety]: in stg_relabel__dishes the accent item's `ingredient` is the corrected text; its
    prominence, drives and position, the other items and tiers are unchanged."""
    got = built["snap"]["stg"][DISH]
    assert got == _corrected_grammar(), got


def test_raw_keeps_the_delivered_text(url, built):
    """AC-11-112 Apply: raw.relabel_dishes keeps the delivered grammar (nothing in raw is changed)."""
    assert json.loads(built["snap"]["raw"][(DISH, "v2.4")]) == DISH_GRAMMAR


def test_dim_dish_relabel_grammar_is_the_corrected_one(url, built):
    """AC-11-112 Apply, field table row flavour_grammar_relabel: dim_dish reads the corrected grammar."""
    assert built["snap"]["relabel"][DISH] == _corrected_grammar()


def test_draft_names_no_oyster_sauce_and_structure_stays_known(url, built):
    """AC-11-112 Draft [safety]: the draft names no oyster sauce and names the corrected item; is_structure_known
    stays true."""
    names = [i for _, i in built["snap"]["draft_ing"][DISH]]
    assert not [n for n in names if "oyster" in n.lower()], names
    assert CORRECTED in names, names
    assert built["snap"]["known"][DISH] is True


def test_draft_statuses_after_the_removal(url, built):
    """AC-11-112 Draft [safety]: shellfish_free is `unknown`; the other 12 are as listed (vegetarian, vegan,
    sesame_free, pork_free, halal not_compatible; the rest unknown); no draft row is permissive."""
    got = {r: built["snap"]["status"].get((DISH, r)) for r in sc.RULES}
    assert got == EXPECTED_AFTER, got
    assert [k for k, v in built["snap"]["status"].items() if v in PERMISSIVE] == []


def test_without_the_row_nothing_changes(without):
    """AC-11-112 Tests ("without the row nothing changes"): with the seed table empty the draft is the delivered
    grammar, names oyster sauce and its shellfish_free is not_compatible (the baseline of the comparisons below; it
    passes before #428 too)."""
    snap = without["snap"]
    assert snap["stg"][DISH] == DISH_GRAMMAR
    assert any("oyster sauce" in i for _, i in snap["draft_ing"][DISH])
    assert {r: snap["status"].get((DISH, r)) for r in sc.RULES} == EXPECTED_BEFORE


def test_only_shellfish_free_of_the_dish_changes(built, without):
    """AC-11-112 Draft, Dry run (4) [safety]: from the state without the row to the state with it, exactly one draft
    status changes: (EA-CN-007/clear_bone_broth, shellfish_free) not_compatible -> unknown."""
    a, b = without["snap"]["status"], built["snap"]["status"]
    changed = {k: (a.get(k), b.get(k)) for k in set(a) | set(b) if a.get(k) != b.get(k)}
    assert changed == {(DISH, "shellfish_free"): (NC, UNK)}, changed


def test_only_the_dish_draft_hash_changes(built, without):
    """AC-11-112 Return path, Dry run (1): the dish's draft_sha256 changes; every other pending draft hash (EA-CN-007
    /ref and /yuanyang_split among them) is unchanged."""
    a, b = without["snap"]["hash"], built["snap"]["hash"]
    assert set(a) == set(b)
    assert {d for d in a if a[d] != b[d]} == {DISH}
    assert a[REF] == b[REF] and a[SPLIT] == b[SPLIT]


def test_only_the_dish_relabel_grammar_changes(built, without):
    """AC-11-112 Dry run (5): dim_dish.flavour_grammar_relabel (and the staging grammar) changed for exactly that
    dish."""
    for key in ("relabel", "stg"):
        a, b = without["snap"][key], built["snap"][key]
        assert {d for d in set(a) | set(b) if a.get(d) != b.get(d)} == {DISH}, key


def test_raw_is_the_same_with_and_without_the_row(built, without):
    """AC-11-112 Apply: raw.relabel_dishes is byte-identical with and without the row."""
    assert built["snap"]["raw"] == without["snap"]["raw"]


def test_no_catalog_dish_changes(built, without):
    """AC-11-112 Dry run (2) [safety]: the published dishes, dish_ingredients and dish_dietary rows of every
    `source = catalog` dish are unchanged, and no dish moved between catalog and relabel_pending."""
    a, b = without["snap"], built["snap"]
    assert a["source"] == b["source"]
    for key in ("pub_dishes", "pub_ing", "pub_diet"):
        assert a[key] == b[key], key


def test_removal_on_a_catalog_dish_sends_it_back_to_relabel_pending(without):
    """AC-11-112 Apply [safety]: a dish switched to `catalog` on its old hash goes back to `relabel_pending` when the
    row applies (its approval no longer matches, AC-11-56 Switch); the other rows of its concept stay catalog."""
    assert without["switched"] == {d: "catalog" for d in FIXTURE}, without["switched"]
    assert without["code"] == 0, "dbt build with the seed reloaded failed"
    assert without["dim"][DISH] == "relabel_pending", without["dim"]
    assert without["back"].get(DISH) == "relabel_pending", without["back"]
    assert without["back"][REF] == "catalog" and without["back"][SPLIT] == "catalog", without["back"]


# ------------------------------------------------------------------------------- shown to the owner, return path


def test_removed_by_rule_shows_the_removal(url):
    """AC-11-112 Shown to the owner, AC-11-76 [safety]: the dish's removed_by_rule is exactly the AC text, so it is a
    removal dish (AC-11-77); EA-CN-007/ref and /yuanyang_split show nothing."""
    st = _cd().state_from_db(url)
    assert st.removed.get(DISH) == REMOVED_TEXT, st.removed.get(DISH)
    assert REF not in st.removed and SPLIT not in st.removed


def test_without_the_row_removed_by_rule_is_blank(without):
    """AC-11-112 Shown to the owner: with the seed table empty the draft still names oyster sauce, so nothing is shown
    (guard; passes before #428 too). Read in the fixture before its catalog case reloads the seed."""
    assert DISH not in without["removed"], without["removed"].get(DISH)


@pytest.fixture(scope="module")
def return_path(built, without, tmp_path_factory):
    """A clone of the built scenario with the owner's `wrong` of the dish at its old hash recorded (AC-11-67), then:
    an `ok` on the old hash; a `wrong` and an `ok` on the new hash; an `ok` on a row hiding the removal; the next
    sheet, marked `ok`, its approvals loaded, `dbt build` and publish."""
    cd = _cd()
    tmp = tmp_path_factory.mktemp("rp428")
    name, url = _new_db(built["admin"], "rm428r", template=built["name"])
    h0, h1 = without["snap"]["hash"][DISH], built["snap"]["hash"][DISH]
    out: dict = {"url": url, "h0": h0, "h1": h1}
    try:
        with psycopg.connect(url, autocommit=True) as c:
            _record(c, DISH, h0, "wrong", "2026-12-30T09:00:00+00:00")
        st = cd.state_from_db(url)
        shown = {"removed_by_rule": st.removed.get(DISH, "")}
        if DISH in st.flagged:
            shown.update(picked_as="flagged; removed_add", label_warn="; ".join(st.flagged[DISH]))
        old = tmp / "old" / cd.DRAFT_DIR
        _write_review(old / "spot_check_composition_owner_reviewed_2026-12-31.csv",
                      [{"dish_id": DISH, "draft_sha256": h0, "verdict": "ok", **shown}])
        out["old_ok"] = cd.gate(old, database_url=url)[0]
        nw = tmp / "newwrong" / cd.DRAFT_DIR
        _write_review(nw / "spot_check_composition_owner_reviewed_2026-12-31.csv",
                      [{"dish_id": DISH, "draft_sha256": h1, "verdict": "wrong", **shown}])
        _write_review(nw / "spot_check_composition_owner_reviewed_2027-01-01.csv",
                      [{"dish_id": DISH, "draft_sha256": h1, "verdict": "ok", **shown}])
        out["new_wrong"] = cd.gate(nw, database_url=url)[0]
        hidden = tmp / "hidden" / cd.DRAFT_DIR
        _write_review(hidden / "spot_check_composition_owner_reviewed_2026-12-31.csv",
                      [{"dish_id": DISH, "draft_sha256": h1, "verdict": "ok", **shown, "removed_by_rule": ""}])
        out["hidden_ok"] = cd.gate(hidden, database_url=url)[0]
        d = tmp / "sheet" / cd.DRAFT_DIR
        path = Path(cd.write_sheet(url, d, seed=428, max_rows=1000))
        out["sheet"] = {r["dish_id"]: r for r in sc.split_sheet(path)[2]}
        sc.write_marked(path)
        rows, step = cd.gate(d, database_url=url)
        out["rows"], out["notes"] = rows, getattr(step, "notes", {})
        _load_approvals(url, rows, tmp)
        out["code"] = _build(url)
        if out["code"] == 0:
            pub.publish(url, gates_exit_code=0)
        out["source"] = dict(_rows(url, "select dish_id, source from public.dishes where dish_id = any(%s)",
                                   (list(FIXTURE),)))
        out["published"] = dict(_rows(url, "select rule, status::text from public.dish_dietary where dish_id = %s",
                                      (DISH,)))
        yield out
    finally:
        _drop(built["admin"], name)


def test_old_and_new_hash_differ(return_path):
    """AC-11-112 Return path: the row changes the dish's draft_sha256."""
    assert return_path["h0"] != return_path["h1"]


def test_next_sheet_lists_the_dish_as_wrong_fixed_and_removed_add(return_path):
    """AC-11-112 Return path, AC-11-56 Next sheet, AC-11-102 [safety]: with the earlier `wrong` on the old hash, the
    next sheet lists the dish as `wrong_fixed` and `removed_add`, on its new hash, showing the removal text, with no
    oyster sauce in hidden_found or the draft ingredients, and shellfish_free `unknown`."""
    row = return_path["sheet"].get(DISH)
    assert row is not None, "the dish is not on the next sheet"
    assert {"wrong_fixed", "removed_add"} <= _groups(row), row["picked_as"]
    assert row["draft_sha256"] == return_path["h1"]
    assert row["removed_by_rule"] == REMOVED_TEXT, row["removed_by_rule"]
    assert "oyster" not in row["hidden_found"].lower(), row["hidden_found"]
    assert "oyster" not in row["draft_ingredients"].lower(), row["draft_ingredients"]
    assert row["shellfish_free"] == UNK, row["shellfish_free"]


def test_ok_on_the_old_hash_approves_nothing(return_path):
    """AC-11-112 Return path [safety]: an `ok` on the old hash approves nothing."""
    assert DISH not in {r["dish_id"] for r in return_path["old_ok"]}


def test_wrong_on_the_new_hash_blocks_it_again(return_path):
    """AC-11-112 Return path, AC-11-67 [safety]: a `wrong` recorded on the new hash blocks an `ok` on that hash."""
    assert DISH not in {r["dish_id"] for r in return_path["new_wrong"]}


def test_ok_on_a_row_without_the_removal_text_approves_nothing(return_path):
    """AC-11-112 Shown to the owner, AC-11-77 [safety]: an `ok` on the new hash from a row that did not show the
    removed_by_rule text approves nothing."""
    assert DISH not in {r["dish_id"] for r in return_path["hidden_ok"]}


def test_per_dish_ok_on_the_new_hash_writes_one_owner_review_row(return_path):
    """AC-11-112 Return path, AC-11-77 [safety]: the old `wrong` does not block the new hash; the `ok` on the sheet row
    showing the removal text writes exactly one `owner_review` row and no `sheet` row for the dish."""
    kinds = [r.get("approval_kind") for r in return_path["rows"] if r["dish_id"] == DISH]
    assert kinds == ["owner_review"], (kinds, return_path["notes"])


def test_dish_switches_after_the_per_dish_ok_and_stays_hidden_for_shellfish(return_path):
    """AC-11-112 Return path [safety]: after the approval is loaded and `dbt build` runs the dish is `catalog`; its
    published shellfish_free is `unknown` and no status is permissive, so a shellfish-free user never sees it
    (07 AC-07-03)."""
    assert return_path["code"] == 0, "dbt build after the switch failed"
    assert return_path["source"].get(DISH) == "catalog", return_path["source"]
    assert return_path["published"].get("shellfish_free") == UNK, return_path["published"]
    assert not [r for r, s in return_path["published"].items() if s in PERMISSIVE], return_path["published"]


# ------------------------------------------------------------------------------- broken copies (AC-11-112 Valid row)

U = f"update {SEED_TABLE} set "
W = f" where dish_id = '{DISH}'"
VALID_BROKEN = {
    "1_remove_not_in_item": U + "remove = 'fish sauce'" + W,
    "2_corrected_adds_a_word": U + "corrected_item = 'sesame-oil garlic dip with scallion and fresh cilantro'" + W,
    "2_corrected_reorders": U + "corrected_item = 'sesame-oil garlic dip with cilantro and scallion'" + W,
    "2_two_runs_left_out": U + "corrected_item = 'sesame-oil garlic dip with scallion'" + W,
    "2_non_separator_word_left_out": U + "corrected_item = 'sesame-oil garlic scallion and cilantro'" + W,
    "2_corrected_rewords": U + "corrected_item = 'sesame-oil garlic sauce with scallion and cilantro'" + W,
    "3_remove_still_in_corrected": U + f"corrected_item = '{ITEM}'" + W,
    "4_item_not_delivered": U + ("item = 'sesame-oil garlic dip with oyster sauce and scallion', "
                                 "corrected_item = 'sesame-oil garlic dip with scallion'") + W,
    "4_item_not_exact": U + ("item = 'Sesame-oil garlic dip with oyster sauce, scallion and cilantro', "
                             "corrected_item = 'Sesame-oil garlic dip with scallion and cilantro'") + W,
    "4_item_in_another_tier": U + "tier = 'body'" + W,
}


@pytest.mark.parametrize("case", list(VALID_BROKEN))
def test_valid_row_test_fails_on_a_broken_copy(clone, case):
    """AC-11-112 Valid row (1) to (4) [safety]: each broken copy of the row fails the error-severity
    `assert_ingredient_removal_valid` (so publish stops) and the test lists the row's dish id."""
    _require_seed_table(clone)
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute(VALID_BROKEN[case]).rowcount == 1, f"{case}: statement changed no row"
    code = run_dbt(["test", "--select", VALID_TEST], clone)
    assert (_by_name(_results(), VALID_TEST) or {}).get("status") == "fail", f"{case}: {VALID_TEST} did not fail"
    assert code != 0
    assert DISH in {r.get("dish_id") for r in _query_test(clone, VALID_TEST)}


SEED_BROKEN = {
    "duplicate_key": f"insert into {SEED_TABLE} select * from {SEED_TABLE}",
    "remove_null": U + "remove = null" + W,
    "remove_blank": U + "remove = ''" + W,
    "reason_blank": U + "reason = '   '" + W,
    "issue_null": U + "issue = null" + W,
    "decided_by_null": U + "decided_by = null" + W,
    "decided_by_unknown": U + "decided_by = 'llm'" + W,
    "tier_unknown": U + "tier = 'garnish'" + W,
    "corrected_item_blank": U + "corrected_item = ' '" + W,
}


@pytest.mark.parametrize("case", list(SEED_BROKEN))
def test_seed_tests_fail_on_a_broken_copy(clone, case):
    """AC-11-112 Removals file [safety]: a duplicate key, a null or blank column or a value outside the accepted ones
    fails an error-severity test on the seed (unique, not_null, accepted values or the valid-row test)."""
    _require_seed_table(clone)
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute(SEED_BROKEN[case]).rowcount >= 1, f"{case}: statement changed no row"
    code = run_dbt(["test", "--select", SEED], clone)
    failed = sorted(uid for uid, r in _results().items() if r.get("status") in ("fail", "error"))
    assert code != 0 and failed, f"{case}: no test of the seed failed"


# ------------------------------------------------------------------------------- absent dish id (Q1)

ABSENT = "T-ABSENT428/ref"


def test_q1_row_for_an_absent_dish_is_skipped_and_listed_by_the_warn_test(clone, built):
    """AC-11-112 Absent dish id (Q1) [safety]: a row whose dish id the relabel does not have changes nothing (staging
    is as before), the warn test lists it, the valid-row test passes and the run does not fail."""
    _require_seed_table(clone)
    with psycopg.connect(clone, autocommit=True) as c:
        c.execute(f"insert into {SEED_TABLE} ({', '.join(COLUMNS)}) select %s, {', '.join(COLUMNS[1:])} "
                  f"from {SEED_TABLE} where dish_id = %s", (ABSENT, DISH))
    stg = dict(_rows(clone, "select dish_id, flavour_grammar from staging.stg_relabel__dishes"))
    assert stg == built["snap"]["stg"]
    code = run_dbt(["test", "--select", SKIP_TEST, VALID_TEST], clone)
    results = _results()
    assert (_by_name(results, SKIP_TEST) or {}).get("status") == "warn", _by_name(results, SKIP_TEST)
    assert (_by_name(results, VALID_TEST) or {}).get("status") == "pass", _by_name(results, VALID_TEST)
    assert code == 0
    assert {r.get("dish_id") for r in _query_test(clone, SKIP_TEST)} == {ABSENT}


# ------------------------------------------------------------------------------- raw text, checks (5) and (6) (#435)
#
# AC-11-112 Raw text and Tests of #435 [safety]: each case is an invented pending dish of concept EA-CN-007 (a copy of
# the fixture row EA-CN-007/clear_bone_broth in raw.relabel_dishes, its first accent item replaced by the case's
# `item`, so check (4) holds) and one seed row (`remove` = "oyster sauce"). Every case runs through both the macro
# ingredient_removal_problem (the row is applied or not in the view stg_relabel__dishes) and the error test
# assert_ingredient_removal_valid (the problems it lists for the row), and the two must agree. The valid cases and
# the invalid cases are put on two clones of the built scenario, so the error test can be seen to pass on the first.

P2, P5, P6 = "(2)", "(5)", "(6)"
RT_REMOVE = "oyster sauce"
# case -> (item, corrected_item, the problems the error test lists: none for a valid row)
RAW_TEXT_CASES: dict[str, tuple[str, str, set[str]]] = {
    # 1. valid, applied (the live row is checked separately, on DISH, with no row from the test)
    "1_joining_word_before": ("dip with oyster sauce, scallion", "dip, scallion", set()),
    "1_joining_word_after_at_start": ("oyster sauce and scallion", "scallion", set()),
    "1_at_the_end": ("scallion, oyster sauce", "scallion", set()),
    # 2. invalid by (5), each passing (1) to (3) on words
    "2_comma_dropped_elsewhere": ("chili oil, garlic, oyster sauce, scallion", "chili oil garlic, scallion", {P5}),
    "2_semicolon_added": (ITEM, "sesame-oil garlic dip with scallion; and cilantro", {P5}),
    "2_two_runs_removed": ("dip with oyster sauce, scallion, cilantro", "dip with scallion cilantro", {P5}),
    "2_separator_changed_next_to_run": ("dip with oyster sauce, scallion", "dip; scallion", {P5}),
    "2_two_joining_words": ("dip with oyster sauce and scallion", "dip scallion", {P5}),
    "2_case_change": ("Dip with oyster sauce, scallion", "dip with scallion", {P5}),
    # 3. invalid by (5) (a), a token cut, and (5) (b), two tokens joined (that one also fails (2))
    "3a_token_cut": ("oyster sauce-glazed pork, scallion", "-glazed pork, scallion", {P5}),
    "3b_tokens_joined": ("dip with oyster sauce,scallion", "dip withscallion", {P2, P5}),
    # 4. invalid by (6): one run ", oyster sauce," removed, but two list items merge (AC-11-91, AC-11-105)
    "4_list_items_merged": ("peanut sauce, oyster sauce, peanut-free noodles", "peanut sauce peanut-free noodles",
                            {P6}),
}
RT_DISH = {case: f"EA-CN-007/rt435_{n:02d}" for n, case in enumerate(RAW_TEXT_CASES, start=1)}


def _rt_grammar(item: str) -> dict:
    g = json.loads(json.dumps(DISH_GRAMMAR))
    g["accent"][0]["ingredient"] = item
    return g


def _raw_text_run(built, cases: list[str]) -> dict:
    """On a clone of the built scenario: add the cases' dishes to raw and their rows to the seed table, then read the
    staging view and run the error test once. Returns the staging accent item per dish, the problems the error test
    lists per (dish_id, item) and the dbt test status and exit code."""
    name, url = _new_db(built["admin"], "rm435", template=built["name"])
    try:
        _require_seed_table(url)
        with psycopg.connect(url, autocommit=True) as c:
            for case in cases:
                item, corrected, _ = RAW_TEXT_CASES[case]
                c.execute("drop table if exists pg_temp.rt_row")
                c.execute("create temp table rt_row as select * from raw.relabel_dishes "
                          "where dish_id = %s and rubric_version = 'v2.4'", (DISH,))
                assert c.execute("update rt_row set dish_id = %s, flavour_grammar = %s::jsonb",
                                 (RT_DISH[case], json.dumps(_rt_grammar(item)))).rowcount == 1
                c.execute("insert into raw.relabel_dishes select * from rt_row")
                c.execute(f"insert into {SEED_TABLE} ({', '.join(COLUMNS)}) values "
                          f"(%s, 'accent', %s, %s, %s, 'coordinator', '2026-12-30', '#435', %s)",
                          (RT_DISH[case], item, RT_REMOVE, corrected, f"Invented #435 test case {case}"))
        dishes = [DISH, *(RT_DISH[c] for c in cases)]
        stg = {d: g["accent"][0]["ingredient"] for d, g in _rows(
            url, "select dish_id, flavour_grammar from staging.stg_relabel__dishes where dish_id = any(%s)",
            (dishes,))}
        code = run_dbt(["test", "--select", VALID_TEST], url)
        status = (_by_name(_results(), VALID_TEST) or {}).get("status")
        problems: dict[tuple[str, str], set[str]] = {}
        for r in _query_test(url, VALID_TEST):
            m = re.match(r"\(\d\)", r.get("problem") or "")
            problems.setdefault((r["dish_id"], r["item"]), set()).add(m.group(0) if m else r.get("problem"))
        return {"stg": stg, "problems": problems, "status": status, "code": code}
    finally:
        _drop(built["admin"], name)


@pytest.fixture(scope="module")
def raw_text(built):
    """AC-11-112 Tests of #435: the valid cases on one clone, the invalid cases on another."""
    assert built["code"] == 0, "the clean build must pass before the raw-text cases can prove anything"
    valid = [c for c, (_, _, p) in RAW_TEXT_CASES.items() if not p]
    invalid = [c for c, (_, _, p) in RAW_TEXT_CASES.items() if p]
    return {"valid": _raw_text_run(built, valid), "invalid": _raw_text_run(built, invalid)}


def test_raw_text_live_row_stays_valid_and_applied(raw_text):
    """AC-11-112 Raw text (the 2026-12-30 row stays valid), Tests of #435 case 1 [safety]: with no row from the test,
    the live row EA-CN-007/clear_bone_broth is applied in staging and the error test lists nothing for it (R =
    "oyster sauce, ", A = "sesame-oil garlic dip with ", B = "scallion and cilantro")."""
    run = raw_text["valid"]
    assert run["stg"][DISH] == CORRECTED, run["stg"][DISH]
    assert (DISH, ITEM) not in run["problems"], run["problems"]


def test_raw_text_error_test_passes_on_the_valid_cases(raw_text):
    """AC-11-112 Tests of #435 case 1: with only valid rows (the live row and the three valid cases) the error test
    passes, so the build does not stop."""
    run = raw_text["valid"]
    assert run["problems"] == {}, run["problems"]
    assert run["status"] == "pass" and run["code"] == 0, (run["status"], run["code"])


def test_raw_text_error_test_fails_on_the_invalid_cases(raw_text):
    """AC-11-112 Valid row, Tests of #435 cases 2 to 4 [safety]: with the invalid rows the error-severity test fails,
    so the build and publish stop (AC-11-08)."""
    run = raw_text["invalid"]
    assert run["status"] == "fail" and run["code"] != 0, (run["status"], run["code"])


@pytest.mark.parametrize("case", list(RAW_TEXT_CASES))
def test_raw_text_case_macro_and_error_test_agree(raw_text, case):
    """AC-11-112 Raw text (5) and (6), Where, Tests of #435 [safety]: a valid row is applied in stg_relabel__dishes
    (macro ingredient_removal_problem) and the error test lists nothing for it; an invalid row is not applied (the
    delivered text stays) and the error test lists exactly the expected problems ((5), (6); the token-join case also
    (2))."""
    item, corrected, expected = RAW_TEXT_CASES[case]
    run = raw_text["invalid" if expected else "valid"]
    dish = RT_DISH[case]
    assert dish in run["stg"], f"{case}: {dish} is not in stg_relabel__dishes"
    got = run["problems"].get((dish, item), set())
    applied = run["stg"][dish] == corrected
    if expected:
        assert got == expected, f"{case}: error test lists {sorted(got)}, expected {sorted(expected)}"
        assert run["stg"][dish] == item, (f"{case}: macro applied an invalid row (staging item "
                                          f"{run['stg'][dish]!r}, delivered {item!r})")
    else:
        assert got == set(), f"{case}: error test lists {sorted(got)} for a valid row"
        assert applied, f"{case}: valid row not applied (staging item {run['stg'][dish]!r})"
