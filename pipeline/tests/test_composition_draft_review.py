"""#264 round 3 (owner decisions A-D, 2026-12-27): draft expansion rules (AC-11-55) and per-dish owner approvals,
the next sheet and the approvals key change (AC-11-56 [safety]).

One throwaway database: the synthetic delivery of draft_scenario.py plus a few rows modelled on the six `wrong` rows
of the owner's 2026-12-27 review (REGRESSION, invented grammars, no real file in git) and one row per expansion
trigger (TRIGGER_ROWS), built and published. Then:

- Expansion rules: `data/seed/draft_expansion_rules.json` -> `raw.draft_expansion_rules` (migration
  20261227410000); each trigger appends its ingredients to the matching item's tier (non-optional, no duplicate, the
  original item kept); a draft no trigger touches is the relabel grammar byte for byte and keeps the draft_sha256 it
  had before this change (the sha256 of the relabel grammar's canonical jsonb text), so an owner `ok` on it carries
  over; draft statuses never permissive.
- Regression rows: after the fix each is `not_compatible` for the rule it was wrong about, or flagged (no `sheet`
  approval on a passed sheet 1), never unknown-and-unflagged-and-approved.
- Owner review (`gate(draft_dir, database_url=url)` reads
  `<draft_dir>/spot_check_composition_owner_reviewed_2026-12-27.csv`): exact current hash + `ok` -> one
  `owner_review` approval per dish (flagged dishes and flagged commons too); a changed hash or `wrong` never
  approves; file guards (git-ignored path, `#` comments, required columns, one row per dish, 64 lowercase hex,
  verdict ok|wrong); review id = the file's sha256; append-only with `approval_kind` / `review_id`.
- Next sheet (`write_sheet` with the review file in the draft dir): `picked_as` groups `changed_draft`,
  `wrong_fixed`, `flagged`; a mixed sheet with one `wrong` switches no sheet-wide row while per-dish `ok` rows of
  group (3) still approve.
- #335: the `removed_by_rule` column (AC-11-76) and the removal dishes (AC-11-77): the `removed_add` group, the sheet
  size cap (`--max-rows`, SHEET_MAX_ROWS), per-dish approval only on a row that showed the current text, and the
  waiting counts of `status` and the run report. Invented rules `quokka relish` and `wombat block` on the
  REMOVAL_ROWS fixture dishes.
- #384 (AC-11-83 [safety]): a refused review file (or a refused current sheet) stops every `sheet` approval of the
  run; its rows whose verdict lower-cases to `wrong` still block (that hash, or every hash when the hash cell is bad);
  an unscannable refused file stops every approval; accepted files' per-dish `ok` rows still approve; refused rows are
  never recorded; `sheet` refuses on a refused current sheet; the run, stage and status messages. Most of these run
  without a database (the pending drafts injected as in test_composition_draft_per_dish.py); three use the clone.

Synthetic fixture data only.
"""

import csv
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import uuid
from pathlib import Path

import draft_scenario as sc
import psycopg
import pytest
from conftest import STAGING_FIXTURES, block_database_url, make_relabel_delivery
from psycopg import sql
from test_composition_draft_per_dish import FAKE_URL as PD_URL
from test_composition_draft_per_dish import NEW as PD_NEW
from test_composition_draft_per_dish import OLD as PD_OLD
from test_composition_draft_per_dish import _dish as _pd_dish
from test_composition_draft_per_dish import _ids as _pd_ids
from test_composition_draft_per_dish import _state as _pd_state
from test_composition_draft_per_dish import _write_sheet as _pd_sheet
from test_relabel_catalog_safety import _admin_url, _relabel

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import MIGRATIONS_DIR, migrate

REPO = Path(__file__).resolve().parents[2]
RUN_ALONE = ("assert_composition_draft_complete", "assert_dietary_draft_never_permissive",
             "assert_catalog_dish_has_country")
REVIEW_FILE = "spot_check_composition_owner_reviewed_2026-12-27.csv"
MIGRATION_VERSION = "20261227410000"
SEED = 264
PERMISSIVE = ("compatible", "omit_on_request", "variant_only")

# AC-11-55, the 2026-12-27 rules (trigger -> added ingredients)
EXPANSION = {
    "wonton wrapper": ["wheat flour"], "chaoshou wrapper": ["wheat flour"], "dumpling wrapper": ["wheat flour"],
    "ramen": ["wheat"], "udon": ["wheat"], "wheat noodles": ["wheat"],
    "breaded": ["wheat flour", "egg", "breadcrumbs"], "flour tortilla": ["wheat"],
}


def _item(ingredient: str, prominence: float = 0.6, drives: list[str] | None = None) -> dict:
    return {"ingredient": ingredient, "prominence": prominence, "drives": drives or ["umami"]}


def _g(base: list[str], body: list[str], accent: list[str] | None = None) -> str:
    return json.dumps({"base": [_item(i) for i in base], "body": [_item(i, 0.8, ["richness"]) for i in body],
                       "accent": [_item(i, 0.2) for i in accent or []]})


# Modelled on the six `wrong` rows of the owner's 2026-12-27 review (AC-11-56 Owner review); invented grammars. The
# ids are the real ids with a `T-` prefix (fixture convention; the area prefix must match the T-* regions).
# dish_id -> (concept, region, variant_label, version_note, grammar, [rules it must end up not_compatible or flagged])
REGRESSION = {
    "T-AM-MX-N005/ref": ("T-AM-MX-N005", "Mexico", "", "Invented fixture: a taco salad in a fried tortilla shell.",
                       _g(["refried beans"], ["flour tortilla bowl", "ground beef"]), ["gluten_free"]),
    "T-EA-CN-022/cantonese_shrimp_wonton": (
        "T-EA-CN-022", "China", "cantonese shrimp wonton", "Invented fixture: thin egg-dough wrappers around shrimp.",
        _g(["clear broth"], ["shrimp and wonton wrappers"]), ["gluten_free", "egg_free"]),
    "T-EA-CN-N013/ref": ("T-EA-CN-N013", "China", "", "Invented fixture: red-oil wontons.",
                       _g(["chili oil"], ["pork filled chaoshou wrappers"]), ["gluten_free"]),
    "T-EA-JP-N006/ref": ("T-EA-JP-N006", "Japan", "", "Invented fixture: tantanmen.",
                       _g(["spicy broth"], ["ramen", "minced pork"]), ["gluten_free"]),
    "T-EA-JP-N008/ref": ("T-EA-JP-N008", "Japan", "", "Invented fixture: rice topped with sesame seeds and salmon.",
                       _g(["steamed rice"], ["grilled salmon"]), ["sesame_free"]),
    "T-SEU-IT-030/italian_american": (
        "T-SEU-IT-030", "Italy", "italian american", "Invented fixture: breaded eggplant baked with tomato.",
        _g(["tomato sauce"], ["breaded eggplant"]), ["gluten_free", "egg_free"]),
}
WONTON = "T-EA-CN-022/cantonese_shrimp_wonton"  # egg named in the note ("egg-dough"), not in the draft -> flagged
BENTO = "T-EA-JP-N008/ref"  # sesame named in the note, not in the draft -> flagged

# One row per trigger (plurals included), all in China so they have a country; plus a duplicate guard row.
TRIGGER_ROWS = {
    "T-X1/ref": ("wonton wrapper", _g(["broth"], ["wonton wrappers with pork"])),
    "T-X2/ref": ("chaoshou wrapper", _g(["chili oil"], ["chaoshou wrappers"])),
    "T-X3/ref": ("dumpling wrapper", _g(["vinegar"], ["dumpling wrappers with cabbage"])),
    "T-X4/ref": ("ramen", _g(["broth"], ["ramen"])),
    "T-X5/ref": ("udon", _g(["dashi"], ["udon"])),
    "T-X6/ref": ("wheat noodles", _g(["broth"], ["wheat noodles"])),
    "T-X7/ref": ("breaded", _g(["lemon"], ["breaded chicken cutlet"])),
    "T-X8/ref": ("flour tortilla", _g(["salsa"], ["flour tortilla"])),
}
DUP = "T-X9/ref"  # "udon" in body and the body already names wheat: wheat is not added twice
DUP_GRAMMAR = _g(["dashi"], ["udon", "wheat"])
UNTOUCHED = sc.PLAIN  # garlic and ginger / steamed vegetables 10: no trigger

# #335 (AC-11-76, AC-11-77): rows for the invented rules `quokka relish` (exception `mild quokka relish`, adds
# `quokka crumb`) and `wombat block` (adds `wombat dust`, `wombat spice`). No rule of the seed file touches them, and
# no test before #335 inserts those rules, so they are plain unflagged pending dishes for the older tests.
REMOVAL = tuple(f"T-RM{n:02d}/ref" for n in range(1, 10))  # the trigger only inside the exception: 9 removal dishes
NAMES_IT = "T-RK1/ref"  # the trigger only inside the exception, but another item names the ingredient
FIRES_TOO = "T-RK2/ref"  # the trigger inside the exception and also outside it: the rule fires
RETIRED_DISH = "T-RW1/ref"  # names `wombat block`
REMOVAL_ROWS = {
    **{d: _g(["light broth"], ["mild quokka relish"]) for d in REMOVAL},
    NAMES_IT: _g(["light broth"], ["mild quokka relish", "quokka crumb"]),
    FIRES_TOO: _g(["light broth"], ["mild quokka relish", "quokka relish"]),
    RETIRED_DISH: _g(["light broth"], ["wombat block"]),
}
# flagged (label "with shrimp", the draft has no shrimp); a removal dish only in the test that adds the `chutney` rules
BOTH = "T-RZ1/ref"
REMOVAL_ROWS[BOTH] = _g(["light broth"], ["mild numbat chutney"])
LABELS = {BOTH: "with shrimp"}
QUOKKA_TEXT = 'quokka crumb (exception "mild quokka relish" of item rule "quokka relish")'
WOMBAT_TEXT = 'wombat dust (retired from item rule "wombat block")'


def _edit_dishes(header, rows):
    header, rows = sc.edit_dishes(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    extra = {d: (c, region, label, note, g) for d, (c, region, label, note, g, _) in REGRESSION.items()}
    for d, (_, g) in TRIGGER_ROWS.items():
        extra[d] = (d.split("/")[0], "China", "", "Invented trigger fixture row.", g)
    extra[DUP] = (DUP.split("/")[0], "China", "", "Invented trigger fixture row.", DUP_GRAMMAR)
    for d, g in REMOVAL_ROWS.items():
        extra[d] = (d.split("/")[0], "China", LABELS.get(d, ""), "Invented removal fixture row (#335).", g)
    for dish_id, (concept, region, label, note, grammar) in extra.items():
        r = dict(template)
        r.update(dish_id=dish_id, concept_id=concept, canonical_name=f"Fixture dish {dish_id}", region=region,
                 subregion="", variant_label=label, version_note=note, is_common_version="True",
                 flavour_grammar=grammar, rubric_version="v2.4")
        rows.append(r)
    return header, rows


def _edit_sources(header, rows):
    header, rows = sc.edit_sources(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id in [*REGRESSION, *TRIGGER_ROWS, DUP, *REMOVAL_ROWS]:
        r = dict(template)
        r["dish_id"] = dish_id
        rows.append(r)
    return header, rows


def _cd():
    try:
        from flavor_pipeline import composition_draft
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.composition_draft (#264) does not exist yet: {e}")
    return composition_draft


def _rows(url: str, query, params=()) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(query, params).fetchall()


def _rebuild_and_publish(url: str) -> None:
    assert run_dbt(["build", "--exclude", *RUN_ALONE], url) == 0, "dbt build failed"
    pub.publish(url, gates_exit_code=0)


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


@pytest.fixture(scope="module")
def rbase(tmp_path_factory):
    """The built round-3 scenario: dict(admin, name, url, pending)."""
    rl = _relabel()
    _cd()
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "review")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        _rebuild_and_publish(url)
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("review"), edit_dishes=_edit_dishes,
                                                    edit_sources=_edit_sources))
        _rebuild_and_publish(url)
        pending = sorted(r[0] for r in _rows(url, "select dish_id from public.dishes where source = 'relabel_pending'"))
        yield {"admin": admin, "name": name, "url": url, "pending": pending}
    finally:
        _drop(admin, name)


@pytest.fixture
def clone(rbase):
    name, url = _new_db(rbase["admin"], "reviewc", template=rbase["name"])
    try:
        yield url
    finally:
        _drop(rbase["admin"], name)


def _hashes(url: str) -> dict[str, str]:
    return dict(_rows(url, "select dish_id, draft_sha256 from intermediate.int_composition_draft"))


def _draft_ing(url: str, dish_id: str) -> list[tuple]:
    return _rows(url, "select tier, ingredient, is_optional from intermediate.int_dish_ingredients_draft "
                      "where dish_id = %s order by tier, position", (dish_id,))


def _status(url: str) -> dict[tuple[str, str], str]:
    return {(d, r): s for d, r, s in _rows(
        url, "select dish_id, rule, status::text from intermediate.int_dietary_derived_draft")}


def _sources(url: str) -> dict[str, str]:
    return dict(_rows(url, "select dish_id, source from public.dishes"))


def _jsonb_text(v) -> str:
    """Postgres jsonb::text of a parsed JSON value: object keys by (length, bytes), ", " and ": " separators."""
    if isinstance(v, dict):
        keys = sorted(v, key=lambda k: (len(k.encode()), k.encode()))
        return "{" + ", ".join(f"{json.dumps(k, ensure_ascii=False)}: {_jsonb_text(v[k])}" for k in keys) + "}"
    if isinstance(v, list):
        return "[" + ", ".join(_jsonb_text(x) for x in v) + "]"
    return json.dumps(v, ensure_ascii=False)


# ------------------------------------------------------------------------------- review file helpers


def _write_review(d: Path, rows: list[dict], *, header=("dish_id", "draft_sha256", "verdict", "note"),
                  extra_cols: bool = True, comments: bool = True) -> Path:
    d.mkdir(parents=True, exist_ok=True)
    cols = list(header) + (["canonical_name", "picked_as"] if extra_cols else [])
    buf = io.StringIO()
    if comments:
        buf.write("# Owner review of the composition sheet (invented test file).\n# 2 comment lines.\n")
    w = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore", lineterminator="\n")
    w.writeheader()
    for r in rows:
        w.writerow({"note": "", "canonical_name": "x", "picked_as": "sample", **r})
    path = d / REVIEW_FILE
    path.write_text(buf.getvalue(), encoding="utf-8")
    return path


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _gate(d: Path, url: str):
    rows, step = _cd().gate(d, database_url=url)
    return rows, step


def _notes_text(step) -> str:
    steps = step if isinstance(step, list | tuple) else [step]
    return json.dumps([getattr(s, "notes", {}) for s in steps], default=str).lower()


def _owner_rows(rows: list[dict]) -> list[dict]:
    return [r for r in rows if r.get("approval_kind") == "owner_review"]


def _sheet_rows(rows: list[dict]) -> list[dict]:
    return [r for r in rows if r.get("approval_kind", "sheet") == "sheet"]


def _load_approvals(url: str, rows: list[dict], staging: Path, verdicts: list[dict] | None = None) -> None:
    cd = _cd()
    staging = Path(shutil.copytree(STAGING_FIXTURES, staging))
    with (staging / "composition_draft_approvals.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(cd.APPROVAL_COLUMNS), extrasaction="ignore", lineterminator="\r\n")
        w.writeheader()
        w.writerows(rows)
    if verdicts is not None:  # #334 (AC-11-67 Recording): the gate's verdict rows, staged with its approvals
        with (staging / "composition_owner_reviews.csv").open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=list(cd.VERDICT_COLUMNS), extrasaction="ignore", lineterminator="\r\n")
            w.writeheader()
            w.writerows(verdicts)
    load(url, staging)


# ------------------------------------------------------------------------------- expansion rules: seed + migration


