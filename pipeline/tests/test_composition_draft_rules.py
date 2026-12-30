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
- #373 (AC-11-96 to AC-11-99, the 1.3.0 rules): the batter exceptions (Not fired, Still fired, the mixed case, the
  four over-labelled dishes and their statuses, their `removed_by_rule`, the flagged chifeng note), the `roux`,
  `demi glace` and crispy onion rules (Fired, Not fired, two regression rows), the salmon shioyaki correction (Q2),
  bibim keeping wheat (Q1), the per-dish switch of the batter removal dishes, and the strict direction: comparing the
  drafts under the 1.2.1 rules with the drafts under 1.3.0 plus the correction, no draft status becomes more
  permissive except on a removal dish, and no removal dish switches through a sheet-wide pass.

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
    # #373 (AC-11-96): the batter exceptions; (AC-11-97) the roux, demi-glace and crispy onion rules
    **{(t, "item"): (("wheat flour",), tuple(f"{s} {t}" for s in ("potato starch", "sweet potato starch", "rice flour",
                                                                  "cornstarch", "corn starch")), None)
       for t in ("batter", "battered")},
    ("karaage", "item"): (("wheat flour",), (), None),
    ("roux", "item"): (("wheat flour",), ("rice flour roux", "gluten free roux", "wheat roux"), None),
    **{(t, "item"): (("wheat flour",), (), None)
       for t in ("demi glace", "crispy fried onion", "crispy onion", "french fried onion")},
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
    # 2026-12-29 review (#373, AC-11-97): the appended wheat flour is gluten evidence, so gluten is not_compatible
    "T-AM-US-034/mainland_build_your": ("Fixture poke bowl", "mainland build your", "",
                                        _g(["poke sauce"], ["raw tuna", "crispy fried onion"]),
                                        {"wheat flour": "body"}, {"gluten_free": ("not_compatible",)}),
    "T-EA-JP-040/demi_glace_sauce": ("Fixture rice plate", "demi glace sauce", "",
                                     _g(["ketchup rice"],
                                        ["omelette", "demi-glace sauce (beef stock, red wine, roux, tomato, sugar)"]),
                                     {"wheat flour": "body"}, {"gluten_free": ("not_compatible",)}),
}
CARBONARA = "T-SEU-IT-001/italian_american"
OMURICE = "T-EA-JP-040/demi_glace_sauce"  # two triggers in one item: wheat flour appended once

# ------------------------------------------------------------------------------- #373 rows (AC-11-96 to AC-11-99)

# AC-11-96 Not fired: dish_id -> (base, body, version_note, expected draft gluten_free status). The four over-labelled
# dishes of the 2026-12-29 sheet carry only their batter phrase (and the soy sauce of chifeng and tangsuyuk, which
# keeps their gluten `not_compatible` through the soy-sauce match, AC-11-85); chifeng's note says only
# "starch-battered", so the label check still names wheat flour and flags it (AC-11-96 Label check).
CHIFENG, HARBIN, KETCHUP, TANGSUYUK = ("T-EA-CN-N001/chifeng", "T-EA-CN-N001/harbin", "T-EA-CN-N001/ketchup",
                                       "T-EA-KR-N001/ref")
BATTER_NOT_FIRED = {
    CHIFENG: (["soy sauce"], ["pork slices in potato-starch batter, double-fried"],
              "Double-fried, starch-battered pork.", "not_compatible"),
    HARBIN: (["salt"], ["potato-starch-battered double-fried pork loin"], "Invented #373 fixture row.", "unknown"),
    KETCHUP: (["salt"], ["potato-starch battered double-fried pork tenderloin"], "Invented #373 fixture row.",
              "unknown"),
    TANGSUYUK: (["soy sauce"], ["potato-starch battered double-fried pork"], "Invented #373 fixture row.",
                "not_compatible"),
    "T-B373-SWEET/ref": (["salt"], ["sweet potato starch batter"], "Invented #373 fixture row.", "unknown"),
    "T-B373-RICE/ref": (["salt"], ["rice flour batter"], "Invented #373 fixture row.", "unknown"),
    "T-B373-CORN/ref": (["salt"], ["cornstarch-battered chicken"], "Invented #373 fixture row.", "unknown"),
}
FOUR_BATTER = (CHIFENG, HARBIN, KETCHUP, TANGSUYUK)
BATTER_REMOVED = {
    CHIFENG: 'wheat flour (exception "potato starch batter" of item rule "batter")',
    HARBIN: 'wheat flour (exception "potato starch battered" of item rule "battered")',
    KETCHUP: 'wheat flour (exception "potato starch battered" of item rule "battered")',
    TANGSUYUK: 'wheat flour (exception "potato starch battered" of item rule "battered")',
    "T-B373-RICE/ref": 'wheat flour (exception "rice flour batter" of item rule "batter")',
    "T-B373-CORN/ref": 'wheat flour (exception "cornstarch battered" of item rule "battered")',
}
# AC-11-96 Still fired (fail safe)
BATTER_STILL_FIRED = {f"T-B373-F{i}/ref": p for i, p in enumerate(
    ["thick-battered deep-fried pork", "battered deep-fried shrimp", "wheat and starch batter", "starch-battered pork",
     "a batter of potato starch", "potato starch and flour batter"], start=1)}
