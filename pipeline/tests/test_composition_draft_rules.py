"""#355: draft expansion rules 1.1.0, the hidden-form step and the owner-wrong regression rows (AC-11-55 [safety]),
and the canonical name in the label-composition check (AC-11-56 [safety]).

One throwaway database: the synthetic delivery of draft_scenario.py plus invented rows (synthetic ids named after the
real dish ids with a `T-` prefix; only the phrases that caused each miss, no relabel row copied into git, AC-11-51):

- REGRESSION: one row per dish the owner marked `wrong` on a composition sheet (6 of 2026-12-27, 4 new of
  2026-12-27b); after the 1.1.0 rules its draft names the missed ingredient, and after a simulated switch (an owner
  `ok` on its current draft, load, `dbt build`, publish) its published status for the broken rule is `unknown` or
  `not_compatible`, never permissive, so a user with that rule never sees it.
- ITEM_TRIGGERS: one row per new `item` trigger of 1.1.0 (wrapper, batter, karaage, tortilla, bread, pasta, noodle,
  soba and the pork sausage names): each adds its ingredients to the item's tier.
- EXCEPTIONS: each listed exception stops its rule (`rice noodles`, `glass noodles`, `mung-bean sheet noodles`,
  `fried tortilla chips`, `beef chorizo`, `rice paper wrappers`) while the rule still fires elsewhere in the same
  text; the accepted non-matches (`breadcrumbs` is not `bread`, `toasted` is not `toast`, a plain `sausage` adds no
  pork).
- DESCRIPTION: `sesame` (accent), `carbonara` (body) and `flour tortilla` (body) add to their tier only when no
  draft item names the trigger or an added ingredient.
- HIDDEN: the hidden-form step (coordinator decision 2026-12-27): a canonical name, label or `<variant>` id part
  naming a hidden form of egg, shellfish or soy adds `egg`, `shellfish` or `soy` to `body` (draft status
  `not_compatible`); a peanut or sesame hidden form in a name adds nothing (label_warn only); nothing is added when
  the draft already names a term or hidden form of that rule.
- Label-composition check: the canonical name is read (carbonara, satay, shrimp in a name flag the dish).
- Seed file 1.1.0, `raw.draft_expansion_rules` (`trigger`, `scope`, `adds`, `exceptions`, `tier`; key (`trigger`,
  `scope`); `tier` null exactly on `item` rules), null rates (CLAUDE.md spec rule 4).

Synthetic fixture data only.
"""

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
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import MIGRATIONS_DIR, migrate

REPO = Path(__file__).resolve().parents[2]
RULES_FILE = REPO / "data/seed/draft_expansion_rules.json"
RUN_ALONE = ("assert_composition_draft_complete", "assert_dietary_draft_never_permissive",
             "assert_catalog_dish_has_country")
PERMISSIVE = ("compatible", "omit_on_request", "variant_only")
HIDDEN_FOR = ("unknown", "not_compatible")
REVIEW_FILE = "spot_check_composition_owner_reviewed_2026-12-27.csv"

# ------------------------------------------------------------------------------- the 1.1.0 rule table (AC-11-55)

_WRAPPERS = ("wonton wrapper", "chaoshou wrapper", "dumpling wrapper")
_SAUSAGES = ("andouille", "chorizo", "chinese sausage", "lap cheong", "lup cheong", "lap xuong", "taiwanese sausage",
             "xiang chang", "italian sausage", "ham sausage", "longganisa", "longaniza", "kielbasa", "bratwurst",
             "salami", "nduja", "sobrasada", "cotechino", "morcilla", "mortadella", "black pudding")
_NOODLE_EXC = ("rice noodle", "glass noodle", "cellophane noodle", "mung bean noodle", "mung bean sheet noodle",
               "sweet potato noodle", "kelp noodle", "shirataki noodle")