def test_expansion_rules_seed_file_holds_the_2026_12_27_rules():
    """AC-11-55: one file `data/seed/draft_expansion_rules.json`; the eight 2026-12-27 rules are kept unchanged as
    `item` rules with no exceptions (rewritten for #355: the file now holds the 1.1.0 rules, one entry per
    (`trigger`, `scope`); the full table is checked in test_composition_draft_rules.py)."""
    path = REPO / "data/seed/draft_expansion_rules.json"
    assert path.exists(), f"{path} is missing"
    data = json.loads(path.read_text(encoding="utf-8"))
    entries = data["rules"] if isinstance(data, dict) else data
    keys = [(e["trigger"], e.get("scope", "item")) for e in entries]
    assert len(set(keys)) == len(keys), "one entry per (trigger, scope)"
    items = {e["trigger"]: e for e in entries if e.get("scope", "item") == "item"}
    for trigger, adds in EXPANSION.items():
        assert trigger in items, f"the 2026-12-27 rule {trigger!r} is missing"
        assert list(items[trigger]["adds"]) == adds, trigger
        assert not items[trigger].get("exceptions"), trigger


def test_expansion_rules_migration_exists():
    """AC-11-55, AC-11-56 Switch: migration 20261227410000 adds raw.draft_expansion_rules and the approvals'
    approval_kind / review_id."""
    files = sorted(MIGRATIONS_DIR.glob(f"{MIGRATION_VERSION}_*.sql"))
    assert len(files) == 1, f"expected one migration {MIGRATION_VERSION}_*.sql, found {[f.name for f in files]}"
    text = files[0].read_text(encoding="utf-8").lower()
    assert "draft_expansion_rules" in text and "approval_kind" in text and "review_id" in text


def test_raw_draft_expansion_rules_loaded_and_never_null(rbase):
    """AC-11-55, spec rule 4: `flavor-pipeline load` fills raw.draft_expansion_rules from the seed file; trigger and
    adds are not null (allowed null rate 0)."""
    q = ("select column_name, is_nullable from information_schema.columns "
         "where table_schema = 'raw' and table_name = 'draft_expansion_rules'")
    cols = dict(_rows(rbase["url"], q))
    assert cols.get("trigger") == "NO" and cols.get("adds") == "NO", cols
    rows = _rows(rbase["url"], "select trigger, adds from raw.draft_expansion_rules")
    assert set(EXPANSION) <= {r[0] for r in rows}  # #355: the 1.1.0 rules hold the 2026-12-27 rules and more
    assert all(r[0] and r[1] for r in rows)


def test_approvals_table_has_kind_and_review_id_keyed_by_dish_and_review(rbase):
    """AC-11-56 Switch: approval_kind (sheet | owner_review) and review_id, both not null; key (dish_id, review_id)."""
    url = rbase["url"]
    cols = {r[0]: r[1] for r in _rows(url, "select column_name, is_nullable from information_schema.columns "
                                           "where table_schema = 'raw' and table_name = 'composition_draft_approvals'")}
    assert cols.get("approval_kind") == "NO" and cols.get("review_id") == "NO", cols
    pk = _rows(url, """
        select a.attname from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = 'raw.composition_draft_approvals'::regclass and i.indisprimary order by a.attname""")
    assert [r[0] for r in pk] == ["dish_id", "review_id"]
    cd = _cd()
    assert {"approval_kind", "review_id"} <= set(cd.APPROVAL_COLUMNS)


def test_migration_backfills_existing_approvals_as_sheet_rows(tmp_path):
    """AC-11-56 Switch: existing approval rows become approval_kind = 'sheet' with review_id = their sheet_sha256;
    no row is deleted."""
    admin = _admin_or_skip()
    before = tmp_path / "migrations"
    before.mkdir()
    for f in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if f.name.split("_", 1)[0] < MIGRATION_VERSION:
            shutil.copy(f, before / f.name)
    name, url = _new_db(admin, "backfill")
    try:
        migrate(url, before)
        with psycopg.connect(url, autocommit=True) as c:
            c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, sheet_sha256,"
                      " approved_at) values ('T-P010/ref', 'relabel-v2.4', %s, %s, now())", ("a" * 64, "b" * 64))
        migrate(url)
        assert _rows(url, "select dish_id, approval_kind, review_id from raw.composition_draft_approvals") == [
            ("T-P010/ref", "sheet", "b" * 64)]
    finally:
        _drop(admin, name)


# ------------------------------------------------------------------------------- expansion rules: dbt


def test_untouched_draft_keeps_its_old_draft_sha256_byte_for_byte(rbase):
    """AC-11-55 [critical for carrying owner oks over]: a draft no expansion rule touches is the relabel grammar byte
    for byte, and its draft_sha256 equals the hash computed the old way (sha256 of the relabel grammar's canonical
    jsonb text), both in SQL and recomputed here from the delivered grammar."""
    url = rbase["url"]
    old_sql = dict(_rows(url, """
        select dish_id, encode(sha256(convert_to(flavour_grammar_relabel::jsonb::text, 'UTF8')), 'hex')
        from marts.dim_dish where source = 'relabel_pending'"""))
    new = _hashes(url)
    old_py = hashlib.sha256(_jsonb_text(sc.delivered_grammar(UNTOUCHED)).encode()).hexdigest()
    assert new[UNTOUCHED] == old_sql[UNTOUCHED] == old_py
    for d in (sc.SHRIMP_PASTE, sc.FISH_SAUCE, sc.NOTE_HIT, sc.NO_BODY, "T-2/alt", "T-P001/ref"):
        assert new[d] == old_sql[d], f"{d}: no trigger matches, so its draft_sha256 must not change"
    same = dict(_rows(url, """
        select x.dish_id, x.flavour_grammar_draft::jsonb = d.flavour_grammar_relabel::jsonb
        from intermediate.int_composition_draft x join marts.dim_dish d using (dish_id)"""))
    assert same[UNTOUCHED] is True


@pytest.mark.parametrize("dish_id", sorted(TRIGGER_ROWS))
def test_each_trigger_adds_its_ingredients_to_the_items_tier(rbase, dish_id):
    """AC-11-55: an item matching a trigger (whole words, plurals) gets each added ingredient appended to its tier as
    a non-optional item; the original item is kept; the draft_sha256 changes."""
    url = rbase["url"]
    trigger, grammar = TRIGGER_ROWS[dish_id]
    original = json.loads(grammar)
    rows = _draft_ing(url, dish_id)
    body = [(i, o) for t, i, o in rows if t == "body"]
    for item in original["body"]:
        assert (item["ingredient"], False) in body, f"{dish_id}: original item dropped"
    for added in EXPANSION[trigger]:
        assert (added, False) in body, f"{dish_id}: {trigger} did not add {added} (body: {body})"
    assert [t for t, _, _ in rows if t == "base"] == ["base"] * len(original["base"]), "only the item's tier grows"
    old = hashlib.sha256(_jsonb_text(original).encode()).hexdigest()
    assert _hashes(url)[dish_id] != old


def test_draft_sha256_covers_the_expansion_output(rbase):
    """AC-11-55 / AC-11-56 [carrying owner oks over]: draft_sha256 is the sha256 of the expanded draft (the jsonb
    text of flavour_grammar_draft), for every draft, so an owner `ok` carries over only while the expanded draft
    is unchanged."""
    url = rbase["url"]
    rows = _rows(url, """
        select dish_id, draft_sha256, encode(sha256(convert_to(flavour_grammar_draft::jsonb::text, 'UTF8')), 'hex')
        from intermediate.int_composition_draft""")
    assert rows
    assert [(d, h) for d, h, e in rows if h != e] == []
    expanded = dict(_rows(url, "select dish_id, flavour_grammar_draft::jsonb::text "
                               "from intermediate.int_composition_draft"))
    for d, (trigger, _) in TRIGGER_ROWS.items():
        for added in EXPANSION[trigger]:
            assert f'"{added}"' in expanded[d], f"{d}: the hashed draft lacks {added}"


def test_owner_ok_on_the_pre_expansion_hash_approves_nothing(clone, tmp_path):
    """AC-11-56 Owner review (case 2): an `ok` on the hash of the relabel grammar before expansion does not approve
    a dish whose draft an expansion rule changed."""
    d = "T-X4/ref"
    old = hashlib.sha256(_jsonb_text(json.loads(TRIGGER_ROWS[d][1])).encode()).hexdigest()
    assert _hashes(clone)[d] != old, "the scenario needs the expansion to change the draft"
    path = _write_review(tmp_path / "pre", [{"dish_id": d, "draft_sha256": old, "verdict": "ok"}])
    rows, _ = _gate(path.parent, clone)
    assert _owner_rows(rows) == []


def test_expansion_adds_no_duplicate(rbase):
    """AC-11-55: an ingredient the tier already names is not added twice."""
    body = [i for t, i, _ in _draft_ing(rbase["url"], DUP) if t == "body"]
    assert body.count("wheat") == 1, body


def test_expansion_keeps_gluten_hidden_and_never_permissive(rbase):
    """AC-11-55 [safety]: rules only add ingredients, so no draft row is permissive
    (assert_dietary_draft_never_permissive passes). Gluten has no ingredient-evidence step in AC-11-13, so a draft
    naming wheat keeps gluten_free unknown or not_compatible, never compatible (hidden from gluten-free users either
    way; coordinator default 2026-12-27, option A). Egg has ingredient evidence, so breaded gives egg_free
    not_compatible."""
    st = _status(rbase["url"])
    for d in TRIGGER_ROWS:
        assert st[(d, "gluten_free")] in ("unknown", "not_compatible"), (d, st[(d, "gluten_free")])
    assert st[("T-X7/ref", "egg_free")] == "not_compatible"
    assert [k for k, v in st.items() if v in PERMISSIVE] == []
    assert run_dbt(["test", "--select", "assert_dietary_draft_never_permissive"], rbase["url"]) == 0


# ------------------------------------------------------------------------------- regression rows (case 10)


@pytest.fixture(scope="module")
def sheet_approved(rbase, tmp_path_factory):
    """Sheet-1 approvals of a sheet marked all ok (no owner review): the dishes the gate approves sheet-wide."""
    cd = _cd()
    d = tmp_path_factory.mktemp("regsheet") / cd.DRAFT_DIR
    path = Path(cd.write_sheet(rbase["url"], d, seed=SEED))
    sc.write_marked(path)
    rows, _ = _gate(d, rbase["url"])
    return {r["dish_id"] for r in _sheet_rows(rows)}


@pytest.mark.parametrize("dish_id", sorted(REGRESSION))
def test_regression_row_is_hidden_for_the_rule_it_broke(rbase, sheet_approved, dish_id):
    """AC-11-56 Owner review, the 6 `wrong` rows of 2026-12-27 [safety]: after the fix each dish is hidden for each
    rule it was wrong about: its status for that rule is not permissive (`not_compatible`, or `unknown` for gluten
    from wheat, AC-11-13 has no gluten ingredient step; coordinator default 2026-12-27, option A), or it is flagged
    (no sheet approval, so it stays relabel_pending and hidden from every user). Never permissive and approved."""
    st = _status(rbase["url"])
    for rule in REGRESSION[dish_id][5]:
        ok = st[(dish_id, rule)] not in PERMISSIVE or dish_id not in sheet_approved
        assert ok, f"{dish_id}: {rule} is {st[(dish_id, rule)]} and the dish is approved sheet-wide"


@pytest.mark.parametrize("dish_id", ["T-AM-MX-N005/ref", WONTON, "T-EA-CN-N013/ref", "T-EA-JP-N006/ref",
                                     "T-SEU-IT-030/italian_american"])
def test_regression_wheat_rows_name_wheat_and_gluten_is_hidden(rbase, dish_id):
    """AC-11-55: flour tortilla bowl, wonton wrappers, chaoshou wrappers, ramen and breaded give wheat (flour) in the
    draft, so gluten_free is unknown or not_compatible, never compatible (AC-11-13 has no gluten ingredient step;
    coordinator default 2026-12-27, option A); breaded also gives egg and breadcrumbs, so egg_free is
    not_compatible (AC-11-13 egg ingredient evidence)."""
    url = rbase["url"]
    names = {i for _, i, _ in _draft_ing(url, dish_id)}
    assert names & {"wheat", "wheat flour"}, (dish_id, names)
    assert _status(url)[(dish_id, "gluten_free")] in ("unknown", "not_compatible")
    if dish_id == "T-SEU-IT-030/italian_american":
        assert {"wheat flour", "egg", "breadcrumbs"} <= names
        assert _status(url)[(dish_id, "egg_free")] == "not_compatible"


@pytest.mark.parametrize("dish_id", [WONTON])
def test_regression_note_names_missing_ingredient_so_flagged(rbase, sheet_approved, dish_id):
    """AC-11-56 Label-composition check: the wonton note names egg ("egg-dough"), which its draft lacks, so it is
    flagged: no sheet approval although it has a known structure and a country. (#355: the bento note names
    sesame, and the 1.1.0 `sesame` description rule now adds `sesame seeds` to its draft, so it is no longer flagged;
    test_bento_draft_now_names_sesame_seeds checks that instead.)"""
    url = rbase["url"]
    known = dict(_rows(url, "select dish_id, is_structure_known from intermediate.int_composition_draft"))
    country = dict(_rows(url, "select dish_id, country_code from marts.dim_dish"))
    assert known[dish_id] and country.get(dish_id), "the scenario needs a dish that would otherwise qualify"
    assert sheet_approved, "the sheet-wide pass approved nothing"
    assert dish_id not in sheet_approved


def test_bento_draft_now_names_sesame_seeds(rbase):
    """AC-11-55 (#355) regression row EA-JP-N008/ref: the note names sesame and no draft item does, so the
    `sesame` description rule adds `sesame seeds` to `accent`; sesame_free stays unknown or not_compatible."""
    rows = _draft_ing(rbase["url"], BENTO)
    assert ("accent", "sesame seeds", False) in rows, rows
    assert _status(rbase["url"])[(BENTO, "sesame_free")] in ("unknown", "not_compatible")


# ------------------------------------------------------------------------------- owner review (cases 1, 4-7)


def test_owner_ok_on_the_exact_hash_approves_that_dish(clone, tmp_path):
    """AC-11-56 Owner review (case 1): an `ok` row whose draft_sha256 equals the current hash writes one
    `owner_review` approval; `#` lines and extra columns are ignored; review_id = sheet_sha256 = the file's sha256;
    no sheet in the folder is needed."""
    h = _hashes(clone)
    path = _write_review(tmp_path / "ok", [{"dish_id": UNTOUCHED, "draft_sha256": h[UNTOUCHED], "verdict": "ok"}])
    rows, _ = _gate(path.parent, clone)
    own = _owner_rows(rows)
    assert [r["dish_id"] for r in own] == [UNTOUCHED]
    r = own[0]
    assert r["review_id"] == _sha(path) == r["sheet_sha256"]
    assert r["draft_sha256"] == h[UNTOUCHED] and r["label_version"] and r["approved_at"]


@pytest.mark.parametrize("variant", ["one_char", "upper", "short"])
def test_owner_ok_on_any_other_hash_approves_nothing(clone, tmp_path, variant):
    """AC-11-56 Owner review (case 1): one hex character changed, upper-case hex, or 63 characters: no approval."""
    h = _hashes(clone)[UNTOUCHED]
    bad = {"one_char": h[:-1] + ("0" if h[-1] != "0" else "1"), "upper": h.upper(), "short": h[:63]}[variant]
    if variant == "upper":
        assert bad != h, "the hash needs a letter for this case"
    path = _write_review(tmp_path / variant, [{"dish_id": UNTOUCHED, "draft_sha256": bad, "verdict": "ok"}])
    rows, _ = _gate(path.parent, clone)
    assert _owner_rows(rows) == []