BATTER_MIXED = "T-B373-MIX/ref"  # "flour and potato starch batter": nothing appended, gluten not_compatible via flour
# AC-11-97 Fired (besides the two regression rows) and Not fired
ROUX_FIRED = {f"T-R373-F{i}/ref": p for i, p in enumerate(
    ["Japanese curry roux", "demi-glace", "crispy onions", "French-fried onions"], start=1)}
ROUX_NOT_FIRED = {f"T-R373-N{i}/ref": p for i, p in enumerate(
    ["dark wheat roux", "rice flour roux", "gluten-free roux", "fried onion or shallot paste", "sweet onion"], start=1)}
# AC-11-99 (Q1): bibim naengmyeon keeps wheat
BIBIM = "T-EA-KR-021/bibim"
# AC-11-98 (Q2): the delivered name names teriyaki (a soy hidden form); the correction drops it
SALMON = "T-EA-JP-N001/ref"
SALMON_DELIVERED, SALMON_CORRECTED = "Salmon shioyaki / salmon teriyaki", "Salmon shioyaki"
SALMON_REMOVED = f'soy (name corrected: "{SALMON_DELIVERED}" -> "{SALMON_CORRECTED}")'
RENAMED = "T-RN373/ref"  # a correction that removes no ingredient (like the 2026-12-27 `Gejang` entry)
R373: dict[str, tuple[str, str, str, str]] = {
    **{d: (f"Fixture item {d}", "", note, _g(base, body)) for d, (base, body, note, _) in BATTER_NOT_FIRED.items()},
    **{d: (f"Fixture item {d}", "", "Invented #373 fixture row.", _g(["salt"], [p]))
       for d, p in {**BATTER_STILL_FIRED, BATTER_MIXED: "flour and potato starch batter", **ROUX_FIRED,
                    **ROUX_NOT_FIRED}.items()},
    BIBIM: ("Fixture bibim naengmyeon", "bibim", "Invented #373 fixture row.",
            _g(["gochujang sauce"], ["chewy buckwheat noodles"])),
    SALMON: (SALMON_DELIVERED, "", "Invented fixture: the teriyaki version is glazed.",
             _g(["sea salt"], ["grilled salmon fillet"], ["lemon"])),
    RENAMED: ("Fixture plain dish to rename", "", "Invented #373 fixture row.", _g(["salt"], ["steamed greens"])),
}
NEW_TRIGGERS = ("roux", "demi glace", "crispy fried onion", "crispy onion", "french fried onion")
# the fixture corrections of the #373 tests (the seed file's EA-JP-N001/ref entry names a real id the fixture lacks)
FIXTURE_CORRECTIONS = [
    {"dish_id": SALMON, "canonical_name": SALMON_CORRECTED, "reason": "fixture of AC-11-98", "issue": "#373"},
    {"dish_id": RENAMED, "canonical_name": "Fixture renamed plain dish", "reason": "fixture of AC-11-76",
     "issue": "#373"},
]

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
    out.update(R373)
    return out


ADDED = _rows_to_add()