# (trigger, scope) -> (adds, exceptions, tier)
SPEC_RULES: dict[tuple[str, str], tuple[tuple[str, ...], tuple[str, ...], str | None]] = {
    **{(t, "item"): (("wheat flour",), (), None) for t in _WRAPPERS},
    **{(t, "item"): (("wheat",), (), None) for t in ("ramen", "udon", "wheat noodles")},
    ("breaded", "item"): (("wheat flour", "egg", "breadcrumbs"), (), None),
    ("flour tortilla", "item"): (("wheat",), (), None),
    ("wrapper", "item"): (("wheat flour",), ("rice paper wrapper", "rice wrapper"), None),
    **{(t, "item"): (("wheat flour",), (), None) for t in ("batter", "battered", "karaage")},
    **{(t, "item"): (("wheat flour",), ("fried tortilla chip",), None) for t in ("tortilla bowl", "fried tortilla")},
    **{(t, "item"): (("wheat flour",), (), None) for t in ("bread", "baguette", "toast")},
    **{(t, "item"): (("wheat",), (), None) for t in ("spaghetti", "pasta", "macaroni", "lasagna", "lasagne")},
    ("noodle", "item"): (("wheat",), _NOODLE_EXC, None),
    ("soba", "item"): (("wheat",), (), None),
    **{(t, "item"): (("pork",), ("beef chorizo", "chicken chorizo", "beef salami"), None) for t in _SAUSAGES},
    ("sesame", "description"): (("sesame seeds",), (), "accent"),
    ("carbonara", "description"): (("egg",), (), "body"),
    ("flour tortilla", "description"): (("wheat flour",), (), "body"),
}


def _item(ingredient: str, prominence: float = 0.6, drives: list[str] | None = None) -> dict:
    return {"ingredient": ingredient, "prominence": prominence, "drives": drives or ["umami"]}


def _g(base: list[str], body: list[str], accent: list[str] | None = None) -> str:
    return json.dumps({"base": [_item(i) for i in base], "body": [_item(i, 0.8, ["richness"]) for i in body],
                       "accent": [_item(i, 0.2) for i in accent or []]})


# ------------------------------------------------------------------------------- scenario rows

# dish_id -> (canonical_name, variant_label, version_note, grammar, {ingredient that must be in the draft: tier},
#             {rule: allowed statuses})
REGRESSION = {
    # 2026-12-27 review
    "T-AM-MX-N005/ref": ("Fixture taco salad", "", "Served in a flour tortilla shell.",
                         _g(["refried beans"], ["fried tortilla bowl", "ground beef"]),
                         {"wheat flour": "body"}, {"gluten_free": HIDDEN_FOR}),
    "T-EA-CN-022/cantonese_shrimp_wonton": ("Fixture wonton soup", "cantonese shrimp wonton", "",
                                            _g(["clear broth"], ["shrimp in thin (egg) wrappers"]),
                                            {"wheat flour": "body"},
                                            {"gluten_free": HIDDEN_FOR, "egg_free": ("not_compatible",)}),
    "T-EA-CN-N013/ref": ("Fixture red oil wontons", "", "",
                         _g(["chili oil"], ["pork wontons in thin wrappers"]),
                         {"wheat flour": "body"}, {"gluten_free": HIDDEN_FOR}),
    "T-EA-JP-N006/ref": ("Fixture tantanmen", "", "",
                         _g(["spicy broth"], ["wheat noodles", "minced pork"]),
                         {"wheat": "body"}, {"gluten_free": HIDDEN_FOR}),
    "T-EA-JP-N008/ref": ("Fixture karaage bento", "", "Rice with umeboshi and sesame.",
                         _g(["steamed rice"], ["chicken karaage"]),
                         {"wheat flour": "body", "sesame seeds": "accent"},
                         {"gluten_free": HIDDEN_FOR, "sesame_free": HIDDEN_FOR}),
    "T-SEU-IT-030/italian_american": ("Fixture eggplant parmesan", "italian american", "",
                                      _g(["tomato sauce"], ["breaded eggplant"]),
                                      {"wheat flour": "body", "egg": "body", "breadcrumbs": "body"},
                                      {"gluten_free": HIDDEN_FOR, "egg_free": ("not_compatible",)}),
    # 2026-12-27b review
    "T-AM-US-011/cajun": ("Fixture jambalaya", "cajun", "",
                          _g(["cajun spice"], ["smoked andouille", "rice"]),
                          {"pork": "body"}, {"pork_free": HIDDEN_FOR, "halal": HIDDEN_FOR}),
    "T-EA-CN-031/chinese_american": ("Fixture orange chicken", "chinese american", "",
                                     _g(["orange glaze"], ["thick-battered chicken"]),
                                     {"wheat flour": "body"}, {"gluten_free": HIDDEN_FOR}),
    "T-SEU-IB-N004/ref": ("Fixture pan con tomate", "", "",
                          _g(["toasted country bread"], ["grated tomato"]),
                          {"wheat flour": "base"}, {"gluten_free": HIDDEN_FOR}),
    "T-SEU-IT-001/italian_american": ("Spaghetti alla carbonara", "italian american", "",
                                      _g(["black pepper"], ["spaghetti", "guanciale"]),
                                      {"wheat": "body", "egg": "body"},
                                      {"gluten_free": HIDDEN_FOR, "egg_free": ("not_compatible",)}),
}
CARBONARA = "T-SEU-IT-001/italian_american"