def test_owner_ok_approves_and_switches_a_flagged_dish_and_a_flagged_common(clone, tmp_path):
    """AC-11-56 Owner review (case 4): a per-dish `ok` on the current hash approves a flagged dish (T-L1/shrimp) and
    a flagged common (T-2/alt, label "with shrimp"), and both switch to catalog; neither ever gets a `sheet` row."""
    cd = _cd()
    common = "T-2/alt"
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute("update raw.relabel_dishes set variant_label = 'with shrimp' where dish_id = %s",
                         (common,)).rowcount == 1
    _rebuild_and_publish(clone)
    # sheet-wide: a passed sheet 1 gives neither a `sheet` row
    sd = tmp_path / "sheet" / cd.DRAFT_DIR
    spath = Path(cd.write_sheet(clone, sd, seed=SEED))
    sc.write_marked(spath)
    srows, _ = _gate(sd, clone)
    assert {r["dish_id"] for r in _sheet_rows(srows)} & {sc.LABEL_HIT, common} == set()
    # per dish: the owner's ok approves both; each marked row shows the flag as the sheet writer does
    # (picked_as names `flagged`, label_warn lists the terms), so the ok is an informed one
    h = _hashes(clone)
    warn = cd.state_from_db(clone).flagged
    assert {sc.LABEL_HIT, common} <= set(warn), warn
    path = _write_review(tmp_path / "rev", [{"dish_id": d, "draft_sha256": h[d], "verdict": "ok",
                                             "picked_as": "flagged", "label_warn": "; ".join(warn[d])}
                                            for d in (sc.LABEL_HIT, common)],
                         header=("dish_id", "draft_sha256", "verdict", "note", "label_warn"))
    rows, _ = _gate(path.parent, clone)
    assert {r["dish_id"] for r in _owner_rows(rows)} == {sc.LABEL_HIT, common}
    assert {r["dish_id"] for r in _sheet_rows(rows)} & {sc.LABEL_HIT, common} == set()
    _load_approvals(clone, rows, tmp_path / "stg")
    _rebuild_and_publish(clone)
    src = _sources(clone)
    assert src[sc.LABEL_HIT] == "catalog" and src[common] == "catalog"


def test_owner_wrong_row_never_approves(clone, tmp_path):
    """AC-11-56 Owner review (case 3): a `wrong` row with the matching hash writes no row."""
    h = _hashes(clone)
    path = _write_review(tmp_path / "wrong", [{"dish_id": UNTOUCHED, "draft_sha256": h[UNTOUCHED],
                                               "verdict": "wrong"}])
    rows, _ = _gate(path.parent, clone)
    assert _owner_rows(rows) == []


def test_review_file_at_a_path_git_would_track_is_refused(clone):
    """AC-11-56 Owner review (case 5): the gate refuses a review file whose path git does not ignore (it would be
    committed): no row, and it says why."""
    d = REPO / "pipeline" / "tests" / f"_tmp_review_{uuid.uuid4().hex[:8]}" / "composition_draft"
    try:
        h = _hashes(clone)
        path = _write_review(d, [{"dish_id": UNTOUCHED, "draft_sha256": h[UNTOUCHED], "verdict": "ok"}])
        ignored = subprocess.run(["git", "check-ignore", "-q", str(path)], cwd=REPO, check=False).returncode == 0
        assert not ignored, "the test path must be one git would track"
        rows, step = _gate(d, clone)
        assert _owner_rows(rows) == []
        assert "refus" in _notes_text(step)
    finally:
        shutil.rmtree(d.parent, ignore_errors=True)


BAD_FILES = {
    "missing_verdict_column": dict(header=("dish_id", "draft_sha256", "note")),
    "duplicate_dish_id": dict(duplicate=True),
    "bad_verdict": dict(verdict="fine"),
    "bad_hash": dict(hash_suffix="zz"),
}


@pytest.mark.parametrize("case", sorted(BAD_FILES))
def test_bad_review_file_is_refused_with_a_message(clone, tmp_path, case):
    """AC-11-56 Owner review (case 5): a missing required column, a duplicate dish_id, a verdict other than ok|wrong
    or a hash that is not 64 lowercase hex refuses the whole file: zero rows (also for its valid rows), a message."""
    spec = BAD_FILES[case]
    h = _hashes(clone)
    rows = [{"dish_id": UNTOUCHED, "draft_sha256": h[UNTOUCHED], "verdict": "ok"},
            {"dish_id": "T-P011/ref", "draft_sha256": h["T-P011/ref"], "verdict": spec.get("verdict", "ok")}]
    if spec.get("duplicate"):
        rows.append(dict(rows[0]))
    if spec.get("hash_suffix"):
        rows[1]["draft_sha256"] = h["T-P011/ref"][:-2] + spec["hash_suffix"]
    path = _write_review(tmp_path / case, rows, header=spec.get("header", ("dish_id", "draft_sha256", "verdict",
                                                                           "note")))
    got, step = _gate(path.parent, clone)
    assert _owner_rows(got) == [], case
    assert "refus" in _notes_text(step), case


def test_review_row_for_an_ineligible_dish_writes_no_row(clone, tmp_path):
    """AC-11-56 Owner review (case 7): an `ok` row for a dish without is_structure_known (T-S1/ref), without a
    country (T-C1/ref) or already catalog (T-1/ref) writes no row; the others in the file still approve."""
    h = _hashes(clone)
    rows = [{"dish_id": sc.NO_BODY, "draft_sha256": h[sc.NO_BODY], "verdict": "ok"},
            {"dish_id": sc.NO_COUNTRY, "draft_sha256": h[sc.NO_COUNTRY], "verdict": "ok"},
            {"dish_id": "T-1/ref", "draft_sha256": "c" * 64, "verdict": "ok"},
            {"dish_id": UNTOUCHED, "draft_sha256": h[UNTOUCHED], "verdict": "ok"}]
    got, _ = _gate(_write_review(tmp_path / "inelig", rows).parent, clone)
    assert {r["dish_id"] for r in _owner_rows(got)} == {UNTOUCHED}


def test_owner_approvals_are_append_only_under_their_review_id(clone, tmp_path):
    """AC-11-56 Switch (case 6): a second review adds rows under its own review_id and leaves the earlier rows
    unchanged; a run with no review file keeps them; the same dish can be approved under two reviews. (#334,
    AC-11-68: once review a is loaded its id is expected, so the folder keeps it next to review b, and each load
    stages the gate's verdict rows with its approvals.)"""
    cd = _cd()
    h = _hashes(clone)
    a = _write_review(tmp_path / "a", [{"dish_id": UNTOUCHED, "draft_sha256": h[UNTOUCHED], "verdict": "ok"}])
    rows_a, verdicts_a, _ = cd.gate_with_verdicts(a.parent, database_url=clone)
    _load_approvals(clone, rows_a, tmp_path / "stg_a", verdicts=verdicts_a)
    q = "select dish_id, approval_kind, review_id, draft_sha256 from raw.composition_draft_approvals"
    first = set(_rows(clone, q))
    assert first == {(UNTOUCHED, "owner_review", _sha(a), h[UNTOUCHED])}
    b = _write_review(tmp_path / "b", [{"dish_id": d, "draft_sha256": h[d], "verdict": "ok", "note": "second"}
                                       for d in (UNTOUCHED, "T-P011/ref")])
    assert _sha(a) != _sha(b)
    shutil.copy(a, b.parent / "spot_check_composition_owner_reviewed_2026-12-26.csv")
    rows_b, verdicts_b, _ = cd.gate_with_verdicts(b.parent, database_url=clone)
    _load_approvals(clone, rows_b, tmp_path / "stg_b", verdicts=verdicts_b)
    second = set(_rows(clone, q))
    assert first <= second
    assert {r for r in second if r[2] == _sha(b)} == {(UNTOUCHED, "owner_review", _sha(b), h[UNTOUCHED]),
                                                      ("T-P011/ref", "owner_review", _sha(b), h["T-P011/ref"])}
    load(clone, STAGING_FIXTURES)  # a run with no review file
    assert set(_rows(clone, q)) == second


# ------------------------------------------------------------------------------- changed draft and the next sheet


def _sheet_by_id(path: Path) -> dict[str, dict]:
    return {r["dish_id"]: r for r in sc.split_sheet(path)[2]}


def test_changed_draft_never_inherits_an_ok_and_goes_to_the_next_sheet(clone, tmp_path):
    """AC-11-56 Owner review (case 2): the owner says `ok` on hash H; an expansion rule then changes the draft to H2.
    No approval row, the dish stays relabel_pending, and the next sheet lists it as picked_as = changed_draft."""
    cd = _cd()
    h1 = _hashes(clone)[UNTOUCHED]
    d = tmp_path / cd.DRAFT_DIR
    _write_review(d, [{"dish_id": UNTOUCHED, "draft_sha256": h1, "verdict": "ok"}])
    with psycopg.connect(clone, autocommit=True) as c:
        kind = c.execute("select data_type from information_schema.columns where table_schema = 'raw' "
                         "and table_name = 'draft_expansion_rules' and column_name = 'adds'").fetchone()
        assert kind is not None, "raw.draft_expansion_rules.adds does not exist"
        adds = ["test added ingredient"]
        value = json.dumps(adds) if kind[0] in ("json", "jsonb", "text") else adds
        has_scope = c.execute("select 1 from information_schema.columns where table_schema = 'raw' "
                              "and table_name = 'draft_expansion_rules' and column_name = 'scope'").fetchone()
        if has_scope:  # #355: scope, exceptions and tier (an item rule has no tier)
            c.execute("insert into raw.draft_expansion_rules (trigger, scope, adds, exceptions, tier) "
                      "values ('garlic', 'item', %s, array[]::text[], null)", (value,))
        else:
            c.execute("insert into raw.draft_expansion_rules (trigger, adds) values ('garlic', %s)", (value,))
    _rebuild_and_publish(clone)
    h2 = _hashes(clone)[UNTOUCHED]
    assert h2 != h1, "the scenario needs the expansion to change the draft"
    rows, _ = _gate(d, clone)
    assert UNTOUCHED not in {r["dish_id"] for r in rows}
    _load_approvals(clone, rows, tmp_path / "stg")
    _rebuild_and_publish(clone)
    assert _sources(clone)[UNTOUCHED] == "relabel_pending"
    nxt = _sheet_by_id(Path(cd.write_sheet(clone, d, seed=SEED + 1)))
    assert UNTOUCHED in nxt and "changed_draft" in nxt[UNTOUCHED]["picked_as"]


def test_wrong_dish_goes_to_the_next_sheet_as_wrong_fixed_even_with_the_same_hash(clone, tmp_path):
    """AC-11-56 Owner review / Next sheet (case 3): a dish of a `wrong` row is on the next sheet as wrong_fixed,
    whatever its hash; a flagged pending dish without an approval is there as flagged; an approved dish is not."""
    cd = _cd()
    h = _hashes(clone)
    d = tmp_path / cd.DRAFT_DIR
    _write_review(d, [{"dish_id": UNTOUCHED, "draft_sha256": h[UNTOUCHED], "verdict": "wrong"},
                      {"dish_id": "T-P011/ref", "draft_sha256": h["T-P011/ref"], "verdict": "ok"}])
    rows, _ = _gate(d, clone)
    _load_approvals(clone, rows, tmp_path / "stg")
    _rebuild_and_publish(clone)
    # the flagged group is capped (AC-11-77; default 10 since #373): room for every waiting flagged dish
    path = Path(cd.write_sheet(clone, d, seed=SEED + 1, max_rows=40))
    nxt = _sheet_by_id(path)
    assert UNTOUCHED in nxt and "wrong_fixed" in nxt[UNTOUCHED]["picked_as"]
    assert sc.LABEL_HIT in nxt and "flagged" in nxt[sc.LABEL_HIT]["picked_as"]
    assert "T-P011/ref" not in nxt, "an approved dish is not on the next sheet"
    for r in nxt.values():
        assert r["picked_as"].strip(), r["dish_id"]
    pre = "".join(sc.split_sheet(path)[0]).lower()
    assert "owner" in pre and "flagged" in pre, "opening lines: owner-approved and flagged counts"


def test_mixed_next_sheet_one_wrong_blocks_the_sheet_wide_group_only(clone, tmp_path):
    """AC-11-56 Fail (case 8): on the next sheet one `wrong` row among the sampled group means no `sheet` row is
    written, while an `ok` on a group (3) dish (flagged T-L1/shrimp, current hash) still approves it per dish."""
    cd = _cd()
    h = _hashes(clone)
    d = tmp_path / cd.DRAFT_DIR
    _write_review(d, [{"dish_id": "T-P011/ref", "draft_sha256": h["T-P011/ref"], "verdict": "wrong"}])
    path = Path(cd.write_sheet(clone, d, seed=SEED + 1, max_rows=40))
    nxt = _sheet_by_id(path)
    assert sc.LABEL_HIT in nxt
    sampled = sorted(k for k, r in nxt.items() if r["picked_as"].strip() == "sample")
    assert sampled, "the next sheet needs a sampled row"
    sc.write_marked(path, verdicts={sampled[0]: "wrong"})
    rows, _ = _gate(d, clone)
    assert _sheet_rows(rows) == [], "a wrong row fails the sheet-wide pass"
    assert sc.LABEL_HIT in {r["dish_id"] for r in _owner_rows(rows)}
    assert sampled[0] not in {r["dish_id"] for r in rows}


def test_no_review_file_written_in_git():
    """AC-11-56 Owner review: the review file's home `data/external/composition_draft/` is git-ignored."""
    p = REPO / "data/external/composition_draft" / REVIEW_FILE
    assert subprocess.run(["git", "check-ignore", "-q", str(p)], cwd=REPO, check=False).returncode == 0
    tracked = subprocess.run(["git", "ls-files", "data/external/composition_draft"], cwd=REPO, check=True,
                             capture_output=True, text=True).stdout
    assert re.sub(r".*SOURCE\.md\n?", "", tracked) == ""


# ------------------------------------------------------------------------------- #335: removed_by_rule (AC-11-76)
#
# Interfaces assumed (named by the ACs or the spec handoff): the sheet and drafts.csv column `removed_by_rule`; the
# `picked_as` group `removed_add`; `sheet --max-rows N` and the module constant SHEET_MAX_ROWS (10 since #373); the
# sheet and the gate read the rules file's `retired_adds` from `composition_draft.EXPANSION_RULES_PATH` at call time
# (the tests point it at a temporary file with monkeypatch); `status` and the run report print, per group, a line naming
# "removal" (or "flagged"), "waiting" and the count, and a line naming the group, "not on" and the left-off count.


def _put_rule(url: str, trigger: str, adds: list[str], exceptions: list[str] = ()) -> None:
    """An invented item rule straight into raw.draft_expansion_rules (no seed file entry: later loads keep it,
    AC-11-74)."""
    with psycopg.connect(url, autocommit=True) as c:
        c.execute("insert into raw.draft_expansion_rules (trigger, scope, adds, exceptions, tier) "
                  "values (%s, 'item', %s, %s, null) on conflict (trigger, scope) do update "
                  "set adds = excluded.adds, exceptions = excluded.exceptions", (trigger, adds, list(exceptions)))


def _quokka(url: str) -> None:
    """The removal rule: its trigger occurs in the REMOVAL dishes only inside the exception, so it adds nothing to
    them and their drafts (and draft_sha256) stay as delivered: no dbt build is needed."""
    _put_rule(url, "quokka relish", ["quokka crumb"], ["mild quokka relish"])


def _ext(tmp_path: Path) -> tuple[Path, Path]:
    ext = tmp_path / "external"
    d = ext / _cd().DRAFT_DIR
    d.mkdir(parents=True, exist_ok=True)
    return ext, d


def _next_sheet_setup(url: str, d: Path) -> None:
    """Makes the next `sheet` a next sheet: an owner review file approving one plain dish (T-P011/ref) on its
    current hash, so no group (3) row comes from it."""
    _write_review(d, [{"dish_id": "T-P011/ref", "draft_sha256": _hashes(url)["T-P011/ref"], "verdict": "ok"}])


def _sheet_cli(url: str, ext: Path, capsys, *extra: str, seed: int = SEED + 1) -> tuple[Path, str]:
    """`python -m flavor_pipeline.composition_draft sheet` on the database; returns (sheet path, stdout)."""
    cd = _cd()
    capsys.readouterr()
    assert cd.main(["sheet", "--external-dir", str(ext), "--database-url", url, "--seed", str(seed), *extra]) == 0
    return ext / cd.DRAFT_DIR / cd.SHEET_FILE, capsys.readouterr().out


def _status_cli(url: str, ext: Path, capsys) -> str:
    cd = _cd()
    capsys.readouterr()
    cd.main(["status", "--external-dir", str(ext), "--database-url", url])
    return capsys.readouterr().out


def _drafts_csv(d: Path) -> dict[str, dict]:
    with (d / _cd().DRAFTS_FILE).open(newline="", encoding="utf-8") as f:
        return {r["dish_id"]: r for r in csv.DictReader(f)}


def _groups(row: dict) -> set[str]:
    return {g.strip() for g in (row.get("picked_as") or "").split(";") if g.strip()}