def _edit_dishes(header, rows):
    header, rows = sc.edit_dishes(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    concepts: set[str] = set()
    for dish_id, (name, label, note, grammar) in ADDED.items():
        concept = dish_id.split("/")[0]
        r = dict(template)
        # one delivered common version per concept (the three #373 Guo bao rou rows share T-EA-CN-N001)
        r.update(dish_id=dish_id, concept_id=concept, canonical_name=name, region="China",
                 subregion="", variant_label=label, version_note=note,
                 is_common_version="False" if concept in concepts else "True",
                 flavour_grammar=grammar, rubric_version="v2.4")
        concepts.add(concept)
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
def state(built):
    """The pending drafts' state on the built scenario (label check, removed_by_rule; AC-11-56, AC-11-76)."""
    return _cd().state_from_db(built["url"])


@pytest.fixture(scope="module")
def flagged(state):
    """dish_id -> label_warn terms of the label-composition check on the current drafts (AC-11-56)."""
    return state.flagged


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
    `tier` on description rules only; the set equals the table of the spec (the 1.1.0 rules with the #373 changes of
    1.3.0: the batter exceptions, AC-11-96, and the roux, demi-glace and crispy onion rules, AC-11-97)."""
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


# ------------------------------------------------------------------------------- #373: batter (AC-11-96)


def _gluten(url: str, dish_id: str) -> tuple[str, str]:
    return _rows(url, "select status::text, source from intermediate.int_dietary_derived_draft "
                      "where dish_id = %s and rule = 'gluten_free'", (dish_id,))[0]


@pytest.mark.parametrize("dish_id", sorted(BATTER_NOT_FIRED))
def test_373_batter_stated_as_starch_gets_no_wheat_flour(built, dish_id):
    """AC-11-96 Not fired [safety: what the owner marked wrongly added]: a batter stated as potato starch, sweet potato
    starch, rice flour or cornstarch gets no `wheat flour`; a dish whose other items fire no rule has a draft equal to
    its relabel grammar (AC-11-55)."""
    url = built["url"]
    names = [i for _, i, _ in _draft_ing(url, dish_id)]
    assert "wheat flour" not in names, f"{dish_id}: {names}"
    _assert_untouched(url, dish_id, ADDED[dish_id][3])


@pytest.mark.parametrize("dish_id", sorted(BATTER_NOT_FIRED))
def test_373_batter_dishes_gluten_status_is_hidden_and_as_expected(built, dish_id):
    """AC-11-96 Statuses [safety]: the draft gluten status is `unknown` or `not_compatible` and nothing else; the two
    dishes with soy sauce stay `not_compatible` through the soy-sauce match (AC-11-85), the others are `unknown`."""
    status, _ = _gluten(built["url"], dish_id)
    assert status in HIDDEN_FOR
    assert status == BATTER_NOT_FIRED[dish_id][3], (dish_id, status)


@pytest.mark.parametrize("dish_id", sorted(BATTER_STILL_FIRED))
def test_373_batter_not_stated_right_before_the_word_still_gets_wheat_flour(built, dish_id):
    """AC-11-96 Still fired (fail safe) [safety]: "thick-battered", "battered deep-fried shrimp", "wheat and starch
    batter", "starch-battered", "a batter of potato starch" and "potato starch and flour batter" still get one
    appended `wheat flour` and a `not_compatible` gluten status. (Passes before #373 too: it guards the exceptions.)"""
    url = built["url"]
    body = [(i, o) for t, i, o in _draft_ing(url, dish_id) if t == "body"]
    assert body.count(("wheat flour", False)) == 1, f"{dish_id}: {body}"
    assert _gluten(url, dish_id)[0] == "not_compatible"


def test_373_flour_and_potato_starch_batter_adds_nothing_and_stays_not_compatible(built):
    """AC-11-96 Still fired, mixed case [safety]: in "flour and potato starch batter" the trigger lies inside the
    exception, so no `wheat flour` is appended; the item's own `flour` is gluten evidence (AC-11-86), so the draft
    gluten status is still `not_compatible` with source `ingredients`."""
    url = built["url"]
    _assert_untouched(url, BATTER_MIXED, ADDED[BATTER_MIXED][3])
    assert _gluten(url, BATTER_MIXED) == ("not_compatible", "ingredients")


@pytest.mark.parametrize("dish_id", sorted(BATTER_REMOVED))
def test_373_batter_exception_dishes_show_removed_by_rule(state, dish_id):
    """AC-11-96 Removal, AC-11-76 [safety]: a dish whose draft lost `wheat flour` through the exceptions shows
    `wheat flour (exception "<phrase>" of item rule "<trigger>")`, so it is a removal dish (AC-11-77)."""
    assert state.removed.get(dish_id) == BATTER_REMOVED[dish_id]


def test_373_chifeng_note_starch_battered_keeps_it_flagged(flagged):
    """AC-11-96 Label check: the item rules also expand the description texts, so a `version_note` saying only
    "starch-battered" still names wheat flour; with no wheat in its draft the dish is flagged (expected)."""
    assert CHIFENG in flagged, sorted(flagged)
    assert any("wheat" in t or "flour" in t for t in flagged[CHIFENG]), flagged[CHIFENG]


def test_373_batter_removal_dishes_switch_only_through_a_per_dish_ok(clone, tmp_path):
    """AC-11-96 Removal, AC-11-77 [safety]: the four over-labelled batter dishes are removal dishes: an `ok` on their
    current hash from a review file without the `removed_by_rule` column (as the 2026-12-27 file) approves nothing;
    on a sheet they are `removed_add` rows (never `sample`) showing their text; the sheet fully marked `ok` with zero
    `wrong` gives each one `owner_review` row and no `sheet` row; after load, `dbt build` and publish they are
    `source = catalog` and their published gluten status is never permissive."""
    cd = _cd()
    st = cd.state_from_db(clone)
    for dish in FOUR_BATTER:
        assert st.removed.get(dish) == BATTER_REMOVED[dish], (dish, st.removed.get(dish))
    hashes = dict(_rows(clone, "select dish_id, draft_sha256 from intermediate.int_composition_draft "
                               "where dish_id = any(%s)", (list(FOUR_BATTER),)))
    old = tmp_path / "old" / cd.DRAFT_DIR
    def shown(i: str) -> dict:  # the row showed the dish's flag, so only the missing column can refuse the ok
        return {"picked_as": "flagged", "label_warn": "; ".join(st.flagged[i])} if i in st.flagged else {}

    _write_review(old, [{"dish_id": i, "draft_sha256": hashes[i], "verdict": "ok", **shown(i)} for i in FOUR_BATTER])
    rows, _ = cd.gate(old, database_url=clone)
    assert {r["dish_id"] for r in rows} & set(FOUR_BATTER) == set(), "an ok without removed_by_rule approved"
    d = tmp_path / "new" / cd.DRAFT_DIR
    path = Path(cd.write_sheet(clone, d, seed=373, max_rows=1000))
    by_id = {r["dish_id"]: r for r in sc.split_sheet(path)[2]}
    for dish in FOUR_BATTER:
        groups = {g.strip() for g in by_id[dish]["picked_as"].split(";")}
        assert "removed_add" in groups and "sample" not in groups, (dish, groups)
        assert by_id[dish]["removed_by_rule"] == BATTER_REMOVED[dish]
    sc.write_marked(path)
    rows, step = cd.gate(d, database_url=clone)
    kinds = sorted((r["dish_id"], r.get("approval_kind")) for r in rows if r["dish_id"] in FOUR_BATTER)
    assert kinds == sorted((i, "owner_review") for i in FOUR_BATTER), step.notes
    staging = Path(shutil.copytree(STAGING_FIXTURES, tmp_path / "stg"))
    with (staging / "composition_draft_approvals.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(cd.APPROVAL_COLUMNS), extrasaction="ignore", lineterminator="\r\n")
        w.writeheader()
        w.writerows(rows)
    load(clone, staging)
    _rebuild_and_publish(clone)
    assert dict(_rows(clone, "select dish_id, source from public.dishes where dish_id = any(%s)",
                      (list(FOUR_BATTER),))) == {i: "catalog" for i in FOUR_BATTER}
    published = dict(_rows(clone, "select dish_id, status::text from public.dish_dietary "
                                  "where rule = 'gluten_free' and dish_id = any(%s)", (list(FOUR_BATTER),)))
    assert published == {i: BATTER_NOT_FIRED[i][3] for i in FOUR_BATTER}, published


# ------------------------------------------------------------------------------- #373: roux, crispy onion (AC-11-97)


@pytest.mark.parametrize("dish_id", sorted([*ROUX_FIRED, OMURICE, "T-AM-US-034/mainland_build_your"]))
def test_373_roux_demi_glace_and_crispy_onion_append_wheat_flour_once(built, dish_id):
    """AC-11-97 Fired [safety]: one `wheat flour` item is appended to the item's tier (once, also with two triggers in
    one item), and the draft gluten status is `not_compatible` with source `ingredients`."""
    url = built["url"]
    body = [(i, o) for t, i, o in _draft_ing(url, dish_id) if t == "body"]
    assert body.count(("wheat flour", False)) == 1, f"{dish_id}: {body}"
    assert _gluten(url, dish_id) == ("not_compatible", "ingredients")


@pytest.mark.parametrize("dish_id", sorted(ROUX_NOT_FIRED))
def test_373_wheat_rice_gluten_free_roux_and_plain_onions_add_nothing(built, dish_id):
    """AC-11-97 Not fired: "dark wheat roux" (inside `wheat roux`), "rice flour roux", "gluten-free roux", "fried onion
    or shallot paste" and "sweet onion" add nothing. The roux rule must be loaded for this to say anything."""
    url = built["url"]
    assert _rows(url, "select 1 from raw.draft_expansion_rules where trigger = 'roux' and scope = 'item'"), \
        "the roux rule is not loaded"
    _assert_untouched(url, dish_id, ADDED[dish_id][3])


# ------------------------------------------------------------------------------- #373: bibim (AC-11-99, Q1)


def test_q1_bibim_naengmyeon_keeps_wheat_with_the_1_3_0_rules(built):
    """AC-11-99 (Q1 default: keep wheat) [safety]: "chewy buckwheat noodles" still gets `wheat` (the noodle rule's
    mixed case) and the draft gluten status is `not_compatible`. Passes before #373 too: it guards the round."""
    url = built["url"]
    assert ("body", "wheat", False) in _draft_ing(url, BIBIM)
    assert _gluten(url, BIBIM)[0] == "not_compatible"


# ------------------------------------------------------------------------------- #373: the strict direction


@pytest.fixture(scope="module")
def after373(built, tmp_path_factory):
    """A clone of the built scenario, drafted twice: `before` with the 1.2.1 rules (the batter exceptions emptied and
    the five new rules deleted from raw.draft_expansion_rules) and no fixture correction; `after` with the seed rules
    file (1.3.0) and the corrections file reloaded by `flavor-pipeline load` plus the two fixture corrections."""
    cd = _cd()
    name, url = _new_db(built["admin"], "r373", template=built["name"])
    try:
        with psycopg.connect(url, autocommit=True) as c:
            c.execute("update raw.draft_expansion_rules set exceptions = '{}'::text[] "
                      "where scope = 'item' and trigger in ('batter', 'battered')")
            c.execute("delete from raw.draft_expansion_rules where scope = 'item' and trigger = any(%s)",
                      (list(NEW_TRIGGERS),))
        _rebuild_and_publish(url)
        before = {"status": _status(url), "hash": dict(_rows(
            url, "select dish_id, draft_sha256 from intermediate.int_composition_draft"))}
        seed = json.loads((REPO / "data/seed/relabel_corrections.json").read_text(encoding="utf-8"))
        corrections = tmp_path_factory.mktemp("r373") / "relabel_corrections.json"
        corrections.write_text(json.dumps({**seed, "corrections": [*seed["corrections"], *FIXTURE_CORRECTIONS]}),
                               encoding="utf-8")
        load(url, STAGING_FIXTURES, relabel_corrections_path=corrections)
        _rebuild_and_publish(url)
        after = {"status": _status(url), "hash": dict(_rows(
            url, "select dish_id, draft_sha256 from intermediate.int_composition_draft"))}
        yield {"url": url, "before": before, "after": after, "state": cd.state_from_db(url)}
    finally:
        _drop(built["admin"], name)


def _changes(after373) -> tuple[set, set, list]:
    s0, s1 = after373["before"]["status"], after373["after"]["status"]
    tightened, relaxed, other = set(), set(), []
    for k in sorted(set(s0) | set(s1)):
        a, b = s0.get(k), s1.get(k)
        if a == b:
            continue
        if (a, b) == ("unknown", "not_compatible"):
            tightened.add(k)
        elif (a, b) == ("not_compatible", "unknown"):
            relaxed.add(k)
        else:
            other.append((k, a, b))
    return tightened, relaxed, other


def test_373_strict_direction_only_removal_dishes_become_more_permissive(after373):
    """AC-11-55, AC-11-96, AC-11-98, AC-11-101 proof 4 [safety]: from the 1.2.1 drafts to the 1.3.0 drafts plus the
    correction, no draft row is permissive; every changed status is `unknown` -> `not_compatible` (only `gluten_free`,
    added wheat flour) or `not_compatible` -> `unknown`; a status moves toward permissive only on a removal dish (a
    non-blank `removed_by_rule`), which switches only through a per-dish owner `ok` (AC-11-77). The relaxed rows are the
    batter exception dishes (gluten) and the corrected salmon (soy; its gluten too, because the removed `soy` was a
    soy-sauce match, AC-11-85)."""
    s1 = after373["after"]["status"]
    assert [k for k, v in s1.items() if v in PERMISSIVE] == []
    tightened, relaxed, other = _changes(after373)
    assert other == [], other
    removed = after373["state"].removed
    assert sorted({d for d, _ in relaxed} - set(removed)) == [], \
        "a draft status became more permissive on a dish that is not a removal dish (no per-dish review)"
    assert {r for _, r in tightened} <= {"gluten_free"}, sorted(tightened)
    # AC-11-98, AC-11-101 4 (b) (rewritten 2026-12-30): the salmon moves in soy_free and gluten_free
    expected = {(d, "gluten_free") for d in (HARBIN, KETCHUP, "T-B373-SWEET/ref", "T-B373-RICE/ref",
                                            "T-B373-CORN/ref")} | {(SALMON, "soy_free"), (SALMON, "gluten_free")}
    assert relaxed == expected, {"missing": sorted(expected - relaxed), "extra": sorted(relaxed - expected)}
    gained = {(d, "gluten_free") for d in [*ROUX_FIRED, OMURICE, "T-AM-US-034/mainland_build_your"]}
    assert gained <= tightened, sorted(gained - tightened)


def test_373_sheet_wide_pass_switches_no_relaxed_dish(after373, tmp_path):
    """AC-11-77, AC-11-56 Switch [safety]: a default-size sheet (10 rows: the commons and the sample, no capped slot),
    fully marked `ok`, passes the sheet-wide pass, yet writes no approval row of either kind for a dish whose status
    became more permissive: each waits for its own `ok` on a row that shows its `removed_by_rule`."""
    cd = _cd()
    _, relaxed, _ = _changes(after373)
    relaxed_dishes = {d for d, _ in relaxed} | {HARBIN, KETCHUP, SALMON}
    d = tmp_path / cd.DRAFT_DIR
    path = Path(cd.write_sheet(after373["url"], d, seed=373))
    on_sheet = {r["dish_id"] for r in sc.split_sheet(path)[2]}
    assert not on_sheet & relaxed_dishes, sorted(on_sheet & relaxed_dishes)
    sc.write_marked(path)
    rows, step = cd.gate(d, database_url=after373["url"])
    assert step.notes.get("status") == "approved", step.notes
    assert sorted({r["dish_id"] for r in rows} & relaxed_dishes) == []


def test_q1_bibim_draft_hash_is_unchanged_by_the_373_fix(after373):
    """AC-11-99 (Q1 default: keep wheat) [safety]: no exception, correction or rule of this round touches bibim's
    draft: its `draft_sha256` is the same under 1.2.1 and 1.3.0, so its recorded `wrong` keeps blocking that hash."""
    assert after373["after"]["hash"][BIBIM] == after373["before"]["hash"][BIBIM]


# ------------------------------------------------------------------------------- #373: salmon (AC-11-98, Q2)


def test_q2_salmon_without_the_correction_has_soy_and_is_not_compatible(built):
    """AC-11-98 Tests (Q2): without the entry the delivered name's `teriyaki` (a soy hidden form) adds `soy` to `body`
    and the draft soy status is `not_compatible`. Passes before #373 too: it is the baseline of the next test."""
    url = built["url"]
    assert ("body", "soy", False) in _draft_ing(url, SALMON)
    assert _status(url)[(SALMON, "soy_free")] == "not_compatible"


def test_q2_salmon_shioyaki_correction_drops_soy_and_shows_the_removal(after373):
    """AC-11-98 Draft, AC-11-76 (Q2 default: rename) [safety]: with the correction the dish is named "Salmon shioyaki"
    in dim_dish, its draft has no `soy` item, its draft soy status is `unknown`, its `draft_sha256` changed, and its
    `removed_by_rule` is `soy (name corrected: "Salmon shioyaki / salmon teriyaki" -> "Salmon shioyaki")`, so it is a
    removal dish; its version_note still names teriyaki, so it stays flagged."""
    url = after373["url"]
    names = _rows(url, "select canonical_name from marts.dim_dish where dish_id = %s", (SALMON,))
    assert names == [(SALMON_CORRECTED,)], names
    assert "soy" not in [i for _, i, _ in _draft_ing(url, SALMON)]
    assert after373["after"]["status"][(SALMON, "soy_free")] == "unknown"
    # AC-11-98 (rewritten 2026-12-30): the removed `soy` was a soy-sauce match (AC-11-85), so gluten is `unknown` too
    assert after373["after"]["status"][(SALMON, "gluten_free")] == "unknown"
    assert after373["after"]["hash"][SALMON] != after373["before"]["hash"][SALMON]
    st = after373["state"]
    assert st.removed.get(SALMON) == SALMON_REMOVED, st.removed.get(SALMON)
    assert SALMON in st.flagged, "the version_note names teriyaki: the dish stays flagged"


def test_373_correction_that_removes_no_ingredient_adds_nothing_to_removed_by_rule(after373):
    """AC-11-76 (#373): a correction whose new name removes no ingredient (like the 2026-12-27 `Gejang` entry) leaves
    `removed_by_rule` blank and the draft hash unchanged."""
    url = after373["url"]
    assert _rows(url, "select canonical_name from marts.dim_dish where dish_id = %s",
                 (RENAMED,)) == [("Fixture renamed plain dish",)]
    assert after373["state"].removed.get(RENAMED, "") == ""
    assert after373["after"]["hash"][RENAMED] == after373["before"]["hash"][RENAMED]


def test_q2_seed_correction_reason_and_issue_are_loaded(built):
    """AC-11-98 Tests, spec rule 4 (Q2): after the load the seed file's EA-JP-N001/ref entry is a row of
    raw.relabel_corrections with non-null `reason` and `issue` and canonical_name "Salmon shioyaki"."""
    rows = _rows(built["url"], "select canonical_name, reason, issue from raw.relabel_corrections "
                               "where dish_id = 'EA-JP-N001/ref'")
    assert len(rows) == 1, rows
    name, reason, issue = rows[0]
    assert name == SALMON_CORRECTED and reason and issue == "#373"


# ------------------------------------------------------------------------------- #373 round 3: delivered-name drafts
# (AC-11-76 Delivered-name drafts, spec rule 4)

DELIVERED_MODEL = "int_composition_draft_delivered"
DELIVERED_NOT_NULL = ("dish_id", "delivered_canonical_name", "canonical_name", "flavour_grammar_delivered")


def _yml_columns(path: Path, model: str) -> dict[str, list]:
    import yaml

    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    m = next((x for x in doc.get("models") or [] if x.get("name") == model), None)
    assert m is not None, f"{path.name} has no model {model}"
    return {c["name"]: [t if isinstance(t, str) else next(iter(t)) for t in (c.get("data_tests") or c.get("tests")
                                                                              or [])]
            for c in m.get("columns") or []}


def test_373_delivered_model_yml_has_error_not_null_tests():
    """AC-11-76 Delivered-name drafts: `dish_id`, `delivered_canonical_name`, `canonical_name` and
    `flavour_grammar_delivered` of intermediate.int_composition_draft_delivered have dbt `not_null` tests, and its yml
    documents `delivered_variant_label` and `variant_label`; the yml of stg_relabel__dishes documents its
    `delivered_canonical_name` and `delivered_variant_label` columns."""
    cols = _yml_columns(REPO / "pipeline/dbt/models/intermediate/_int_draft.yml", DELIVERED_MODEL)
    for c in DELIVERED_NOT_NULL:
        assert "not_null" in cols.get(c, []), (c, cols.get(c))
    assert {"delivered_variant_label", "variant_label"} <= set(cols), sorted(cols)
    stg = _yml_columns(REPO / "pipeline/dbt/models/staging/_stg_relabel.yml", "stg_relabel__dishes")
    assert {"delivered_canonical_name", "delivered_variant_label"} <= set(stg), sorted(stg)


def test_373_delivered_columns_null_rates(after373):
    """AC-11-76 Delivered-name drafts, spec rule 4: after the build the model has a row for the corrected fixture
    dishes; the not-null columns are never null; `delivered_variant_label` and `variant_label` are null exactly where
    the label is blank (no empty string), in the model and in stg_relabel__dishes; stg's `delivered_canonical_name` is
    never null."""
    url = after373["url"]
    rows = _rows(url, f"select dish_id, {', '.join(DELIVERED_NOT_NULL[1:])}, delivered_variant_label, variant_label "
                      f"from intermediate.{DELIVERED_MODEL}")
    assert {r[0] for r in rows} >= {SALMON, RENAMED}, rows
    for r in rows:
        assert all(v is not None for v in r[:4]), r
        assert r[4] != "" and r[5] != "", r
    stg = _rows(url, "select count(*) filter (where delivered_canonical_name is null), "
                     "count(*) filter (where delivered_variant_label = ''), count(*) from staging.stg_relabel__dishes")
    assert stg[0][:2] == (0, 0) and stg[0][2] > 0, stg


# ------------------------------------------------------------------------------- #373 round 3: Later wrong (AC-11-67)
#
# One clone, one build. The fixture corrections are loaded (for the missing-model case). Times: T0 < T1 < T2 < T3.
# - A (TANGSUYUK): owner_review approval at its current hash H0 at T0, then a recorded `wrong` at another hash H1 at T1:
#   the #373 case (the 1.3.0 rules brought the draft back to the approved H0). Never switches.
# - B (RICE): approval at T0, then a refused-file `wrong` row at H1 at T1. Never switches.
# - C (CORN): approval at T0, then a refused-file `wrong` row with a null hash at T1, released (AC-11-88) by an owner
#   verdict on the dish at T2. Never switches (the refused row is still a later `wrong`).
# - D (SWEET): `wrong` at H1 at T1, then a new per-dish approval at H0 at T2. Switches.
# - E (F1, a still-fired dish): approval and `wrong` (another hash) of the same run, equal times T1. Switches.
# Every approval's review id also has a verdict row with review_file `spot_check_composition.csv`, so it is not an
# expected review file (AC-11-68) and the gate runs.

T0, T1, T2, T3 = ("2026-12-27 12:00:00+00", "2026-12-29 12:00:00+00", "2026-12-30 12:00:00+00",
                  "2026-12-31 12:00:00+00")
# one-row concepts only: switching one of the three Guo bao rou rows alone would leave its concept without a catalog
# common version (assert_dim_dish_one_catalog_common_version_per_concept); E is a non-removal still-fired dish
LW_A, LW_B, LW_C, LW_D, LW_E = TANGSUYUK, "T-B373-RICE/ref", "T-B373-CORN/ref", "T-B373-SWEET/ref", "T-B373-F1/ref"
H_OTHER = "c" * 64


def _rid(*parts: str) -> str:
    return hashlib.sha256("|".join(parts).encode()).hexdigest()


def _approve(c, dish: str, at: str) -> None:
    lv, h = c.execute("select label_version, draft_sha256 from intermediate.int_composition_draft where dish_id = %s",
                      (dish,)).fetchone()
    rid = _rid("approval", dish, at)
    c.execute("insert into raw.composition_owner_reviews (dish_id, draft_sha256, verdict, review_id, review_file, "
              "recorded_at, source) values (%s, %s, 'ok', %s, 'spot_check_composition.csv', %s, 'composition_draft')",
              (dish, h, rid, at))
    c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, sheet_sha256, "
              "approved_at, approval_kind, review_id) values (%s, %s, %s, %s, %s, 'owner_review', %s)",
              (dish, lv, h, rid, at, rid))


def _wrong(c, dish: str, at: str, h: str = H_OTHER) -> None:
    c.execute("insert into raw.composition_owner_reviews (dish_id, draft_sha256, verdict, review_id, review_file, "
              "recorded_at, source) values (%s, %s, 'wrong', %s, 'spot_check_composition.csv', %s, "
              "'composition_draft')", (dish, h, _rid("wrong", dish, at), at))


def _refused(c, dish: str, at: str, h: str | None) -> None:
    c.execute("insert into raw.composition_refused_wrongs (dish_id, marked_sha256, refused_file_sha256, review_file, "
              "refusal_reason, recorded_at, source) values (%s, %s, %s, "
              "'spot_check_composition_owner_reviewed_2026-12-29.csv', 'refused: test', %s, 'composition_draft')",
              (dish, h, _rid("refused", dish, at), at))


@pytest.fixture(scope="module")
def later_wrong(built, tmp_path_factory):
    """Runs every step of the Later wrong and missing-model cases on one clone and records what each step saw."""
    cd = _cd()
    tmp = tmp_path_factory.mktemp("lw373")
    name, url = _new_db(built["admin"], "lw373", template=built["name"])
    out: dict = {"url": url}
    try:
        seed = json.loads((REPO / "data/seed/relabel_corrections.json").read_text(encoding="utf-8"))
        corrections = tmp / "relabel_corrections.json"
        corrections.write_text(json.dumps({**seed, "corrections": [*seed["corrections"], *FIXTURE_CORRECTIONS]}),
                               encoding="utf-8")
        # no rebuild here: the corrections touch only SALMON and RENAMED, so A-E keep the hashes the approvals use;
        # the one build below applies the corrections and the approvals together
        load(url, STAGING_FIXTURES, relabel_corrections_path=corrections)
        with psycopg.connect(url, autocommit=True) as c:
            _approve(c, LW_A, T0)
            _wrong(c, LW_A, T1)
            _approve(c, LW_B, T0)
            _refused(c, LW_B, T1, H_OTHER)
            _approve(c, LW_C, T0)
            _refused(c, LW_C, T1, None)
            c.execute("insert into raw.composition_owner_reviews (dish_id, draft_sha256, verdict, review_id, "
                      "review_file, recorded_at, source) values (%s, %s, 'ok', %s, 'spot_check_composition.csv', %s, "
                      "'composition_draft')", (LW_C, "d" * 64, _rid("release", LW_C), T2))
            _wrong(c, LW_D, T1)
            _approve(c, LW_D, T2)
            _approve(c, LW_E, T1)
            _wrong(c, LW_E, T1)
        _rebuild_and_publish(url)
        out["sources"] = dict(_rows(url, "select dish_id, source from public.dishes where dish_id = any(%s)",
                                    ([LW_A, LW_B, LW_C, LW_D, LW_E],)))
        st = cd.state_from_db(url)
        out["owner_approved"] = set(st.owner_approved)
        path = Path(cd.write_sheet(url, tmp / "sheet" / cd.DRAFT_DIR, seed=373, max_rows=1000))
        out["sheet"] = {r["dish_id"]: r for r in sc.split_sheet(path)[2]}
        # assert_no_switch_on_wrong_verdict on a copy where a voided dish is switched: D is catalog now; a `wrong` of
        # D recorded later (T3) voids its approval, and dim_dish is not rebuilt
        with psycopg.connect(url, autocommit=True) as c:
            _wrong(c, LW_D, T3)
        out["assert_rc"] = run_dbt(["test", "--select", "assert_no_switch_on_wrong_verdict"], url)
        # Missing model (AC-11-76): an applied name correction (the fixture salmon) and the model table dropped
        with psycopg.connect(url, autocommit=True) as c:
            c.execute(f"drop table if exists intermediate.{DELIVERED_MODEL} cascade")
            c.execute(f"drop view if exists intermediate.{DELIVERED_MODEL} cascade")
        plain = sc.PLAIN
        h_plain = _rows(url, "select draft_sha256 from intermediate.int_composition_draft where dish_id = %s",
                        (plain,))[0][0]
        d = tmp / "mm" / cd.DRAFT_DIR
        _write_review(d, [{"dish_id": plain, "draft_sha256": h_plain, "verdict": "ok"}])
        rows, step = cd.gate(d, database_url=url)
        out["mm_rows"], out["mm_notes"] = rows, json.dumps(getattr(step, "notes", {}), default=str).lower()
        ext = tmp / "mm_ext"
        try:
            out["mm_sheet_rc"] = cd.main(["sheet", "--external-dir", str(ext), "--database-url", url])
        except SystemExit as e:  # argparse-style exits count as the exit code
            out["mm_sheet_rc"] = e.code
        out["mm_sheet_written"] = (ext / cd.DRAFT_DIR / cd.SHEET_FILE).exists()
        yield out
    finally:
        _drop(built["admin"], name)


def _groups_of(row: dict) -> set[str]:
    return {g.strip() for g in (row.get("picked_as") or "").split(";") if g.strip()}


@pytest.mark.parametrize("dish", [LW_A, LW_B, LW_C])
def test_373_later_wrong_voids_an_older_approval_in_dbt(later_wrong, dish):
    """AC-11-67 Later wrong [safety] (#373 safety review round 3): an approval on the dish's current hash H0, loaded
    before a `wrong` of the dish at another hash recorded later (A: raw.composition_owner_reviews; B: a refused-file
    row with a hash; C: a refused-file row with a null hash, released since), never switches it: after `dbt build`
    and publish it is still `relabel_pending`."""
    assert later_wrong["sources"][dish] == "relabel_pending", later_wrong["sources"]


@pytest.mark.parametrize("dish", [LW_A, LW_B, LW_C])
def test_373_later_wrong_voids_an_older_approval_in_the_gate(later_wrong, dish):
    """AC-11-67 Later wrong [safety]: the gate does not count the voided approval as an approved dish, so the dish is
    on the next sheet as a removal dish (`removed_add`) waiting for a new per-dish `ok`."""
    assert dish not in later_wrong["owner_approved"]
    row = later_wrong["sheet"].get(dish)
    assert row is not None, f"{dish} is not on the sheet"
    assert "removed_add" in _groups_of(row), row["picked_as"]


def test_373_later_wrong_puts_the_h0_dish_on_the_sheet_as_wrong_fixed(later_wrong):
    """AC-11-67 Later wrong Example, AC-11-100: the #373 case (approved at H0, `wrong` at H1 later, back at H0) is on
    the next sheet as `wrong_fixed` and `removed_add`."""
    row = later_wrong["sheet"].get(LW_A)
    assert row is not None and {"wrong_fixed", "removed_add"} <= _groups_of(row), row


def test_373_approval_after_the_latest_wrong_still_switches(later_wrong):
    """AC-11-67 Later wrong: an approval recorded in a run after the dish's latest `wrong` (a new per-dish `ok` on H0)
    switches it. (Passes before round 3 too: it guards the rule from reaching too far.)"""
    assert later_wrong["sources"][LW_D] == "catalog"


def test_373_approval_and_wrong_with_equal_times_the_approval_counts(later_wrong):
    """AC-11-67 Later wrong: an approval and a `wrong` on another hash with equal times (one run): the approval
    switches the dish. (Passes before round 3 too: guard.)"""
    assert later_wrong["sources"][LW_E] == "catalog"


def test_373_assert_no_switch_fails_when_a_voided_dish_is_switched(later_wrong):
    """AC-11-67 Later wrong: `assert_no_switch_on_wrong_verdict` fails on a copy where a `source = catalog` dish's only
    matching approval is voided by a later `wrong` (the dish switched, then a `wrong` at another hash recorded later,
    no rebuild)."""
    assert later_wrong["assert_rc"] != 0


def test_373_missing_delivered_model_gate_fails_closed(later_wrong):
    """AC-11-76 Missing model [safety]: with an applied name correction and intermediate.int_composition_draft_delivered
    missing, the gate approves nothing (not even an `ok` on an unrelated dish's current hash) and reports
    `removed_unknown`."""
    assert later_wrong["mm_rows"] == [], later_wrong["mm_rows"]
    assert "removed_unknown" in later_wrong["mm_notes"], later_wrong["mm_notes"]


def test_373_missing_delivered_model_sheet_exits_1(later_wrong):
    """AC-11-76 Missing model [safety]: the `sheet` command writes no sheet and exits 1."""
    assert later_wrong["mm_sheet_rc"] == 1
    assert not later_wrong["mm_sheet_written"]