# one row per new item trigger: dish_id -> (trigger, body item)
ITEM_TRIGGERS = {f"T-IT{i:02d}/ref": (t, phrase) for i, (t, phrase) in enumerate([
    ("wrapper", "pork in wrappers"),
    ("batter", "fish in batter"),
    ("battered", "battered cod"),
    ("karaage", "karaage"),
    ("tortilla bowl", "tortilla bowl"),
    ("fried tortilla", "fried tortilla strips"),
    ("bread", "country bread"),
    ("baguette", "baguette"),
    ("toast", "toast"),
    ("spaghetti", "spaghetti"),
    ("pasta", "pasta"),
    ("macaroni", "macaroni"),
    ("lasagna", "lasagna sheets"),
    ("lasagne", "lasagne sheets"),
    ("noodle", "hand-pulled noodles"),
    ("soba", "soba"),
    *((s, f"grilled {s}") for s in _SAUSAGES),
], start=1)}

# exception rows: dish_id -> (body items, ingredient that must not be added | None, ingredient that must be added
# | None)
EXCEPTIONS = {
    "T-EX-RICENOODLE/ref": (["rice noodles", "beef slices"], "wheat", None),
    "T-EX-GLASSNOODLE/ref": (["glass noodles with pork", "mung-bean sheet noodles", "cellophane noodles"], "wheat",
                             None),
    "T-EX-MIXNOODLE/ref": (["rice noodles and egg noodles"], None, "wheat"),
    "T-EX-CHIPS/ref": (["fried tortilla chips", "salsa"], "wheat flour", None),
    "T-EX-CHIPSBOWL/ref": (["fried tortilla chips in a fried tortilla bowl"], None, "wheat flour"),
    "T-EX-BEEFCHORIZO/ref": (["beef chorizo", "potatoes"], "pork", None),
    "T-EX-TWOCHORIZO/ref": (["beef chorizo and chorizo"], None, "pork"),
    "T-EX-RICEPAPER/ref": (["rice paper wrappers with shrimp"], "wheat flour", None),
    "T-EX-BUCKWHEAT/ref": (["buckwheat noodles"], None, "wheat"),
    # accepted non-matches: breadcrumbs is not bread, toasted is not toast, a plain sausage is a pork may_contain
    "T-EX-NOTBREAD/ref": (["breadcrumbs topping", "toasted rice", "sausage"], "wheat flour", None),
}
NOT_PORK = "T-EX-NOTBREAD/ref"  # its plain "sausage" adds no pork either

# description rows: dish_id -> (canonical, label, note, grammar, {added: tier} or {}, untouched?)
DESCRIPTION = {
    "T-DS-SESAME/ref": ("Fixture cold tofu", "", "Finished with sesame.", _g(["soy dressing"], ["silken tofu"]),
                        {"sesame seeds": "accent"}),
    "T-DS-SESAMEOIL/ref": ("Fixture cold noodles", "", "Dressed with sesame.",
                           _g(["sesame oil"], ["cucumber"]), {}),
    "T-DS-TORTILLA/ref": ("Fixture steak wrap", "", "Wrapped in a flour tortilla.",
                          _g(["salsa"], ["grilled steak"]), {"wheat flour": "body"}),
    "T-DS-CARBONARA/ref": ("Fixture carbonara", "", "", _g(["black pepper"], ["guanciale", "egg yolk"]), {}),
}
DESC_UNTOUCHED = ("T-DS-SESAMEOIL/ref", "T-DS-CARBONARA/ref")

# hidden-form step: dish_id -> (canonical, label, grammar, rule, added ingredient | None, label_warn term | None)
HIDDEN = {
    "T-HF1/tamagoyaki": ("Fixture breakfast set", "", _g(["dashi"], ["rice", "pickles"]), "egg_free", "egg",
                         "tamagoyaki"),
    "T-HF2/ref": ("Fixture water spinach", "with belacan", _g(["garlic"], ["water spinach"]), "shellfish_free",
                  "shellfish", "belacan"),
    "T-HF3/ref": ("Fixture miso glazed eggplant", "", _g(["mirin"], ["eggplant"]), "soy_free", "soy", "miso"),
    "T-HF4/ref": ("Fixture tamago don", "", _g(["rice"], ["egg", "scallions"]), "egg_free", None, None),
    "T-HF5/ref": ("Fixture chicken satay", "", _g(["lemongrass"], ["grilled chicken skewers"]), "peanut_free", None,
                  "satay"),
    "T-HF6/ref": ("Fixture falafel plate", "with tahini", _g(["cumin"], ["falafel"]), "sesame_free", None,
                  "tahini"),
}
NAME_TERM = "T-NM1/ref"  # a lexicon term (not a hidden form) in the canonical name only: label_warn, nothing added
NAME_TERM_ROW = ("Fixture garlic shrimp", "", _g(["garlic"], ["rice"]))
NEVER_EXPANDED = sc.PLAIN  # a test rule `garlic -> ramen noodles` is added on a clone: ramen must not add wheat