def _mark(path: Path, *, drop: tuple[str, ...] = (), edit=None, verdicts: dict[str, str] | None = None) -> None:
    """Mark every row `ok` (or per dish), optionally drop columns and edit rows; keep the opening lines."""
    pre, header, rows = sc.split_sheet(path)
    for r in rows:
        r["verdict"] = (verdicts or {}).get(r["dish_id"], "ok")
    if edit is not None:
        edit(rows)
    cols = [c for c in header if c not in drop]
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore", lineterminator="\n")
    w.writeheader()
    w.writerows(rows)
    path.write_text("".join(pre) + buf.getvalue(), encoding="utf-8")


def _capped_order(st, ids: list[str], slots: int) -> list[str]:
    """AC-11-77 Capped order (#373), written out from the spec: up to floor(s/5) famous dishes (country US, FR or IT,
    highest pop_global, ties by dish_id), then the dishes of ASIAN_REGIONS with country CN, then the other Asian
    dishes, then the rest, each part by ascending dish_id; a part that runs out leaves its slots to the next."""
    by_id = st.by_id

    def pop(i: str) -> float:
        return float(by_id[i].get("pop_global") or 0)

    famous = sorted((i for i in ids if (by_id[i].get("country_code") or "") in ("US", "FR", "IT")),
                    key=lambda i: (-pop(i), i))[:slots // 5]
    rest = [i for i in ids if i not in famous]
    asian = [i for i in rest if by_id[i].get("region") in _cd().ASIAN_REGIONS]
    cn = sorted(i for i in asian if by_id[i].get("country_code") == "CN")
    other_asian = sorted(i for i in asian if i not in cn)
    others = sorted(i for i in rest if i not in asian)
    return (famous + cn + other_asian + others)[:slots]


def _tok(n: int):
    return re.compile(rf"(?<![\d,.]){n:,}(?![\d,.])")


def _line_with(text: str, words: tuple[str, ...], n: int) -> bool:
    return any(all(w in ln.lower() for w in words) and _tok(n).search(ln) for ln in text.splitlines())


def test_sheet_and_drafts_file_have_the_removed_by_rule_column():
    """AC-11-76, AC-11-77: `removed_by_rule` is a column of the sheet (after `label_warn`) and of drafts.csv."""
    cd = _cd()
    assert "removed_by_rule" in cd.SHEET_COLUMNS
    assert cd.SHEET_COLUMNS.index("removed_by_rule") == cd.SHEET_COLUMNS.index("label_warn") + 1
    assert "removed_by_rule" in cd.DRAFTS_COLUMNS
    assert cd.SHEET_MAX_ROWS == 10  # #373 (AC-11-77): was 20


def test_removed_by_rule_shows_an_exception_and_is_blank_otherwise(clone, tmp_path, capsys):
    """AC-11-76: adding an exception that covers a fixture dish's trigger makes that dish's row show the removed
    ingredient, the exception and the rule; a dish whose draft still names the ingredient (another item names it, or
    the trigger also occurs outside the exception) shows nothing for it; a dish no rule touches is blank. drafts.csv
    holds the same text for every pending dish (spec rule 4: the column is present on every row, blank allowed)."""
    _quokka(clone)
    ext, d = _ext(tmp_path)
    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "20")
    sheet = _sheet_by_id(path)
    assert sheet[REMOVAL[0]]["removed_by_rule"] == QUOKKA_TEXT
    drafts = _drafts_csv(d)
    assert all("removed_by_rule" in r and r["removed_by_rule"] is not None for r in drafts.values())
    for dish in REMOVAL:
        assert drafts[dish]["removed_by_rule"] == QUOKKA_TEXT, dish
    for dish in (NAMES_IT, FIRES_TOO, UNTOUCHED, RETIRED_DISH):
        assert drafts[dish]["removed_by_rule"] == "", dish
    for r in sheet.values():
        assert r["removed_by_rule"] == drafts[r["dish_id"]]["removed_by_rule"], r["dish_id"]


def test_removed_by_rule_shows_a_retired_name(clone, tmp_path, capsys, monkeypatch):
    """AC-11-76, AC-11-73: a `retired_adds` name of a rule that fires on a fixture dish shows on its row as
    `<ingredient> (retired from item rule "<trigger>")` once the load removed it and the drafts were rebuilt."""
    cd = _cd()
    _put_rule(clone, "wombat block", ["wombat dust", "wombat spice"])
    _rebuild_and_publish(clone)
    assert {"wombat dust", "wombat spice"} <= {i for _, i, _ in _draft_ing(clone, RETIRED_DISH)}
    data = json.loads((REPO / "data/seed/draft_expansion_rules.json").read_text(encoding="utf-8"))
    data["rules"].append({"trigger": "wombat block", "adds": ["wombat spice"], "retired_adds": ["wombat dust"]})
    rules = tmp_path / "rules_retired.json"
    rules.write_text(json.dumps(data), encoding="utf-8")
    monkeypatch.setattr(cd, "EXPANSION_RULES_PATH", rules)
    load(clone, STAGING_FIXTURES, expansion_rules_path=rules)
    _rebuild_and_publish(clone)
    assert "wombat dust" not in {i for _, i, _ in _draft_ing(clone, RETIRED_DISH)}
    ext, d = _ext(tmp_path)
    _sheet_cli(clone, ext, capsys)
    assert _drafts_csv(d)[RETIRED_DISH]["removed_by_rule"] == WOMBAT_TEXT


# ------------------------------------------------------------------------------- #335: removal dishes (AC-11-77)


def test_exception_added_to_a_firing_rule_puts_the_dish_first_on_the_next_sheet(clone, tmp_path, capsys):
    """AC-11-77: an exception added to a rule that fires on a fixture pending dish puts that dish on the next sheet;
    its `picked_as` contains `removed_add` and the `removed_add` rows come first, before every other row."""
    _put_rule(clone, "quokka relish", ["quokka crumb"])
    _rebuild_and_publish(clone)
    assert "quokka crumb" in {i for _, i, _ in _draft_ing(clone, REMOVAL[0])}, "the rule must fire first"
    _quokka(clone)  # the exception
    _rebuild_and_publish(clone)
    ext, d = _ext(tmp_path)
    _next_sheet_setup(clone, d)
    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "20")
    rows = sc.split_sheet(path)[2]
    first = rows[0]
    assert first["dish_id"] == REMOVAL[0] and "removed_add" in _groups(first), first
    flags = ["removed_add" in _groups(r) for r in rows]
    assert flags == sorted(flags, reverse=True), "removed_add rows must come before every other row"


def test_cap_of_20_takes_the_6_lowest_removal_dishes_and_states_6_on_and_3_left(clone, tmp_path, capsys):
    """AC-11-77 Sheet size: with `--max-rows 20`, 4 commons, 10 sample dishes and 9 waiting removal dishes, the
    sheet has 20 rows: 6 removal dishes in the capped order (#373; all 9 are Chinese with no famous dish, so the order
    is the lowest dish_id) (no flagged row), 3 left for a later sheet; the
    opening lines state 6 on the sheet and 3 left. No removal dish is ever a sample row."""
    _quokka(clone)
    ext, d = _ext(tmp_path)
    _next_sheet_setup(clone, d)
    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "20")
    pre, _, rows = sc.split_sheet(path)
    assert sum("common" in _groups(r) for r in rows) == 4
    assert sum("sample" in _groups(r) for r in rows) == 10
    assert len(rows) == 20
    assert [r["dish_id"] for r in rows if "removed_add" in _groups(r)] == list(REMOVAL[:6])
    assert [r["dish_id"] for r in rows if "flagged" in _groups(r)] == []
    assert all("sample" not in _groups(r) for r in rows if r["dish_id"] in REMOVAL)
    lines = [ln for ln in pre if "removed_add" in ln or "removal" in ln.lower()]
    assert any(_tok(6).search(ln) and _tok(3).search(ln) for ln in lines), pre


def test_capped_sheet_marked_ok_passes_and_approves_no_removal_dish_sheet_wide(clone, tmp_path, capsys):
    """AC-11-77 Sheet-wide pass with a cap: that sheet, fully marked `ok`, passes the sheet-wide pass, writes no
    approval for the 3 removal dishes left off and no `sheet` approval for any removal or flagged dish; each
    removal dish on it (its row showed its current `removed_by_rule`) gets one `owner_review` row on its unchanged
    hash and switches after `dbt build`, while a removal dish left off stays relabel_pending."""
    cd = _cd()
    _quokka(clone)
    ext, d = _ext(tmp_path)
    _next_sheet_setup(clone, d)
    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "20")
    _mark(path)
    rows, step = _gate(d, clone)
    assert step.notes.get("status") == "approved", step.notes
    by_dish: dict[str, list[dict]] = {}
    for r in rows:
        by_dish.setdefault(r["dish_id"], []).append(r)
    for dish in REMOVAL[6:]:
        assert dish not in by_dish, f"{dish} was left off the sheet and must wait"
    flagged = set(cd.state_from_db(clone).flagged)
    assert {r["dish_id"] for r in _sheet_rows(rows)} & (set(REMOVAL) | flagged) == set()
    h = _hashes(clone)
    assert [(r["approval_kind"], r["draft_sha256"]) for r in by_dish[REMOVAL[0]]] == [("owner_review", h[REMOVAL[0]])]
    _load_approvals(clone, rows, tmp_path / "stg")
    _rebuild_and_publish(clone)
    src = _sources(clone)
    assert src[REMOVAL[0]] == "catalog"
    assert src[REMOVAL[-1]] == "relabel_pending"


def test_removal_dish_ok_on_a_row_without_the_column_or_with_other_text_approves_nothing(clone, tmp_path, capsys):
    """AC-11-77: on a fully marked sheet with zero `wrong` rows, a removal dish marked `ok` on a row without the
    `removed_by_rule` column gets no approval row (and no `sheet` row); a row that showed other text (blank) neither."""
    _quokka(clone)
    ext, d = _ext(tmp_path)
    _next_sheet_setup(clone, d)
    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "20")
    _mark(path, drop=("removed_by_rule",))
    rows, _ = _gate(d, clone)
    assert {r["dish_id"] for r in rows} & set(REMOVAL) == set()

    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "20")

    def blank(rs):
        for r in rs:
            if r["dish_id"] == REMOVAL[0]:
                r["removed_by_rule"] = ""
    _mark(path, edit=blank)
    rows, _ = _gate(d, clone)
    assert REMOVAL[0] not in {r["dish_id"] for r in rows}
    assert REMOVAL[1] in {r["dish_id"] for r in _owner_rows(rows)}, "a row that showed the current text approves"


def test_review_ok_from_before_the_removal_approves_nothing(clone, tmp_path):
    """AC-11-77 [safety]: the owner said `ok` on a dish's hash before the rule's exception existed (her review file
    has no `removed_by_rule` column); the exception adds nothing, so the hash is unchanged, but the dish is now a
    removal dish: the `ok` approves nothing and the dish goes onto the next sheet as `removed_add`."""
    cd = _cd()
    h = _hashes(clone)
    d = tmp_path / cd.DRAFT_DIR
    _write_review(d, [{"dish_id": REMOVAL[1], "draft_sha256": h[REMOVAL[1]], "verdict": "ok"}])
    _quokka(clone)
    assert _hashes(clone)[REMOVAL[1]] == h[REMOVAL[1]]
    rows, _ = _gate(d, clone)
    assert REMOVAL[1] not in {r["dish_id"] for r in rows}
    nxt = _sheet_by_id(Path(cd.write_sheet(clone, d, seed=SEED + 1, max_rows=20)))
    assert REMOVAL[1] in nxt and "removed_add" in _groups(nxt[REMOVAL[1]])


def test_gate_without_a_database_knows_the_removal_dishes_from_drafts_csv(clone, tmp_path, capsys):
    """AC-11-104 (a), (b), (e) (rewritten for #420; before: AC-11-77 decided the removal dishes from drafts.csv's
    `removed_by_rule`): the gate without a database decides nothing from drafts.csv, so a marked sheet with a removal
    dish (an `ok` on a row without the column) gives no approval row of either kind and status
    `database_required`."""
    _quokka(clone)
    ext, d = _ext(tmp_path)
    _next_sheet_setup(clone, d)
    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "20")
    _mark(path, drop=("removed_by_rule",))
    rows, step = _cd().gate(d)
    assert rows == [], f"approval rows without the database state: {sorted(r['dish_id'] for r in rows)}"
    assert step.notes.get("status") == "database_required", step.notes


def test_loaded_approval_of_a_removal_dish_keeps_switching_it(clone, tmp_path, capsys):
    """AC-11-77: an approval row already loaded (before #335) for a dish that is a removal dish now keeps switching
    it while its label_version and draft_sha256 match; no load changes the row, and the dish is not on the next
    sheet."""
    _quokka(clone)
    dish = REMOVAL[2]
    lv, h = _rows(clone, "select label_version, draft_sha256 from intermediate.int_composition_draft "
                         "where dish_id = %s", (dish,))[0]
    ext, d = _ext(tmp_path)
    # AC-11-68: the approval's review id is expected in the draft folder, so the owner review file it came from (an
    # `ok` on this dish, written before #335 without the removed_by_rule column) stays there under its own name.
    old = _write_review(tmp_path / "old_review", [{"dish_id": dish, "draft_sha256": h, "verdict": "ok"}])
    review = d / REVIEW_FILE.replace("2026-12-27", "2026-12-20")
    review.write_bytes(old.read_bytes())
    review_id = _sha(review)
    with psycopg.connect(clone, autocommit=True) as c:
        c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, sheet_sha256, "
                  "approved_at, approval_kind, review_id) values (%s, %s, %s, %s, now(), 'owner_review', %s)",
                  (dish, lv, h, review_id, review_id))
    q = "select * from raw.composition_draft_approvals where dish_id = %s"
    before = _rows(clone, q, (dish,))
    load(clone, STAGING_FIXTURES)
    _rebuild_and_publish(clone)
    assert _rows(clone, q, (dish,)) == before
    assert _sources(clone)[dish] == "catalog"
    _next_sheet_setup(clone, d)
    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "40")
    assert dish not in _sheet_by_id(path)


def test_waiting_flagged_dishes_fill_slots_only_after_every_removal_dish(clone, tmp_path, capsys):
    """AC-11-77 Sheet size: waiting `flagged` dishes get a slot only after every waiting removal dish has one; then
    in the capped order (#373; before: ascending dish_id). 4 commons + 10 sample + 9 removal = 23: at 23 rows no
    flagged row, at 24 rows exactly the first flagged dish of the capped order for one slot (no famous dish for fewer
    than 5 slots: a CN dish first, then another Asian one, then the rest, each by dish_id); on the sheet, removal
    rows, then flagged rows, then the rest."""
    cd = _cd()
    _quokka(clone)
    ext, d = _ext(tmp_path)
    _next_sheet_setup(clone, d)
    st = cd.state_from_db(clone)
    waiting_flagged = sorted(i for i in st.flagged if not st.by_id[i]["is_common"])
    assert waiting_flagged, "the scenario needs flagged pending dishes"
    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "23")
    rows = sc.split_sheet(path)[2]
    assert [r["dish_id"] for r in rows if "removed_add" in _groups(r)] == list(REMOVAL)
    assert [r["dish_id"] for r in rows if "flagged" in _groups(r)] == []
    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "24")
    rows = sc.split_sheet(path)[2]
    assert len(rows) == 24
    assert [r["dish_id"] for r in rows if "flagged" in _groups(r)] == _capped_order(st, waiting_flagged, 1)
    order = [0 if "removed_add" in _groups(r) else 1 if "flagged" in _groups(r) else 2 for r in rows]
    assert order == sorted(order), order


def test_commons_and_sample_over_the_cap_keep_all_and_carry_no_capped_row(clone, tmp_path, capsys):
    """AC-11-77 Sheet size: when the commons and the sample alone exceed N, the sheet keeps them all (never cut) and
    carries no `removed_add` or `flagged` row; the command says the capped groups got no slot."""
    _quokka(clone)
    ext, d = _ext(tmp_path)
    _next_sheet_setup(clone, d)
    path, out = _sheet_cli(clone, ext, capsys, "--max-rows", "5")
    rows = sc.split_sheet(path)[2]
    assert sum("common" in _groups(r) for r in rows) == 4
    assert sum("sample" in _groups(r) for r in rows) == 10
    assert len(rows) == 14
    assert [r for r in rows if _groups(r) & {"removed_add", "flagged"}] == []
    assert "slot" in out.lower(), out


