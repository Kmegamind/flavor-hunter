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
from conftest import STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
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


def _edit_dishes(header, rows):
    header, rows = sc.edit_dishes(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    extra = {d: (c, region, label, note, g) for d, (c, region, label, note, g, _) in REGRESSION.items()}
    for d, (_, g) in TRIGGER_ROWS.items():
        extra[d] = (d.split("/")[0], "China", "", "Invented trigger fixture row.", g)
    extra[DUP] = (DUP.split("/")[0], "China", "", "Invented trigger fixture row.", DUP_GRAMMAR)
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
    for dish_id in [*REGRESSION, *TRIGGER_ROWS, DUP]:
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
    path = Path(cd.write_sheet(clone, d, seed=SEED + 1))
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
    path = Path(cd.write_sheet(clone, d, seed=SEED + 1))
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