def _rows_to_add() -> dict[str, tuple[str, str, str, str]]:
    """dish_id -> (canonical_name, variant_label, version_note, grammar)."""
    out: dict[str, tuple[str, str, str, str]] = {}
    for d, (name, label, note, g, _, _) in REGRESSION.items():
        out[d] = (name, label, note, g)
    for d, (_, phrase) in ITEM_TRIGGERS.items():
        out[d] = (f"Fixture item {d}", "", "Invented trigger fixture row.", _g(["salt"], [phrase]))
    for d, (body, _, _) in EXCEPTIONS.items():
        out[d] = (f"Fixture exception {d}", "", "Invented exception fixture row.", _g(["salt"], body))
    for d, (name, label, note, g, _) in DESCRIPTION.items():
        out[d] = (name, label, note, g)
    for d, (name, label, g, _, _, _) in HIDDEN.items():
        out[d] = (name, label, "Invented hidden-form fixture row.", g)
    out[NAME_TERM] = (NAME_TERM_ROW[0], NAME_TERM_ROW[1], "Invented fixture row.", NAME_TERM_ROW[2])
    return out


ADDED = _rows_to_add()


def _edit_dishes(header, rows):
    header, rows = sc.edit_dishes(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id, (name, label, note, grammar) in ADDED.items():
        r = dict(template)
        r.update(dish_id=dish_id, concept_id=dish_id.split("/")[0], canonical_name=name, region="China",
                 subregion="", variant_label=label, version_note=note, is_common_version="True",
                 flavour_grammar=grammar, rubric_version="v2.4")
        rows.append(r)
    return header, rows


def _edit_sources(header, rows):
    header, rows = sc.edit_sources(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id in ADDED:
        r = dict(template)
        r["dish_id"] = dish_id
        rows.append(r)
    return header, rows


# ------------------------------------------------------------------------------- helpers


def _cd():
    from flavor_pipeline import composition_draft

    return composition_draft


def _rows(url: str, query, params=()) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(query, params).fetchall()


def _jsonb_text(v) -> str:
    """Postgres jsonb::text of a parsed JSON value: object keys by (length, bytes), ", " and ": " separators."""
    if isinstance(v, dict):
        keys = sorted(v, key=lambda k: (len(k.encode()), k.encode()))
        return "{" + ", ".join(f"{json.dumps(k, ensure_ascii=False)}: {_jsonb_text(v[k])}" for k in keys) + "}"
    if isinstance(v, list):
        return "[" + ", ".join(_jsonb_text(x) for x in v) + "]"
    return json.dumps(v, ensure_ascii=False)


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
def built(tmp_path_factory):
    """The #355 scenario, loaded with the seed rules file, built and published: dict(admin, name, url)."""
    rl = _relabel()
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "rules355")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        _rebuild_and_publish(url)
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("rules355"), edit_dishes=_edit_dishes,
                                                    edit_sources=_edit_sources))
        _rebuild_and_publish(url)
        yield {"admin": admin, "name": name, "url": url}
    finally:
        _drop(admin, name)


@pytest.fixture
def clone(built):
    name, url = _new_db(built["admin"], "rules355c", template=built["name"])
    try:
        yield url
    finally:
        _drop(built["admin"], name)


def _draft_ing(url: str, dish_id: str) -> list[tuple[str, str, bool]]:
    return _rows(url, "select tier, ingredient, is_optional from intermediate.int_dish_ingredients_draft "
                      "where dish_id = %s order by tier, position", (dish_id,))


def _draft_grammar(url: str, dish_id: str) -> dict:
    rows = _rows(url, "select flavour_grammar_draft from intermediate.int_composition_draft where dish_id = %s",
                 (dish_id,))
    assert rows, f"{dish_id}: no draft row"
    return rows[0][0]