def test_status_prints_waiting_and_left_off_counts(clone, tmp_path, capsys):
    """AC-11-77 Waiting count: `composition_draft status` prints the removal dishes waiting (9) and how many are not
    on the current sheet (3), and the flagged dishes waiting and how many are not on it (all of them here)."""
    cd = _cd()
    _quokka(clone)
    ext, d = _ext(tmp_path)
    _next_sheet_setup(clone, d)
    _sheet_cli(clone, ext, capsys, "--max-rows", "20")
    st = cd.state_from_db(clone)
    n_flagged = sum(1 for i in st.flagged if not st.by_id[i]["is_common"])
    out = _status_cli(clone, ext, capsys)
    assert _line_with(out, ("removal", "waiting"), 9), out
    assert _line_with(out, ("removal", "not on"), 3), out
    assert _line_with(out, ("flagged", "waiting"), n_flagged), out
    assert _line_with(out, ("flagged", "not on"), n_flagged), out


def test_status_prints_a_zero_waiting_count(clone, tmp_path, capsys):
    """AC-11-77 Waiting count: with no removal dish, `status` prints the removal count 0, not nothing."""
    ext, _ = _ext(tmp_path)
    _sheet_cli(clone, ext, capsys)
    out = _status_cli(clone, ext, capsys)
    assert _line_with(out, ("removal", "waiting"), 0), out
    assert _line_with(out, ("removal", "not on"), 0), out


@pytest.mark.parametrize("with_removals", [True, False])
def test_run_report_prints_waiting_and_left_off_counts(clone, tmp_path, capsys, monkeypatch, with_removals):
    """AC-11-77 Waiting count, AC-11-56 Report: the run report written with a database (`flavor-pipeline all`)
    prints the removal and flagged dishes waiting and how many of them are not on the current sheet; 9 and 3 with
    the removal rule and a 20-row sheet, 0 and 0 without it."""
    from test_composition_draft_gate import _all_with_real_publish

    cd = _cd()
    if with_removals:
        _quokka(clone)
    ext, d = _ext(tmp_path)
    _next_sheet_setup(clone, d)
    _sheet_cli(clone, ext, capsys, "--max-rows", "20")
    st = cd.state_from_db(clone)
    n_flagged = sum(1 for i in st.flagged if not st.by_id[i]["is_common"])
    md = _all_with_real_publish(clone, tmp_path / "staging", ext, monkeypatch)
    waiting, left = (9, 3) if with_removals else (0, 0)
    assert _line_with(md, ("removal", "waiting"), waiting), md
    assert _line_with(md, ("removal", "not on"), left), md
    assert _line_with(md, ("flagged", "waiting"), n_flagged), md


def test_flagged_removal_dish_takes_one_row_and_counts_once_with_sorted_entries(clone, tmp_path, capsys):
    """AC-11-77 Sheet size, Waiting count; AC-11-76 entries sorted: a pending dish that is both flagged and a removal
    dish takes exactly one sheet row, first, whose `picked_as` names `removed_add` (and `flagged`); the waiting counts
    count it once, as a removal dish (coordinator reading 2026-12-29). Its two removals are listed sorted by
    ingredient then rule, separated by `; `, whatever order the rules were inserted in."""
    cd = _cd()
    st0 = cd.state_from_db(clone)
    assert BOTH in st0.flagged, "the scenario needs the dish to be flagged"
    _put_rule(clone, "numbat chutney", ["numbat seed"], ["mild numbat chutney"])
    _put_rule(clone, "chutney", ["chutney oil"], ["mild numbat chutney"])
    ext, d = _ext(tmp_path)
    _next_sheet_setup(clone, d)
    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "20")
    rows = sc.split_sheet(path)[2]
    mine = [r for r in rows if r["dish_id"] == BOTH]
    assert len(mine) == 1, mine
    assert rows[0]["dish_id"] == BOTH
    assert {"removed_add", "flagged"} <= _groups(mine[0])
    assert mine[0]["removed_by_rule"] == (
        'chutney oil (exception "mild numbat chutney" of item rule "chutney"); '
        'numbat seed (exception "mild numbat chutney" of item rule "numbat chutney")')
    n_flagged = sum(1 for i in st0.flagged if not st0.by_id[i]["is_common"])
    out = _status_cli(clone, ext, capsys)
    assert _line_with(out, ("removal", "waiting"), 1), out
    assert _line_with(out, ("flagged", "waiting"), n_flagged - 1), out


def test_status_counts_a_removal_dish_marked_ok_on_the_current_sheet_as_not_waiting(clone, tmp_path, capsys,
                                                                                    monkeypatch):
    """#388 (AC-11-77 Waiting count, "without a matching approval"): `status` counts waiting dishes with the same
    inputs as the run report, the marked current sheet included as a review. A 20-row sheet holds the 6 lowest of the
    9 removal dishes; every row marked `ok` on its current text. Before any load, `status` counts only the 3 left off
    as waiting (all 3 not on the sheet), the same as the run report of the `flavor-pipeline all` run that follows."""
    from test_composition_draft_gate import _all_with_real_publish

    _quokka(clone)
    ext, d = _ext(tmp_path)
    _next_sheet_setup(clone, d)
    path, _ = _sheet_cli(clone, ext, capsys, "--max-rows", "20")
    on_sheet = {r["dish_id"] for r in sc.split_sheet(path)[2]}
    assert set(REMOVAL[:6]) <= on_sheet and not set(REMOVAL[6:]) & on_sheet
    before = _status_cli(clone, ext, capsys)
    assert _removal_counts(before) == [9, 3], before  # unmarked: all 9 wait, 3 of them not on the sheet
    _mark(path)
    out = _status_cli(clone, ext, capsys)
    assert _removal_counts(out) == [3, 3], out
    md = _all_with_real_publish(clone, tmp_path / "staging", ext, monkeypatch)
    assert _removal_counts(md) == [3, 3], md


def _removal_counts(text: str) -> list[int]:
    """The numbers on the one line naming removal dishes waiting (waiting, then not on the current sheet)."""
    lines = [ln for ln in text.splitlines() if "removal" in ln.lower() and "waiting" in ln.lower()]
    assert len(lines) == 1, text
    return [int(n.replace(",", "")) for n in re.findall(r"(?<![\w.])\d[\d,]*(?![\w.])", lines[0])]


# ------------------------------------------------------------------------------- #384: refused review files (AC-11-83)
#
# Interfaces assumed (named by AC-11-83): gate status `review_file_refused`; per refused file in
# `notes["review_files"][name]`: `status` "refused", `reason`, `review_id`, `wrong_blocking`, `unscannable`; an
# accepted file's `blocked_by_wrong` count; the messages of AC-11-83 Messages. The git refusals are simulated per file
# by replacing `composition_draft._git_would_track` (the one place the gate asks git), so the other files stay
# accepted.

R83_A = "spot_check_composition_owner_reviewed_2026-12-29a.csv"  # the refused file
R83_B = "spot_check_composition_owner_reviewed_2026-12-29b.csv"  # an accepted file
R83_HEADER = ("dish_id", "draft_sha256", "verdict", "note")
R83_STATUS = "review_file_refused"
# AC-11-83 Messages (rewritten 2026-12-29, #390): one fix line for a scannable refused file, another for an
# unscannable one; the old line "fix this file, don't delete it; its wrong rows block dishes only while it stays
# here" is gone
R83_FIX_MSG = "fix this file; its wrong rows are recorded and keep blocking (AC-11-88)"
R83_FIX_MSG_UNSCANNABLE = "fix this file, don't delete it: it cannot be scanned, so nothing from it is recorded"
R83_OLD_FIX_MSG = "its wrong rows block dishes only while it stays here"
R83_UNSCANNABLE_MSG = "cannot be scanned: no approval written this run"
R83_SCANNABLE = ("unmarked_row", "capital_ok", "capital_wrong", "duplicate_dish_id", "bad_hash", "missing_note_column",
                 "git_would_track", "no_git")
R83_UNSCANNABLE = ("not_utf8", "no_verdict_column", "no_dish_id_column", "wrong_with_blank_dish_id")


def _r83(d: Path, name: str, rows: list[dict], header: tuple[str, ...] = R83_HEADER, tail: bytes = b"") -> Path:
    """A review file with a `#` comment line; rows are dicts over `header` (missing cells blank); `tail` appends raw
    bytes (e.g. a Latin-1 row)."""
    d.mkdir(parents=True, exist_ok=True)
    buf = io.StringIO()
    buf.write("# Owner review (invented test file, #384).\n")
    w = csv.DictWriter(buf, fieldnames=list(header), extrasaction="ignore", restval="", lineterminator="\n")
    w.writeheader()
    w.writerows(rows)
    p = d / name
    p.write_bytes(buf.getvalue().encode("utf-8") + tail)
    return p


def _row83(dish_id: str, h: str, verdict: str) -> dict:
    return {"dish_id": dish_id, "draft_sha256": h, "verdict": verdict, "note": ""}


def _refused83(d: Path, case: str, monkeypatch, extra: list[dict] = (), x: str = "X-39/ref") -> Path:
    """Writes R83_A refused for `case` (one defect on dish `x`, AC-11-56 Owner review refusal reasons) plus the rows
    `extra`; returns its path."""
    extra = list(extra)
    ok_x = _row83(x, PD_OLD, "ok")
    if case == "unmarked_row":
        return _r83(d, R83_A, [*extra, _row83(x, PD_OLD, "")])
    if case == "capital_ok":
        return _r83(d, R83_A, [*extra, _row83(x, PD_OLD, "OK")])
    if case == "capital_wrong":
        return _r83(d, R83_A, [*extra, _row83(x, PD_OLD, "Wrong")])
    if case == "duplicate_dish_id":
        return _r83(d, R83_A, [*extra, ok_x, dict(ok_x)])
    if case == "bad_hash":
        return _r83(d, R83_A, [*extra, _row83(x, PD_OLD[:-2] + "zz", "ok")])
    if case == "missing_note_column":
        return _r83(d, R83_A, [*extra, ok_x], header=("dish_id", "draft_sha256", "verdict"))
    if case in ("git_would_track", "no_git"):
        p = _r83(d, R83_A, [*extra, ok_x])
        orig = _cd()._git_would_track

        def fake(path, _orig=orig, _case=case):
            if Path(path).name == R83_A:
                if _case == "no_git":
                    raise OSError("git: not found")
                return True
            return _orig(path)

        monkeypatch.setattr(_cd(), "_git_would_track", fake)
        return p
    if case == "not_utf8":
        return _r83(d, R83_A, [*extra, ok_x], tail=f"{x[:-4]}9/ref,{PD_OLD},ok,".encode() + b"caf\xe9\n")
    if case == "no_verdict_column":
        return _r83(d, R83_A, [*extra, ok_x], header=("dish_id", "draft_sha256", "note"))
    if case == "no_dish_id_column":
        return _r83(d, R83_A, [*extra, ok_x], header=("draft_sha256", "verdict", "note"))
    if case == "wrong_with_blank_dish_id":
        return _r83(d, R83_A, [*extra, ok_x, _row83("", PD_OLD, "wrong")])
    raise AssertionError(case)


def _gate83(monkeypatch, d: Path, st):
    """The gate without a database server: the pending drafts injected (as test_composition_draft_per_dish.py)."""
    cd = _cd()
    monkeypatch.setattr(cd, "state_from_db", lambda url: st)
    return cd.gate_with_verdicts(d, database_url=PD_URL)


def _passing83(d: Path, ids: list[str]) -> Path:
    """A current sheet of 10 `sample` rows marked `ok` on unchanged hashes and its drafts.csv: it passes the
    sheet-wide pass when no file is refused."""
    return _pd_sheet(d, [(i, _cd().GROUP_SAMPLE, PD_OLD, "ok") for i in ids[:10]], {i: PD_OLD for i in ids})


def _owner83(rows) -> dict[str, set[str]]:
    out: dict[str, set[str]] = {}
    for r in _owner_rows(rows):
        out.setdefault(r["dish_id"], set()).add(r["review_id"])
    return out


@pytest.mark.parametrize("case", [*R83_SCANNABLE, *R83_UNSCANNABLE])
def test_384_any_refused_review_file_stops_the_sheet_wide_pass(monkeypatch, tmp_path, case):
    """AC-11-83 Refused file, No sheet-wide approval [safety]: for every refusal reason of AC-11-56 Owner review, a
    refused review file next to a current sheet that passes on its own means no `sheet` approval row in that run, and
    the gate's status is `review_file_refused`."""
    ids = _pd_ids()
    d = tmp_path / "control" / _cd().DRAFT_DIR
    _passing83(d, ids)
    st = _pd_state([_pd_dish(i) for i in ids])
    control, _, cstep = _gate83(monkeypatch, d, st)
    assert _sheet_rows(control), f"control: the sheet must pass on its own ({cstep.notes})"
    d = tmp_path / case / _cd().DRAFT_DIR
    _passing83(d, ids)
    _refused83(d, case, monkeypatch)
    rows, _, step = _gate83(monkeypatch, d, st)
    assert step.notes["review_files"][R83_A]["status"] == "refused", step.notes
    assert _sheet_rows(rows) == [], f"{case}: a refused review file must stop every sheet-wide approval"
    assert step.notes.get("status") == R83_STATUS, step.notes


def test_384_refused_file_stops_the_sheet_wide_pass_and_unseen_dishes_stay_pending(clone, tmp_path):
    """AC-11-83 No sheet-wide approval [safety] (Tests 1): a review file refused for one unmarked row, next to a
    current sheet fully marked `ok` that would pass: no `sheet` approval row, status `review_file_refused`, and an
    unflagged pending dish not on the sheet stays `relabel_pending` after `dbt build`."""
    cd = _cd()
    d = tmp_path / cd.DRAFT_DIR
    path = Path(cd.write_sheet(clone, d, seed=SEED))
    sc.write_marked(path)
    control, _ = _gate(d, clone)
    unseen = sorted(r["dish_id"] for r in _sheet_rows(control))
    assert unseen, "control: the marked sheet must pass on its own"
    x = sorted(set(_hashes(clone)) - set(unseen) - set(_sheet_by_id(path)))[0]
    _write_review(d, [{"dish_id": x, "draft_sha256": _hashes(clone)[x], "verdict": ""}])
    rows, verdicts, step = _cd().gate_with_verdicts(d, database_url=clone)
    assert _sheet_rows(rows) == [], "a refused review file must stop the sheet-wide pass"
    assert step.notes.get("status") == R83_STATUS, step.notes
    _load_approvals(clone, rows, tmp_path / "stg", verdicts=verdicts)
    _rebuild_and_publish(clone)
    src = _sources(clone)
    assert src[unseen[0]] == "relabel_pending", "an unflagged dish the owner did not see switched"


def _review_named(d: Path, name: str, rows: list[dict]) -> Path:
    p = _write_review(d, rows)
    return p.rename(d / name) if p.name != name else p


def test_384_wrong_in_a_refused_file_blocks_an_ok_in_an_accepted_file(clone, tmp_path):
    """AC-11-83 Wrong rows still block, Other files [safety] (Tests 2, the #384 case): dish D marked `wrong` at its
    current hash in a file refused for another row's `Wrong`, and `ok` at the same hash in an accepted review file: no
    approval row for D, the accepted file counts it `blocked_by_wrong`, and D stays `relabel_pending`."""
    cd = _cd()
    h = _hashes(clone)
    other = "T-P011/ref"
    d = tmp_path / cd.DRAFT_DIR
    _review_named(d, R83_A, [{"dish_id": UNTOUCHED, "draft_sha256": h[UNTOUCHED], "verdict": "wrong"},
                             {"dish_id": other, "draft_sha256": h[other], "verdict": "Wrong"}])
    _review_named(d, R83_B, [{"dish_id": UNTOUCHED, "draft_sha256": h[UNTOUCHED], "verdict": "ok"}])
    rows, verdicts, step = cd.gate_with_verdicts(d, database_url=clone)
    files = step.notes["review_files"]
    assert files[R83_A]["status"] == "refused", files
    assert UNTOUCHED not in {r["dish_id"] for r in rows}, "a `wrong` in a refused file must block the accepted ok"
    assert files[R83_B]["blocked_by_wrong"] == 1 and files[R83_B]["approved"] == 0, files
    _load_approvals(clone, rows, tmp_path / "stg", verdicts=verdicts)
    _rebuild_and_publish(clone)
    assert _sources(clone)[UNTOUCHED] == "relabel_pending"