def _hash(url: str, dish_id: str) -> str:
    return _rows(url, "select draft_sha256 from intermediate.int_composition_draft where dish_id = %s",
                 (dish_id,))[0][0]


def _status(url: str) -> dict[tuple[str, str], str]:
    return {(d, r): s for d, r, s in _rows(
        url, "select dish_id, rule, status::text from intermediate.int_dietary_derived_draft")}


def _assert_untouched(url: str, dish_id: str, grammar: str) -> None:
    """The draft is the delivered grammar byte for byte, and its hash is the hash of the delivered grammar."""
    original = json.loads(grammar)
    assert _draft_grammar(url, dish_id) == original, f"{dish_id}: draft changed: {_draft_grammar(url, dish_id)}"
    assert _hash(url, dish_id) == hashlib.sha256(_jsonb_text(original).encode()).hexdigest(), dish_id


@pytest.fixture(scope="module")
def flagged(built):
    """dish_id -> label_warn terms of the label-composition check on the current drafts (AC-11-56)."""
    return _cd().state_from_db(built["url"]).flagged


# ------------------------------------------------------------------------------- seed file + raw table


def _seed_entries() -> list[dict]:
    data = json.loads(RULES_FILE.read_text(encoding="utf-8"))
    return data["rules"] if isinstance(data, dict) else data


def test_rules_file_is_version_1_1_0():
    """AC-11-55: `data/seed/draft_expansion_rules.json` version 1.1.0 or later (#335 bumps the version for the
    description text and `retired_adds`; the rule table stays the 1.1.0 table, checked below)."""
    version = json.loads(RULES_FILE.read_text(encoding="utf-8"))["version"]
    assert tuple(int(x) for x in version.split(".")) >= (1, 1, 0)


def test_rules_file_holds_exactly_the_1_1_0_rule_table():
    """AC-11-55: one entry per (trigger, scope) with `adds`, `scope` (default item), `exceptions` (default none) and
    `tier` on description rules only; the set equals the 1.1.0 table of the spec."""
    entries = _seed_entries()
    got: dict[tuple[str, str], tuple] = {}
    for e in entries:
        key = (e["trigger"], e.get("scope", "item"))
        assert key not in got, f"two entries for {key}"
        got[key] = (tuple(e["adds"]), tuple(e.get("exceptions") or ()), e.get("tier"))
    assert set(got) == set(SPEC_RULES), {"missing": set(SPEC_RULES) - set(got), "extra": set(got) - set(SPEC_RULES)}
    for key, (adds, exc, tier) in SPEC_RULES.items():
        g_adds, g_exc, g_tier = got[key]
        assert set(g_adds) == set(adds), (key, g_adds)
        assert set(g_exc) == set(exc), (key, g_exc)
        assert g_tier == tier, (key, g_tier)


def test_rule_migration_adds_scope_exceptions_and_tier():
    """AC-11-55: a migration newer than the last one on main adds `scope`, `exceptions` and `tier` to
    raw.draft_expansion_rules and moves the key to (trigger, scope)."""
    hits = [f for f in sorted(MIGRATIONS_DIR.glob("*.sql"))
            if f.name.split("_", 1)[0] > "20261227440000"
            and "draft_expansion_rules" in f.read_text(encoding="utf-8").lower()
            and "exceptions" in f.read_text(encoding="utf-8").lower()]
    assert hits, "no migration after 20261227440000 adds scope / exceptions / tier to raw.draft_expansion_rules"


def test_raw_rules_columns_and_key(built):
    """AC-11-55: `trigger`, `scope`, `adds`, `exceptions` not null; `tier` nullable; key (`trigger`, `scope`)."""
    url = built["url"]
    cols = dict(_rows(url, "select column_name, is_nullable from information_schema.columns "
                           "where table_schema = 'raw' and table_name = 'draft_expansion_rules'"))
    assert {c: cols.get(c) for c in ("trigger", "scope", "adds", "exceptions", "tier")} == {
        "trigger": "NO", "scope": "NO", "adds": "NO", "exceptions": "NO", "tier": "YES"}, cols
    pk = _rows(url, """
        select a.attname from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
        where i.indrelid = 'raw.draft_expansion_rules'::regclass and i.indisprimary order by a.attname""")
    assert [r[0] for r in pk] == ["scope", "trigger"]


def test_raw_rules_loaded_with_null_rates(built):
    """AC-11-55, spec rule 4: after the load every rule of the file is a row; `trigger`, `scope`, `adds` and
    `exceptions` are never null; `tier` is null exactly on `item` rules."""
    rows = _rows(built["url"], "select trigger, scope, adds, exceptions, tier from raw.draft_expansion_rules")
    assert {(r[0], r[1]) for r in rows} == set(SPEC_RULES)
    for trigger, scope, adds, exceptions, tier in rows:
        assert trigger and scope and adds and exceptions is not None, (trigger, scope)
        assert (tier is None) == (scope == "item"), (trigger, scope, tier)


@pytest.mark.parametrize(("scope", "tier"), [("item", "body"), ("description", None), ("description", "side"),
                                              ("other", None)])
def test_raw_rules_table_check_refuses_a_bad_scope_or_tier(clone, scope, tier):
    """AC-11-55: a table check keeps `tier` null exactly on `item` rules, a description tier in base|body|accent and
    the scope in item|description."""
    with psycopg.connect(clone, autocommit=True) as c, pytest.raises(psycopg.errors.IntegrityError):
        c.execute("insert into raw.draft_expansion_rules (trigger, scope, adds, exceptions, tier) "
                  "values ('test trigger', %s, array['x'], array[]::text[], %s)", (scope, tier))


# ------------------------------------------------------------------------------- item rules


@pytest.mark.parametrize("dish_id", sorted(ITEM_TRIGGERS))
def test_each_new_item_trigger_adds_its_ingredients(built, dish_id):
    """AC-11-55: each 1.1.0 `item` trigger appends its `adds` to the matching item's tier, non-optional; the
    original item is kept; the draft_sha256 changes."""
    url = built["url"]
    trigger, phrase = ITEM_TRIGGERS[dish_id]
    adds, _, _ = SPEC_RULES[(trigger, "item")]
    body = [(i, o) for t, i, o in _draft_ing(url, dish_id) if t == "body"]
    assert (phrase, False) in body, f"{dish_id}: original item dropped ({body})"
    for added in adds:
        assert (added, False) in body, f"{dish_id}: `{trigger}` did not add {added} (body: {body})"
    original = json.loads(ADDED[dish_id][3])
    assert _hash(url, dish_id) != hashlib.sha256(_jsonb_text(original).encode()).hexdigest()


def test_item_rule_adds_each_ingredient_once(built):
    """AC-11-55: an ingredient the tier already names is not added twice (`wheat noodles` matches both
    `wheat noodles` and `noodle`; wheat is added once)."""
    body = [i for t, i, _ in _draft_ing(built["url"], "T-EA-JP-N006/ref") if t == "body"]
    assert body.count("wheat") == 1, body


@pytest.mark.parametrize("dish_id", sorted(EXCEPTIONS))
def test_exceptions_stop_their_rule_and_the_rule_still_fires_elsewhere(built, dish_id):
    """AC-11-55: an occurrence of the trigger inside one of the rule's exceptions is ignored (rice / glass /
    cellophane / mung-bean sheet noodles, fried tortilla chips, beef chorizo, rice paper wrappers), while another
    occurrence in the same text still fires; soba and buckwheat noodles get wheat (mixed case); `breadcrumbs`,
    `toasted` and a plain `sausage` are no triggers."""
    url = built["url"]
    _, absent, present = EXCEPTIONS[dish_id]
    names = [i for _, i, _ in _draft_ing(url, dish_id)]
    if absent is not None:
        assert absent not in names, f"{dish_id}: {absent} added through an exception ({names})"
        _assert_untouched(url, dish_id, ADDED[dish_id][3])
    if present is not None:
        assert present in names, f"{dish_id}: the rule did not fire outside its exception ({names})"


def test_a_plain_sausage_adds_no_pork_and_stays_unknown(built):
    """AC-11-55 Why these words: a plain `sausage` is a pork may_contain term, not a trigger: no pork item, and the
    pork status stays `unknown` (never permissive)."""
    url = built["url"]
    assert "pork" not in [i for _, i, _ in _draft_ing(url, NOT_PORK)]
    st = _status(url)
    assert st[(NOT_PORK, "pork_free")] == "unknown" and st[(NOT_PORK, "halal")] == "unknown"


def test_added_items_are_not_expanded_again(clone):
    """AC-11-55: one pass. A test rule `garlic -> ramen noodles` (item) adds `ramen noodles` to a draft naming
    garlic; `ramen` is itself a trigger, but the added item is not expanded again, so no `wheat` is added."""
    with psycopg.connect(clone, autocommit=True) as c:
        c.execute("insert into raw.draft_expansion_rules (trigger, scope, adds, exceptions, tier) "
                  "values ('garlic', 'item', array['ramen noodles'], array[]::text[], null)")
    _rebuild_and_publish(clone)
    names = [i for _, i, _ in _draft_ing(clone, NEVER_EXPANDED)]
    assert "ramen noodles" in names, names
    assert "wheat" not in names, names