@pytest.mark.parametrize("cell,blocks", [("wrong", True), ("Wrong", True), ("WRONG", True), (" wrong ", True),
                                         ("wrong?", False)])
def test_384_wrong_cell_case_and_spaces_block_but_wrong_question_mark_does_not(monkeypatch, tmp_path, cell, blocks):
    """AC-11-83 Wrong rows still block [safety] (Tests 3): in a refused file a verdict cell that trims and lower-cases
    to exactly `wrong` blocks the accepted file's `ok` on that dish and hash (counted `blocked_by_wrong`); `wrong?`
    does not. The refused file's own rows never approve; another dish's `ok` in the accepted file still approves."""
    ids = _pd_ids()
    dd, e = ids[20], ids[21]
    d = tmp_path / _cd().DRAFT_DIR
    _r83(d, R83_A, [_row83(dd, PD_OLD, cell), _row83(ids[22], PD_OLD, "ok"), _row83(ids[39], PD_OLD, "")])
    b = _r83(d, R83_B, [_row83(dd, PD_OLD, "ok"), _row83(e, PD_OLD, "ok")])
    rows, _, step = _gate83(monkeypatch, d, _pd_state([_pd_dish(i) for i in ids]))
    own = _owner83(rows)
    assert step.notes["review_files"][R83_A]["status"] == "refused", step.notes
    assert own.get(e) == {_sha(b)}, own
    assert ids[22] not in own, "a row of a refused file never approves"
    if blocks:
        assert dd not in own, f"verdict cell {cell!r} must block"
        assert step.notes["review_files"][R83_B]["blocked_by_wrong"] == 1, step.notes
    else:
        assert own.get(dd) == {_sha(b)}, f"verdict cell {cell!r} must not block"


@pytest.mark.parametrize("cell", ["", "zz" * 32, "PD_OLD[:63]", "not-a-hash", "<no column>"])
def test_384_wrong_row_with_a_bad_hash_blocks_the_dish_at_every_hash(monkeypatch, tmp_path, cell):
    """AC-11-83 Wrong rows still block (b) [safety] (Tests 4): a `wrong` row in a refused file whose hash cell is
    blank or malformed (or a file without the draft_sha256 column) blocks the dish at every hash: an accepted `ok` on
    the dish's current hash, which the `wrong` row never named, approves nothing."""
    ids = _pd_ids()
    dd, e = ids[20], ids[21]
    d = tmp_path / _cd().DRAFT_DIR
    if cell == "<no column>":
        _r83(d, R83_A, [_row83(dd, "", "wrong")], header=("dish_id", "verdict", "note"))
    else:
        _r83(d, R83_A, [_row83(dd, PD_OLD[:63] if cell == "PD_OLD[:63]" else cell, "wrong")])
    b = _r83(d, R83_B, [_row83(dd, PD_NEW, "ok"), _row83(e, PD_OLD, "ok")])
    current = [_pd_dish(i, PD_NEW if i == dd else PD_OLD) for i in ids]
    rows, _, step = _gate83(monkeypatch, d, _pd_state(current))
    assert step.notes["review_files"][R83_A]["status"] == "refused", step.notes
    own = _owner83(rows)
    assert dd not in {r["dish_id"] for r in rows}, f"hash cell {cell!r}: the dish must be blocked at every hash"
    assert own.get(e) == {_sha(b)}, own


def test_384_wrong_row_with_a_64_hex_hash_blocks_only_that_hash(monkeypatch, tmp_path):
    """AC-11-83 Wrong rows still block (a) [safety]: a hash cell that trims and lower-cases to 64 hex (here upper-case,
    which refuses the file) blocks that (dish, hash) only: the accepted `ok` on that hash approves nothing, an accepted
    `ok` on another current hash of another dish the refused file marked `wrong` at an old hash still approves."""
    ids = _pd_ids()
    same, moved = ids[20], ids[21]
    d = tmp_path / _cd().DRAFT_DIR
    _r83(d, R83_A, [_row83(same, " " + PD_OLD.upper() + " ", "wrong"), _row83(moved, PD_OLD.upper(), "wrong")])
    b = _r83(d, R83_B, [_row83(same, PD_OLD, "ok"), _row83(moved, PD_NEW, "ok")])
    current = [_pd_dish(i, PD_NEW if i == moved else PD_OLD) for i in ids]
    rows, _, step = _gate83(monkeypatch, d, _pd_state(current))
    assert step.notes["review_files"][R83_A]["status"] == "refused", step.notes
    own = _owner83(rows)
    assert same not in own, "the `wrong` at the current hash must block"
    assert own.get(moved) == {_sha(b)}, "a `wrong` at an old valid hash blocks only that hash"


@pytest.mark.parametrize("case", R83_UNSCANNABLE)
def test_384_unscannable_refused_file_stops_every_approval(monkeypatch, tmp_path, case):
    """AC-11-83 Cannot scan [safety] (Tests 5): a refused file that is not UTF-8, lacks the `verdict` or `dish_id`
    column, or has a `wrong` row with a blank dish_id, next to an accepted file with an `ok` row and a marked sheet:
    zero approval rows of either kind; its gate notes say `unscannable`."""
    ids = _pd_ids()
    d = tmp_path / _cd().DRAFT_DIR
    _passing83(d, ids)
    b = _r83(d, R83_B, [_row83(ids[25], PD_OLD, "ok")])
    st = _pd_state([_pd_dish(i) for i in ids])
    control, _, _ = _gate83(monkeypatch, d, st)
    assert _owner83(control).get(ids[25]) == {_sha(b)}, "control: the accepted ok approves on its own"
    _refused83(d, case, monkeypatch)
    rows, _, step = _gate83(monkeypatch, d, st)
    assert rows == [], f"{case}: an unscannable refused file must stop every approval ({len(rows)} rows)"
    per = step.notes["review_files"][R83_A]
    assert per["status"] == "refused" and per.get("unscannable") is True, per


@pytest.mark.parametrize("case", R83_SCANNABLE)
def test_384_accepted_file_ok_still_approves_next_to_a_scannable_refused_file(monkeypatch, tmp_path, case):
    """AC-11-83 Other files (Tests 6): a scannable refused file next to an accepted file with an `ok` for a dish E the
    refused file does not mark `wrong`: E gets its `owner_review` row under the accepted file's review id; the refused
    file's own `ok` row approves nothing; its notes say it is scannable."""
    ids = _pd_ids()
    e, f = ids[25], ids[26]
    d = tmp_path / _cd().DRAFT_DIR
    b = _r83(d, R83_B, [_row83(e, PD_OLD, "ok")])
    _refused83(d, case, monkeypatch, extra=[_row83(f, PD_OLD, "ok")])
    rows, _, step = _gate83(monkeypatch, d, _pd_state([_pd_dish(i) for i in ids]))
    own = _owner83(rows)
    assert own.get(e) == {_sha(b)}, own
    assert f not in own and "X-39/ref" not in own, "a row of a refused file never approves"
    per = step.notes["review_files"][R83_A]
    assert per["status"] == "refused" and per.get("unscannable") is False, per


def test_384_refused_rows_are_not_recorded_and_a_fixed_file_is(clone, tmp_path):
    """AC-11-83 Not recorded [safety] (Tests 7): no row of a refused file is in the staged verdict rows or, after
    `load`, in raw.composition_owner_reviews, and the run writes no `sheet` row; after the owner fixes the file, the
    gate accepts it, its verdict rows (the `wrong` on dd too) are recorded under its new review id, the status is no
    longer `review_file_refused`, and dd gets no approval. (Here the old sheet cannot pass after the fix: the fixed
    file's `wrong` on dd makes a required `wrong_fixed` row the old sheet lacks, AC-11-56 Next sheet (3), AC-11-77; the
    pass's return once no file is refused is shown by the control of
    test_384_any_refused_review_file_stops_the_sheet_wide_pass.)"""
    cd = _cd()
    d = tmp_path / cd.DRAFT_DIR
    path = Path(cd.write_sheet(clone, d, seed=SEED))
    sc.write_marked(path)
    control, _ = _gate(d, clone)
    unseen = sorted(r["dish_id"] for r in _sheet_rows(control))
    assert len(unseen) >= 2, "control: the marked sheet must pass on its own"
    h = _hashes(clone)
    dd, f = unseen[0], unseen[1]
    x = sorted(set(h) - set(unseen) - set(_sheet_by_id(path)))[0]
    rows_ = [{"dish_id": dd, "draft_sha256": h[dd], "verdict": "wrong"},
             {"dish_id": f, "draft_sha256": h[f], "verdict": "ok"},
             {"dish_id": x, "draft_sha256": h[x], "verdict": ""}]
    a = _review_named(d, R83_A, rows_)
    refused_id = _sha(a)
    rows, verdicts, step = cd.gate_with_verdicts(d, database_url=clone)
    assert step.notes["review_files"][R83_A]["status"] == "refused", step.notes
    assert not [v for v in verdicts if v["review_id"] == refused_id or v["review_file"] == R83_A], verdicts
    assert _sheet_rows(rows) == [], "the refused file must stop the sheet-wide pass"
    assert dd not in {r["dish_id"] for r in rows}
    _load_approvals(clone, rows, tmp_path / "stg1", verdicts=verdicts)
    q = "select dish_id from raw.composition_owner_reviews where review_id = %s or review_file = %s"
    assert _rows(clone, q, (refused_id, R83_A)) == []
    rows_[2]["verdict"] = "ok"
    a = _review_named(d, R83_A, rows_)
    fixed_id = _sha(a)
    assert fixed_id != refused_id
    rows2, verdicts2, step2 = cd.gate_with_verdicts(d, database_url=clone)
    assert step2.notes["review_files"][R83_A]["status"] == "read", step2.notes
    assert {(v["dish_id"], v["verdict"]) for v in verdicts2 if v["review_id"] == fixed_id} == {
        (dd, "wrong"), (f, "ok"), (x, "ok")}
    assert step2.notes.get("status") != R83_STATUS, step2.notes
    assert dd not in {r["dish_id"] for r in rows2}, "dd is marked wrong at its current hash: no approval of any kind"
    _load_approvals(clone, rows2, tmp_path / "stg2", verdicts=verdicts2)
    assert {r[0] for r in _rows(clone, q, (fixed_id, R83_A))} == {dd, f, x}
    qv = "select dish_id, draft_sha256, verdict from raw.composition_owner_reviews where review_id = %s"
    assert {tuple(r) for r in _rows(clone, qv, (fixed_id,))} == {
        (dd, h[dd], "wrong"), (f, h[f], "ok"), (x, h[x], "ok")}
    assert _rows(clone, q, (refused_id, "__none__")) == [], "the refused version's rows were never recorded"


@pytest.mark.parametrize("case", ["repeated_dish_id", "marked_row_bad_hash"])
def test_384_refused_current_sheet_blocks_its_wrong_rows_and_sheet_refuses_to_overwrite_it(monkeypatch, tmp_path,
                                                                                           capsys, case):
    """AC-11-83 Refused file, Wrong rows still block, Sheet command [safety] (Tests 8): a current sheet refused for a
    repeated dish_id (or a marked row's bad hash) whose `wrong` row marks D blocks an `ok` for D in an accepted review
    file (counted `blocked_by_wrong`), writes no `sheet` row (status `review_file_refused`), and the `sheet` command
    refuses to overwrite it: exit 1, the sheet and drafts.csv unchanged."""
    cd = _cd()
    ids = _pd_ids()
    dd = ids[20]
    ext = tmp_path / "external"
    d = ext / cd.DRAFT_DIR
    srows = [(i, cd.GROUP_SAMPLE, PD_OLD, "ok") for i in ids[:10]] + [(dd, cd.GROUP_SAMPLE, PD_OLD, "wrong")]
    if case == "repeated_dish_id":
        srows.append((ids[1], cd.GROUP_SAMPLE, PD_OLD, "ok"))
    else:
        srows.append((ids[30], cd.GROUP_SAMPLE, "zz" * 32, "ok"))
    sheet = _pd_sheet(d, srows, {i: PD_OLD for i in ids})
    _r83(d, R83_B, [_row83(dd, PD_OLD, "ok")])
    st = _pd_state([_pd_dish(i) for i in ids])
    rows, verdicts, step = _gate83(monkeypatch, d, st)
    assert step.notes["review_files"][cd.SHEET_FILE]["status"] == "refused", step.notes
    assert dd not in {r["dish_id"] for r in rows}, "the refused sheet's `wrong` row must block the accepted ok"
    assert step.notes["review_files"][R83_B]["blocked_by_wrong"] == 1, step.notes
    assert _sheet_rows(rows) == [] and step.notes.get("status") == R83_STATUS, step.notes
    assert not [v for v in verdicts if v["review_file"] == cd.SHEET_FILE], "a refused sheet records nothing"
    before = sheet.read_bytes(), (d / cd.DRAFTS_FILE).read_bytes()
    capsys.readouterr()
    code = cd.main(["sheet", "--external-dir", str(ext), "--database-url", PD_URL, "--seed", str(SEED + 9)])
    out = capsys.readouterr()
    assert code == 1, f"`sheet` must refuse to overwrite a refused current sheet (exit {code})"
    assert (sheet.read_bytes(), (d / cd.DRAFTS_FILE).read_bytes()) == before
    assert "refus" in (out.out + out.err).lower(), out


def test_384_sheet_command_refuses_on_a_refused_review_file_with_exit_1(monkeypatch, tmp_path, capsys):
    """AC-11-83 Sheet command: given a refused review file (REVIEW_GLOB), `sheet` writes neither file, prints the
    reason and exits 1 (no traceback)."""
    cd = _cd()
    ids = _pd_ids()
    ext = tmp_path / "external"
    d = ext / cd.DRAFT_DIR
    _refused83(d, "unmarked_row", monkeypatch)
    monkeypatch.setattr(cd, "state_from_db", lambda url: _pd_state([_pd_dish(i) for i in ids]))
    capsys.readouterr()
    code = cd.main(["sheet", "--external-dir", str(ext), "--database-url", PD_URL, "--seed", str(SEED + 9)])
    out = capsys.readouterr()
    assert code == 1
    assert not (d / cd.SHEET_FILE).exists() and not (d / cd.DRAFTS_FILE).exists()
    assert R83_A in out.out + out.err and "refus" in (out.out + out.err).lower(), out


def _msg_setup(monkeypatch, tmp_path, case: str) -> tuple[Path, Path, list[str]]:
    """External dir with the stage fixtures, a passing sheet, an accepted file B (`ok` for ids[25]) and the refused
    file A: `scannable` = refused for an unmarked row, with three blocking `wrong` rows (`wrong`, `Wrong`, ` WRONG `);
    `not_utf8` = cannot be scanned."""
    from test_composition_owner_reviews import _ext as _stage_ext

    cd = _cd()
    ids = _pd_ids()
    ext = _stage_ext(tmp_path)
    d = ext / cd.DRAFT_DIR
    _passing83(d, ids)
    _r83(d, R83_B, [_row83(ids[25], PD_OLD, "ok")])
    if case == "scannable":
        _r83(d, R83_A, [_row83(ids[20], PD_OLD, "wrong"), _row83(ids[21], PD_OLD, "Wrong"),
                        _row83(ids[22], PD_OLD, " WRONG "), _row83(ids[23], PD_OLD, "")])
    else:
        _refused83(d, "not_utf8", monkeypatch)
    monkeypatch.setattr(cd, "state_from_db", lambda url: _pd_state([_pd_dish(i) for i in ids]))
    return ext, d, ids