# ------------------------------------------------------------------------------- description rules


@pytest.mark.parametrize("dish_id", sorted(DESCRIPTION))
def test_description_rule_adds_to_its_tier_only_when_the_draft_lacks_it(built, dish_id):
    """AC-11-55: a `description` rule fires on the description texts (canonical name, label, `<variant>`, version
    note) and appends its `adds` to its tier, only when no draft item names the trigger or an added ingredient
    (`sesame oil` names sesame; `egg yolk` names egg)."""
    url = built["url"]
    expected = DESCRIPTION[dish_id][4]
    rows = _draft_ing(url, dish_id)
    for added, tier in expected.items():
        assert (tier, added, False) in rows, f"{dish_id}: {added} not added to {tier} ({rows})"
    if dish_id in DESC_UNTOUCHED:
        _assert_untouched(url, dish_id, ADDED[dish_id][3])


# ------------------------------------------------------------------------------- hidden-form step


@pytest.mark.parametrize("dish_id", sorted(HIDDEN))
def test_hidden_form_in_a_name(built, flagged, dish_id):
    """AC-11-55 Hidden forms in names (coordinator decision 2026-12-27): a canonical name, label or `<variant>` id part
    naming a hidden form of egg, shellfish or soy adds `egg`, `shellfish` or `soy` to `body` (non-optional), so the
    draft status is `not_compatible`; a peanut or sesame hidden form (satay, tahini) adds nothing and only flags the
    dish (label_warn); nothing is added when the draft already names a term of the rule (tamago don with egg)."""
    url = built["url"]
    _, _, grammar, rule, added, warn = HIDDEN[dish_id]
    rows = _draft_ing(url, dish_id)
    st = _status(url)
    if added is not None:
        assert ("body", added, False) in rows, f"{dish_id}: {added} not added to body ({rows})"
        assert st[(dish_id, rule)] == "not_compatible", (dish_id, rule, st[(dish_id, rule)])
    else:
        _assert_untouched(url, dish_id, grammar)
        assert st[(dish_id, rule)] in HIDDEN_FOR
    if dish_id == "T-HF4/ref":
        assert [i for _, i, _ in rows].count("egg") == 1, rows
        assert st[(dish_id, rule)] == "not_compatible"
    if warn is not None:
        assert warn in " ".join(flagged.get(dish_id, [])), f"{dish_id}: label_warn lacks {warn}: {flagged.get(dish_id)}"


def test_carbonara_gets_egg_is_not_compatible_and_flagged(built, flagged):
    """AC-11-55, AC-11-56 (coordinator 2026-12-27): "Spaghetti alla carbonara" (SEU-IT-001/italian_american) gets
    `egg` in its draft ingredients, egg_free `not_compatible`, and the label-composition check flags it with
    `carbonara` (a hidden form in the canonical name the draft does not name)."""
    url = built["url"]
    names = [i for _, i, _ in _draft_ing(url, CARBONARA)]
    assert names.count("egg") == 1, names
    assert _status(url)[(CARBONARA, "egg_free")] == "not_compatible"
    assert "carbonara" in " ".join(flagged.get(CARBONARA, [])), flagged.get(CARBONARA)


def test_label_check_reads_the_canonical_name(built, flagged):
    """AC-11-56 Label-composition check (#355): the canonical name is a description text: "Fixture garlic shrimp"
    names shrimp, its draft does not, so the dish is flagged with `shrimp`; a name never sets a draft status
    (nothing is added: shrimp is a term, not a hidden form)."""
    assert "shrimp" in " ".join(flagged.get(NAME_TERM, [])), flagged.get(NAME_TERM)
    _assert_untouched(built["url"], NAME_TERM, NAME_TERM_ROW[2])


# ------------------------------------------------------------------------------- regression rows [safety]


@pytest.mark.parametrize("dish_id", sorted(REGRESSION))
def test_regression_draft_names_the_missed_ingredient(built, dish_id):
    """AC-11-55 Regression rows: after the 1.1.0 rules each owner-wrong dish's draft names the ingredient it missed,
    in the tier the rule adds it to, non-optional."""
    rows = _draft_ing(built["url"], dish_id)
    for added, tier in REGRESSION[dish_id][4].items():
        assert (tier, added, False) in rows, f"{dish_id}: draft lacks {added} in {tier} ({rows})"


@pytest.mark.parametrize("dish_id", sorted(REGRESSION))
def test_regression_draft_status_hides_the_dish_for_the_broken_rule(built, dish_id):
    """AC-11-55 Regression rows [safety]: in the draft, the status for each rule the dish broke is `unknown` or
    `not_compatible` (egg `not_compatible` by AC-11-13 where egg is named), never permissive."""
    st = _status(built["url"])
    for rule, allowed in REGRESSION[dish_id][5].items():
        assert st[(dish_id, rule)] in allowed, (dish_id, rule, st[(dish_id, rule)])


def _write_review(d: Path, rows: list[dict]) -> Path:
    d.mkdir(parents=True, exist_ok=True)
    buf = io.StringIO()
    buf.write("# Owner review (invented test file).\n")
    w = csv.DictWriter(buf, fieldnames=["dish_id", "picked_as", "label_warn", "draft_sha256", "verdict", "note"],
                       lineterminator="\n")
    w.writeheader()
    for r in rows:
        w.writerow({"note": "", "picked_as": "sample", "label_warn": "", **r})
    path = d / REVIEW_FILE
    path.write_text(buf.getvalue(), encoding="utf-8")
    return path


def test_regression_rows_after_a_simulated_switch_stay_hidden_for_the_broken_rule(clone, tmp_path):
    """AC-11-55 Regression rows [safety]: after a simulated switch (an owner `ok` on each current draft, the approval
    loaded, `dbt build` and publish: AC-11-56 Switch), every regression dish is `source = catalog` and its published
    `public.dish_dietary` status for the rule it broke is `unknown` or `not_compatible`, so the shared eligibility
    function never shows it to a user with that rule (AC-11-49, AC-07)."""
    cd = _cd()
    hashes = dict(_rows(clone, "select dish_id, draft_sha256 from intermediate.int_composition_draft "
                               "where dish_id = any(%s)", (list(REGRESSION),)))
    assert set(hashes) == set(REGRESSION)
    d = tmp_path / cd.DRAFT_DIR
    # each row shows what the sheet writer shows: a dish the label check flags has picked_as `flagged` and its
    # label_warn terms, so the owner's ok on it is an informed one (AC-11-56 Owner review)
    warn = cd.state_from_db(clone).flagged
    _write_review(d, [{"dish_id": i, "draft_sha256": h, "verdict": "ok",
                       **({"picked_as": "flagged", "label_warn": "; ".join(warn[i])} if i in warn else {})}
                      for i, h in hashes.items()])
    rows, _ = cd.gate(d, database_url=clone)
    assert {r["dish_id"] for r in rows if r.get("approval_kind") == "owner_review"} == set(REGRESSION)
    staging = Path(shutil.copytree(STAGING_FIXTURES, tmp_path / "stg"))
    with (staging / "composition_draft_approvals.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(cd.APPROVAL_COLUMNS), extrasaction="ignore", lineterminator="\r\n")
        w.writeheader()
        w.writerows(rows)
    load(clone, staging)
    _rebuild_and_publish(clone)
    sources = dict(_rows(clone, "select dish_id, source from public.dishes where dish_id = any(%s)",
                         (list(REGRESSION),)))
    assert sources == {i: "catalog" for i in REGRESSION}, sources
    published = {(d_, r): s for d_, r, s in _rows(
        clone, "select dish_id, rule, status::text from public.dish_dietary where dish_id = any(%s)",
        (list(REGRESSION),))}
    for dish_id, (_, _, _, _, _, broken) in REGRESSION.items():
        for rule, allowed in broken.items():
            assert published[(dish_id, rule)] in allowed, (dish_id, rule, published[(dish_id, rule)])
            assert published[(dish_id, rule)] not in PERMISSIVE


def test_no_draft_row_is_permissive_with_the_1_1_0_rules(built):
    """AC-11-55 [safety]: rules only add ingredients; no draft row is permissive and the error test passes."""
    st = _status(built["url"])
    assert [k for k, v in st.items() if v in PERMISSIVE] == []
    assert run_dbt(["test", "--select", "assert_dietary_draft_never_permissive"], built["url"]) == 0


def test_no_real_dish_id_in_the_fixture_rows():
    """AC-11-55 Regression rows / AC-11-51: fixtures use synthetic ids (a `T-` prefix), never a real dish id."""
    assert all(re.match(r"T-", d) for d in ADDED)