def _assert_messages(text: str, case: str) -> None:
    lines = text.splitlines()
    mine = [ln for ln in lines if R83_A in ln]
    assert mine, f"no line names the refused file:\n{text}"
    if case == "scannable":
        assert any(re.search(r"\b3\b", ln.replace(R83_A, "")) and "wrong" in ln.lower() for ln in mine), (
            f"no line gives the refused file's 3 blocking wrong rows:\n{text}")
    else:
        assert any(R83_UNSCANNABLE_MSG in ln for ln in mine), f"no 'cannot be scanned' line:\n{text}"
    assert any("refus" in ln.lower() for ln in mine), f"no reason on the refused file's line:\n{text}"
    want, other = ((R83_FIX_MSG, R83_FIX_MSG_UNSCANNABLE) if case == "scannable"
                   else (R83_FIX_MSG_UNSCANNABLE, R83_FIX_MSG))
    assert want in text, f"missing: {want!r}\n{text}"
    assert other not in text, f"the other file kind's fix line is printed: {other!r}\n{text}"
    assert R83_OLD_FIX_MSG not in text, f"the old fix line is still printed\n{text}"
    assert any("sheet-wide" in ln.lower() and "did not run" in ln.lower() for ln in lines), (
        f"no line that the sheet-wide pass did not run:\n{text}")


@pytest.mark.parametrize("case", ["scannable", "not_utf8"])
def test_384_stage_prints_each_refused_file_and_keeps_its_exit_code(monkeypatch, tmp_path, capsys, case):
    """AC-11-83 Messages (Tests 9): `flavor-pipeline stage` (the code path `run` and `all` share) prints, per refused
    file, its name, the reason and the number of blocking `wrong` rows (or "cannot be scanned: no approval written this
    run"), the fix line for its kind (scannable or not, rewritten for #390), and one line that the sheet-wide pass
    did not run; its exit code is unchanged (0), and the accepted file's per-dish approval is staged (none when
    unscannable)."""
    from flavor_pipeline import cli

    ext, _, ids = _msg_setup(monkeypatch, tmp_path, case)
    monkeypatch.setattr(cli, "_gate_database_url", lambda cfg, args: PD_URL)
    staging = tmp_path / "staging"
    capsys.readouterr()
    code = cli.main(["stage", "--external-dir", str(ext), "--staging-dir", str(staging)])
    out = capsys.readouterr()
    _assert_messages(out.out + "\n" + out.err, case)
    assert code == 0, f"the exit code of stage is unchanged by a refused file (got {code})"
    with (staging / "composition_draft_approvals.csv").open(newline="", encoding="utf-8") as fh:
        staged = list(csv.DictReader(fh))
    assert _sheet_rows(staged) == []
    # Scannable: the accepted file B's `ok` (ids[25]) and the accepted current sheet's `ok` rows (ids[:10], none of
    # which the refused file marks `wrong`) still approve per dish (AC-11-83 Other files, AC-11-56 Owner review / Fail);
    # the dishes the refused file marks `wrong` (ids[20:23]) get nothing.
    owner = {r["dish_id"] for r in _owner_rows(staged)}
    assert owner == ({ids[25], *ids[:10]} if case == "scannable" else set())
    assert not owner & set(ids[20:24])


@pytest.mark.parametrize("case", ["scannable", "not_utf8"])
def test_384_gate_notes_hold_each_refused_file(monkeypatch, tmp_path, case):
    """AC-11-83 Messages: the run report's gate step holds, per refused file, `status` refused, `reason`,
    `review_id` (its sha256), `wrong_blocking` and `unscannable`."""
    _, d, ids = _msg_setup(monkeypatch, tmp_path, case)
    _, _, step = _gate83(monkeypatch, d, _pd_state([_pd_dish(i) for i in ids]))
    per = step.notes["review_files"][R83_A]
    assert per["status"] == "refused" and "refus" in per["reason"].lower(), per
    assert per["review_id"] == _sha(d / R83_A), per
    assert per.get("unscannable") is (case == "not_utf8"), per
    if case == "scannable":
        assert per.get("wrong_blocking") == 3, per
    else:
        assert "wrong_blocking" in per, per


@pytest.mark.parametrize("case", ["scannable", "not_utf8"])
def test_384_status_prints_each_refused_file_and_exits_1(monkeypatch, tmp_path, capsys, case):
    """AC-11-83 Messages (Tests 9): `python -m flavor_pipeline.composition_draft status` prints the same lines as the
    run (name, reason, blocking count or "cannot be scanned", the fix line, the sheet-wide line) and exits 1."""
    ext, _, _ = _msg_setup(monkeypatch, tmp_path, case)
    block_database_url(monkeypatch, tmp_path)  # #420: `status` reads DATABASE_URL and .env (AC-11-104 (1))
    capsys.readouterr()
    code = _cd().main(["status", "--external-dir", str(ext)])
    out = capsys.readouterr()
    assert code == 1
    _assert_messages(out.out + "\n" + out.err, case)


# ------------------------------------------------------------------------------- PR #392 minor findings (fu PR)
#
# (1) The gate's early returns `no_drafts` and `drafts_file_without_removed_by_rule` must still report each refused
#     file (AC-11-83 Messages) with the gate status `database_required` (AC-11-104 (b): no database here), and
#     `status` must exit 1. (2) After a refused file is fixed, the sheet-wide pass runs again on a sheet that has the
#     required `wrong_fixed` row. (3) A current sheet that is not UTF-8 is a refused file that cannot be scanned
#     (AC-11-83 Refused file, Cannot scan), not a traceback.

FU_EARLY = ("no_drafts", "drafts_file_without_removed_by_rule")


def _fu_drafts_without_removed_column(d: Path, ids: list[str]) -> None:
    """A drafts.csv written before the removed_by_rule column (#335): the gate approves nothing from it."""
    cd = _cd()
    d.mkdir(parents=True, exist_ok=True)
    cols = [c for c in cd.DRAFTS_COLUMNS if c != cd.REMOVED_COLUMN]
    with (d / cd.DRAFTS_FILE).open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols, lineterminator="\n")
        w.writeheader()
        for i in ids:
            w.writerow({"dish_id": i, "label_version": "lv", "draft_sha256": PD_OLD, "is_structure_known": "True",
                        "country_code": "CN", "country_source": "", "is_common": "False", "flagged": "False",
                        "owner_approved": "False", "required": "False"})


def _fu_early_folder(tmp_path: Path, name: str, path: str) -> Path:
    """A draft folder that reaches the gate's early return `path` without a database (no refused file yet)."""
    d = tmp_path / name / _cd().DRAFT_DIR
    d.mkdir(parents=True, exist_ok=True)
    if path == "drafts_file_without_removed_by_rule":
        _fu_drafts_without_removed_column(d, _pd_ids())
    return d


@pytest.mark.parametrize("case", ["unmarked_row", "not_utf8"])
@pytest.mark.parametrize("path", FU_EARLY)
def test_fu392_early_return_reports_each_refused_file(monkeypatch, tmp_path, path, case):
    """AC-11-83 Messages, No sheet-wide approval [safety] (#392 minor finding 1): on the gate's early returns
    (`no_drafts`: no database and no drafts.csv; `drafts_file_without_removed_by_rule`) a refused review file is still
    reported in the gate notes (`status` refused, `reason`, `review_id`, `wrong_blocking`, `unscannable`), the
    refused-file lines name it, and nothing is approved or recorded from it. The gate runs without a database, so
    with a review file in the folder its status is `database_required` (AC-11-104 (b), #420; before:
    `review_file_refused`); the controls (nothing to gate, AC-11-68) keep their early-return status."""
    cd = _cd()
    control = _fu_early_folder(tmp_path, "control", path)
    _, _, cstep = cd.gate_with_verdicts(control)
    assert cstep.notes.get("status") == path, f"control: the folder must reach the early return {path} ({cstep.notes})"
    d = _fu_early_folder(tmp_path, case, path)
    a = _refused83(d, case, monkeypatch)
    rows, verdicts, step = cd.gate_with_verdicts(d)
    assert rows == []
    assert not [v for v in verdicts if v["review_file"] == R83_A], verdicts
    per = (step.notes.get("review_files") or {}).get(R83_A)
    assert per is not None, f"{path}: the refused file is not reported in the gate notes ({step.notes})"
    assert per["status"] == "refused" and "refus" in per["reason"].lower(), per
    assert per["review_id"] == _sha(a), per
    assert per.get("unscannable") is (case == "not_utf8") and "wrong_blocking" in per, per
    assert step.notes.get("status") == "database_required", step.notes  # AC-11-104 (b)
    lines = cd.refused_file_lines(step.notes)
    assert any(R83_A in ln and "refus" in ln.lower() for ln in lines), lines
    # AC-11-83 Messages (as merged with Batch B): an unscannable file gets the "don't delete it" fix line
    fix = R83_FIX_MSG_UNSCANNABLE if case == "not_utf8" else R83_FIX_MSG
    assert any(fix in ln for ln in lines), lines


@pytest.mark.parametrize("path", FU_EARLY)
def test_fu392_status_exits_1_on_a_refused_file_at_an_early_return(monkeypatch, tmp_path, capsys, path):
    """AC-11-83 Messages (#392 minor finding 1): `python -m flavor_pipeline.composition_draft status` with no
    database, a refused review file and no drafts.csv (or one without the removed_by_rule column) prints the refused
    file's name and reason, the fix line and the sheet-wide line, and exits 1 (today it exits 0)."""
    cd = _cd()
    ext = tmp_path / "external"
    d = ext / cd.DRAFT_DIR
    d.mkdir(parents=True)
    if path == "drafts_file_without_removed_by_rule":
        _fu_drafts_without_removed_column(d, _pd_ids())
    _refused83(d, "unmarked_row", monkeypatch)
    block_database_url(monkeypatch, tmp_path)  # #420: `status` reads DATABASE_URL and .env (AC-11-104 (1))
    capsys.readouterr()
    code = cd.main(["status", "--external-dir", str(ext)])
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert code == 1, f"{path}: status must exit 1 with a refused file in the folder (got {code})\n{text}"
    assert any(R83_A in ln and "refus" in ln.lower() for ln in text.splitlines()), text
    assert R83_FIX_MSG in text, text
    assert any("sheet-wide" in ln.lower() and "did not run" in ln.lower() for ln in text.splitlines()), text


def _fu_sheet_not_utf8(sheet: Path, dish_id: str) -> None:
    """Make the current sheet not UTF-8: one Latin-1 byte in the canonical name of `dish_id`'s row."""
    raw = sheet.read_bytes()
    needle = f"Fixture {dish_id}".encode()
    assert needle in raw
    sheet.write_bytes(raw.replace(needle, needle + b" caf\xe9", 1))
    with pytest.raises(UnicodeDecodeError):
        sheet.read_bytes().decode("utf-8")


@pytest.mark.parametrize("with_db", [True, False])
def test_fu392_current_sheet_not_utf8_is_refused_and_unscannable(monkeypatch, tmp_path, with_db):
    """AC-11-83 Refused file, Cannot scan [safety] (#392 safety minor): a current sheet that is not UTF-8 does not
    crash the gate; it is a refused file that cannot be scanned: its notes say `refused` and `unscannable`, the status
    is `review_file_refused` (with the database; without it `database_required`, AC-11-104 (b)), no approval row of
    either kind is written (an accepted review file's `ok` neither), and no verdict row comes from the sheet. With
    the drafts from the database or without the database state."""
    cd = _cd()
    ids = _pd_ids()
    d = tmp_path / cd.DRAFT_DIR
    sheet = _passing83(d, ids)
    b = _r83(d, R83_B, [_row83(ids[25], PD_OLD, "ok")])
    st = _pd_state([_pd_dish(i) for i in ids])
    control, _, cstep = _gate83(monkeypatch, d, st) if with_db else cd.gate_with_verdicts(d)
    if with_db:
        assert _owner83(control).get(ids[25]) == {_sha(b)}, "control: the review file approves"
        assert _sheet_rows(control), "control: the sheet approves"
    else:
        # AC-11-104 (a), (b) (#420): without the database state the gate approves nothing, from any file.
        assert control == [], "control without the database: no approval row of either kind (AC-11-104)"
        assert cstep.notes.get("status") == "database_required", cstep.notes
    _fu_sheet_not_utf8(sheet, ids[3])
    rows, verdicts, step = _gate83(monkeypatch, d, st) if with_db else cd.gate_with_verdicts(d)
    per = (step.notes.get("review_files") or {}).get(cd.SHEET_FILE)
    assert per is not None, f"the non-UTF-8 sheet is not reported as refused ({step.notes})"
    assert per["status"] == "refused" and per.get("unscannable") is True, per
    assert per["review_id"] == _sha(sheet), per
    assert rows == [], f"an unscannable refused sheet must stop every approval ({len(rows)} rows)"
    assert step.notes.get("status") == (R83_STATUS if with_db else "database_required"), step.notes
    assert not [v for v in verdicts if v["review_file"] == cd.SHEET_FILE], "a refused sheet records nothing"


def test_fu392_stage_and_status_report_a_non_utf8_current_sheet(monkeypatch, tmp_path, capsys):
    """AC-11-83 Messages, Cannot scan (#392 safety minor): with a non-UTF-8 current sheet, `flavor-pipeline stage`
    finishes with its exit code unchanged (0), prints the sheet's name with "cannot be scanned: no approval written
    this run" and the fix line, and stages no approval row; `status` prints the same and exits 1."""
    from test_composition_owner_reviews import _ext as _stage_ext

    from flavor_pipeline import cli

    cd = _cd()
    ids = _pd_ids()
    ext = _stage_ext(tmp_path)
    d = ext / cd.DRAFT_DIR
    sheet = _passing83(d, ids)
    _r83(d, R83_B, [_row83(ids[25], PD_OLD, "ok")])
    _fu_sheet_not_utf8(sheet, ids[3])
    monkeypatch.setattr(cd, "state_from_db", lambda url: _pd_state([_pd_dish(i) for i in ids]))
    monkeypatch.setattr(cli, "_gate_database_url", lambda cfg, args: PD_URL)
    staging = tmp_path / "staging"
    capsys.readouterr()
    code = cli.main(["stage", "--external-dir", str(ext), "--staging-dir", str(staging)])
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert code == 0, f"the exit code of stage is unchanged by a refused file (got {code})\n{text[-3000:]}"
    assert any(cd.SHEET_FILE in ln and R83_UNSCANNABLE_MSG in ln for ln in text.splitlines()), text[-3000:]
    assert R83_FIX_MSG_UNSCANNABLE in text  # AC-11-83 Messages: the fix line of an unscannable file
    with (staging / "composition_draft_approvals.csv").open(newline="", encoding="utf-8") as fh:
        assert list(csv.DictReader(fh)) == []
    block_database_url(monkeypatch, tmp_path)  # #420: `status` reads DATABASE_URL and .env (AC-11-104 (1))
    capsys.readouterr()
    code = cd.main(["status", "--external-dir", str(ext)])
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert code == 1, text
    assert any(cd.SHEET_FILE in ln and R83_UNSCANNABLE_MSG in ln for ln in text.splitlines()), text


def test_fu392_after_the_fix_a_sheet_with_the_wrong_fixed_row_passes_the_sheet_wide_pass(clone, tmp_path):
    """AC-11-83 Not recorded (Tests 7, the end: "a sheet that passes writes `sheet` rows again") (#392 minor finding
    2): a refused file stops the sheet-wide pass; after the owner fixes it, the gate no longer notes `sheet_wide`, and
    once its verdicts are loaded a next sheet (which carries the fixed file's `wrong` dish dd as `wrong_fixed`, the
    required row of AC-11-56 Next sheet (3)) marked all `ok` passes the sheet-wide pass: `sheet` rows are written
    again, status `approved`, and dd (its `wrong` recorded at its current hash) still gets no approval."""
    cd = _cd()
    d = tmp_path / cd.DRAFT_DIR
    path = Path(cd.write_sheet(clone, d, seed=SEED))
    sc.write_marked(path)
    control, _ = _gate(d, clone)
    unseen = sorted(r["dish_id"] for r in _sheet_rows(control))
    assert len(unseen) >= 2, "control: the marked sheet must pass on its own"
    h = _hashes(clone)
    dd, f = unseen[0], unseen[1]
    x = sorted(set(h) - set(unseen) - set(_sheet_by_id(path)))[0]
    rows_ = [{"dish_id": dd, "draft_sha256": h[dd], "verdict": "wrong"},
             {"dish_id": f, "draft_sha256": h[f], "verdict": "ok"},
             {"dish_id": x, "draft_sha256": h[x], "verdict": ""}]
    _review_named(d, R83_A, rows_)
    rows1, verdicts1, step1 = cd.gate_with_verdicts(d, database_url=clone)
    assert step1.notes.get("status") == R83_STATUS and "sheet_wide" in step1.notes, step1.notes
    assert _sheet_rows(rows1) == []
    _load_approvals(clone, rows1, tmp_path / "stg1", verdicts=verdicts1)
    rows_[2]["verdict"] = "ok"
    _review_named(d, R83_A, rows_)
    rows2, verdicts2, step2 = cd.gate_with_verdicts(d, database_url=clone)
    assert step2.notes["review_files"][R83_A]["status"] == "read", step2.notes
    assert "sheet_wide" not in step2.notes, f"no file is refused: the sheet-wide pass must run ({step2.notes})"
    _load_approvals(clone, rows2, tmp_path / "stg2", verdicts=verdicts2)
    nxt_path = Path(cd.write_sheet(clone, d, seed=SEED + 1))
    nxt = _sheet_by_id(nxt_path)
    assert dd in nxt and "wrong_fixed" in nxt[dd]["picked_as"], "the fixed file's wrong dish is a required row"
    sc.write_marked(nxt_path)
    rows3, _, step3 = cd.gate_with_verdicts(d, database_url=clone)
    assert "sheet_wide" not in step3.notes, step3.notes
    assert step3.notes.get("status") == "approved", step3.notes
    assert _sheet_rows(rows3), "a passing sheet must write `sheet` rows again once no file is refused"
    assert dd not in {r["dish_id"] for r in rows3}, "dd is marked wrong at its current hash: no approval of any kind"


# ------------------------------------------------------------------------------- #409: the sheet's approved set
#
# AC-11-102 [safety] (AC-11-56 Next sheet, AC-11-67 Later wrong). One clone of rbase, one `sheet`, one `dbt build`.
# Two review files in the draft folder: file 1 marks each case dish `wrong` on an older hash H0, file 2 marks it `ok`
# on its current hash h1. Times: T0 < T1 < T2.
# - V_OWNER (the #409 case): an `owner_review` approval of (D, v, h1) loaded at T0, then file 1's `wrong` on H0
#   recorded in raw.composition_owner_reviews at T1. The approval is voided; file 2's `ok` is that approval and must
#   not count either.
# - V_REFUSED: the same, with the later `wrong` as a row of raw.composition_refused_wrongs (hash H0) at T1, and only
#   file 2's `ok` in the folder.
# - C_EQUAL, C_LATER (control 1): approval at T1 (equal to the `wrong`) and at T2 (later): not voided, approved.
# - C_NO_APPROVAL (control 2): file 1 `wrong` on H0 recorded at T1, file 2 `ok` on h1, no approval row loaded yet:
#   approved by the review file (AC-11-56 Owner review), unchanged.

R409_FILE1 = "spot_check_composition_owner_reviewed_2026-12-27.csv"
R409_FILE2 = "spot_check_composition_owner_reviewed_2026-12-27b.csv"
R409_T0, R409_T1, R409_T2 = "2026-12-28 12:00:00+00", "2026-12-29 12:00:00+00", "2026-12-30 12:00:00+00"
R409_H0 = "c" * 64
# plain China bulk rows of draft_scenario.py: one-row concepts, not commons, unflagged, no removal, with a country
R409_V_OWNER, R409_V_REFUSED, R409_C_EQUAL, R409_C_LATER, R409_C_NO_APPROVAL = (
    "T-P021/ref", "T-P022/ref", "T-P023/ref", "T-P024/ref", "T-P025/ref")
R409_VOIDED = (R409_V_OWNER, R409_V_REFUSED)
R409_APPROVED = (R409_C_EQUAL, R409_C_LATER, R409_C_NO_APPROVAL)
R409_APPROVED_LINE = re.compile(r"Approved by the owner review files \((\d+)\): (\d+)")


@pytest.fixture(scope="module")
def r409(rbase, tmp_path_factory):
    """Builds the AC-11-102 cases on one clone, writes the next sheet, then runs `dbt build` and publish; records the
    sheet rows, its opening lines, the gate state's groups and the sources after the build."""
    cd = _cd()
    name, url = _new_db(rbase["admin"], "r409", template=rbase["name"])
    tmp = tmp_path_factory.mktemp("r409")
    d = tmp / cd.DRAFT_DIR
    name_b = None
    try:
        st0 = cd.state_from_db(url)
        cases = (*R409_VOIDED, *R409_APPROVED)
        for i in cases:  # preconditions of the scenario, not of the rule under test
            assert i in st0.by_id, f"{i} is not a pending dish of the fixture"
            assert st0.eligible(i) and not st0.by_id[i]["is_common"], i
            assert i not in st0.flagged and i not in st0.removed, i
            assert i not in st0.owner_approved, i
        assert not st0.owner_approved, "the clone must start without loaded approvals (the count below is exact)"
        cur = {i: (st0.by_id[i]["label_version"], st0.by_id[i]["draft_sha256"]) for i in cases}
        assert all(h != R409_H0 for _, h in cur.values())
        # file 2 first: _review_named writes REVIEW_FILE (file 1's name) before renaming
        file2 = _review_named(d, R409_FILE2, [{"dish_id": i, "draft_sha256": cur[i][1], "verdict": "ok"}
                                              for i in cases])
        file1 = _review_named(d, R409_FILE1, [{"dish_id": i, "draft_sha256": R409_H0, "verdict": "wrong"}
                                              for i in (R409_V_OWNER, R409_C_EQUAL, R409_C_LATER, R409_C_NO_APPROVAL)])
        id1, id2 = _sha(file1), _sha(file2)
        with psycopg.connect(url, autocommit=True) as c:
            def verdict(dish: str, h: str, v: str, rid: str, file: str, at: str) -> None:
                c.execute("insert into raw.composition_owner_reviews (dish_id, draft_sha256, verdict, review_id, "
                          "review_file, recorded_at, source) values (%s, %s, %s, %s, %s, %s, 'composition_draft')",
                          (dish, h, v, rid, file, at))

            def approve(dish: str, at: str) -> None:
                lv, h = cur[dish]
                verdict(dish, h, "ok", id2, R409_FILE2, at)
                c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, "
                          "sheet_sha256, approved_at, approval_kind, review_id) "
                          "values (%s, %s, %s, %s, %s, 'owner_review', %s)", (dish, lv, h, id2, at, id2))

            approve(R409_V_OWNER, R409_T0)
            verdict(R409_V_OWNER, R409_H0, "wrong", id1, R409_FILE1, R409_T1)
            approve(R409_V_REFUSED, R409_T0)
            c.execute("insert into raw.composition_refused_wrongs (dish_id, marked_sha256, refused_file_sha256, "
                      "review_file, refusal_reason, recorded_at, source) values (%s, %s, %s, "
                      "'spot_check_composition_owner_reviewed_2026-12-29.csv', 'refused: test', %s, "
                      "'composition_draft')", (R409_V_REFUSED, R409_H0, "e" * 64, R409_T1))
            verdict(R409_C_EQUAL, R409_H0, "wrong", id1, R409_FILE1, R409_T1)
            approve(R409_C_EQUAL, R409_T1)
            verdict(R409_C_LATER, R409_H0, "wrong", id1, R409_FILE1, R409_T1)
            approve(R409_C_LATER, R409_T2)
            verdict(R409_C_NO_APPROVAL, R409_H0, "wrong", id1, R409_FILE1, R409_T1)
        st = cd.state_from_db(url)
        g = cd.groups(st, cd.folder_reviews(d))
        path = Path(cd.write_sheet(url, d, seed=SEED + 9, max_rows=40))
        pre, _, rows = sc.split_sheet(path)
        out = {"approved": set(g.approved), "wrong": set(g.wrong), "sheet": {r["dish_id"]: r for r in rows},
               "pre": "".join(pre)}
        # AC-11-102 Gate effects: the gate on the marked sheet, all `ok`, (a) without the two voided dishes' rows,
        # (b) with them (marked `ok` on h1). Both gates run on the state above (the gate itself loads nothing); (a)'s
        # rows are then loaded into this database and (b)'s into a copy of it, and each is built and published.
        written = path.read_text(encoding="utf-8")
        sc.write_marked(path, edit=lambda rs: rs.__setitem__(
            slice(None), [r for r in rs if r["dish_id"] not in R409_VOIDED]))
        rows_a, verdicts_a, step_a = cd.gate_with_verdicts(d, database_url=url)
        out["gate_a"] = (rows_a, dict(step_a.notes))
        path.write_text(written, encoding="utf-8")
        sc.write_marked(path)
        rows_b, verdicts_b, step_b = cd.gate_with_verdicts(d, database_url=url)
        out["gate_b"] = (rows_b, dict(step_b.notes), sc.sha256_file(path))
        path.write_text(written, encoding="utf-8")
        name_b, url_b = _new_db(rbase["admin"], "r409b", template=name)
        _load_approvals(url, rows_a, tmp / "stg_a", verdicts=verdicts_a)
        _rebuild_and_publish(url)
        out["sources"] = dict(_rows(url, "select dish_id, source from public.dishes where dish_id = any(%s)",
                                    (list(cases),)))
        kinds = "select dish_id, approval_kind, review_id from raw.composition_draft_approvals where dish_id = any(%s)"
        out["approvals_a"] = _rows(url, kinds, (list(R409_VOIDED),))
        _load_approvals(url_b, rows_b, tmp / "stg_b", verdicts=verdicts_b)
        _rebuild_and_publish(url_b)
        out["sources_b"] = dict(_rows(url_b, "select dish_id, source from public.dishes where dish_id = any(%s)",
                                      (list(cases),)))
        out["approvals_b"] = _rows(url_b, kinds, (list(R409_VOIDED),))
        out["ids"] = (id1, id2)
        yield out
    finally:
        _drop(rbase["admin"], name)
        if name_b:
            _drop(rbase["admin"], name_b)


@pytest.mark.parametrize("dish", R409_VOIDED)
def test_409_voided_approval_and_its_review_file_ok_do_not_count_as_approved(r409, dish):
    """AC-11-102 Rule [safety]: a pending dish whose loaded approval of (D, v, h1) is voided by a later `wrong`
    (AC-11-67 Later wrong; V_OWNER: a recorded `wrong` in raw.composition_owner_reviews, V_REFUSED: a row of
    raw.composition_refused_wrongs) is not in the sheet's approved set, even though a review file marks it `ok` on h1:
    that `ok` is the voided approval."""
    assert dish not in r409["approved"], f"{dish}: a voided approval's review-file ok counted as approved"
    assert dish in r409["wrong"], f"{dish}: a voided dish with a wrong must be in the wrong_fixed group"


@pytest.mark.parametrize("dish", R409_VOIDED)
def test_409_voided_dish_is_on_the_next_sheet_as_wrong_fixed(r409, dish):
    """AC-11-102 Then [safety] (the #409 case: Tantanmen, Melanzane): the voided dish is on the next sheet as
    `wrong_fixed` (uncapped, AC-11-77), so the owner can check it again."""
    row = r409["sheet"].get(dish)
    assert row is not None, f"{dish} is not on the next sheet"
    assert "wrong_fixed" in _groups(row), row["picked_as"]


def test_409_opening_line_does_not_count_voided_dishes_as_approved(r409):
    """AC-11-102 Rule: the opening line "Approved by the owner review files (N): X" counts only the dishes the rule
    treats as approved: the three controls, not the two voided dishes (the clone has no other approval)."""
    m = R409_APPROVED_LINE.search(r409["pre"])
    assert m is not None, r409["pre"]
    assert (int(m.group(1)), int(m.group(2))) == (2, len(R409_APPROVED)), m.group(0)


@pytest.mark.parametrize("dish", R409_APPROVED)
def test_409_controls_stay_approved_and_off_the_sheet(r409, dish):
    """AC-11-102 controls (guards; pass before the fix too): an approval at or after the latest `wrong` (C_EQUAL equal
    time, C_LATER later) and a review-file `ok` on h1 with no loaded approval row yet (C_NO_APPROVAL) count as
    approved, so the dish is not on the next sheet."""
    assert dish in r409["approved"]
    assert dish not in r409["sheet"], r409["sheet"].get(dish)


@pytest.mark.parametrize("dish", R409_VOIDED)
def test_409_voided_dish_stays_relabel_pending_after_dbt_build(r409, dish):
    """AC-11-102 Gate effects (a) and (Unchanged) [safety]: after the refused gate's rows are loaded, `dbt build` and
    publish, a dish whose approval is voided is still `relabel_pending`, hidden from every user (AC-11-49). Before the
    fix the gate passed that sheet and minted a `sheet` row for it, which switched it."""
    assert r409["sources"][dish] == "relabel_pending", r409["sources"]


@pytest.mark.parametrize("dish", (R409_C_EQUAL, R409_C_LATER))
def test_409_control_approvals_still_switch_after_dbt_build(r409, dish):
    """AC-11-102 Gate effects (Unchanged): a control approval not voided by AC-11-67 switches its dish to
    `catalog` (the scenario's approval rows are well formed)."""
    assert r409["sources"][dish] == "catalog", r409["sources"]



def test_409_gate_refuses_a_marked_sheet_without_the_voided_dishes(r409):
    """AC-11-102 Gate effects (a) [safety]: the gate builds the same groups, so each voided dish (V_OWNER: recorded
    `wrong` on H0; V_REFUSED: refused-file `wrong` on H0; both with a loaded approval of (D, v, h1) earlier than the
    `wrong`) is a required `wrong_fixed` row. A marked sheet, all `ok`, that lacks their rows is refused with
    `spot_check_missing_required_rows` and writes no `sheet` row at all."""
    rows, notes = r409["gate_a"]
    assert notes.get("status") == "spot_check_missing_required_rows", notes
    assert _sheet_rows(rows) == [], sorted(r["dish_id"] for r in _sheet_rows(rows))


@pytest.mark.parametrize("dish", R409_VOIDED)
def test_409_refused_sheet_approves_nothing_new_for_the_voided_dish_after_load_and_dbt_build(r409, dish):
    """AC-11-102 Gate effects (a) [safety], end to end: after the refused gate's rows and verdicts are loaded and
    `dbt build` + publish run, the voided dish has no `sheet` approval and no approval beyond its voided one, and it
    is still `relabel_pending`, hidden from every user (AC-11-49)."""
    _, id2 = r409["ids"]
    mine = [(k, rid) for d_, k, rid in r409["approvals_a"] if d_ == dish]
    assert mine == [("owner_review", id2)], mine
    assert r409["sources"][dish] == "relabel_pending", r409["sources"]


@pytest.mark.parametrize("dish", R409_VOIDED)
def test_409_passing_sheet_gives_the_voided_dish_no_sheet_row(r409, dish):
    """AC-11-102 Gate effects (b) [safety]: the same sheet with the voided dishes' rows marked `ok` on h1 passes the
    sheet-wide pass; the voided dish gets no `sheet` approval row from it (it is decided per dish only), neither from
    the gate nor in raw.composition_draft_approvals after load and `dbt build`; its only new approval is the per-dish
    `owner_review` row of this sheet, marked after the `wrong` (AC-11-67 Later wrong), which is what may switch it."""
    rows, notes, sheet_sha = r409["gate_b"]
    assert notes.get("status") == "approved", notes
    assert dish not in {r["dish_id"] for r in _sheet_rows(rows)}, f"{dish}: sheet-wide `sheet` row for a voided dish"
    _, id2 = r409["ids"]
    mine = sorted((k, rid) for d_, k, rid in r409["approvals_b"] if d_ == dish)
    assert mine == sorted([("owner_review", id2), ("owner_review", sheet_sha)]), mine


def test_409_passing_sheet_still_approves_the_unseen_unflagged_dishes(r409):
    """AC-11-102 Gate effects (b): the unflagged pending dishes the owner did not see still get their `sheet` rows
    (and only dishes off the sheet get one)."""
    rows, _, _ = r409["gate_b"]
    sheet_ids = {r["dish_id"] for r in _sheet_rows(rows)}
    unseen = sheet_ids - set(r409["sheet"])
    assert unseen, "a passing sheet must still approve the unflagged dishes the owner did not see"
    assert sheet_ids == unseen, sorted(sheet_ids & set(r409["sheet"]))
