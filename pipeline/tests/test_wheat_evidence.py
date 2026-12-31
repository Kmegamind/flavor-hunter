"""Ingredient evidence [safety]: #327 (wheat) and Batch B (#379 soy sauce, #376 gluten grains and flour, #391 meat,
fish, dairy, vegetarian, vegan and halal). AC-11-13 (the one evidence rule), AC-11-80, AC-11-81 (rewritten), AC-11-85,
AC-11-86, AC-11-87, AC-11-55 (no draft_sha256 changes).

Three parts:

- The seed file `data/seed/dietary/wheat_evidence.csv` (dbt seed `wheat_evidence`, schema `seeds`; the #327 name is
  kept, D1): its 106 rows in four kinds (18 `term`, 2 `sauce_term`, 18 `sauce_context`, 68 `exception`; #399 added
  `wheaten`, AC-11-93), its data-source rules, `seed-paths`, all columns text, the lexicon file changed only by
  `wheaten` (1.2.0) and no SQL, Python or TypeScript naming a gluten evidence phrase.
- One throwaway database (`fh_test_*`): the staging fixtures, invented catalog dishes (CATALOG, inserted into
  `raw.catalog_dishes`, every rule labelled `unknown` unless the case says otherwise) and the synthetic relabel
  delivery of draft_scenario.py plus invented pending dishes (DRAFT), then one `dbt build` and the publish. Checks the
  catalog and draft rows of every evidence rule, `derived_from`, the seed table, the dbt tests (clean and on broken
  copies), the warn test of AC-11-85, the AC-11-09 gate and the export the eligibility tests read.
- A snapshot of the same scenario built by the code before Batch B (fixtures/wheat_evidence/before_batch_b.json,
  written on 2026-12-29 by `test_write_before_snapshot` below from commit 3a85cdc, the #327 code, with
  FH_WRITE_BEFORE_SNAPSHOT=1): every catalog and draft dietary row, every draft_sha256 and every published status.
  After Batch B the only changes allowed are rows going from `unknown` (label) to `not_compatible` (ingredients),
  exactly where the Python reference finds a required match, and (since #399, AC-11-94) labelled `omit_on_request`
  rows with a required match going to `not_compatible` (ingredients); no draft_sha256 changes.

The reference matchers are the Python lexicon matcher (flavor_pipeline.lexicon, matching rules 1-3): for gluten over
the seed file's own rows plus the lexicon's gluten exceptions (`gluten_evidence`), for the other twelve rules
`lexicon.match_rules` (a definite match; for peanut, tree nut and sesame also no free-from phrase of the rule in the
item, AC-11-90 and AC-11-91, nut_sesame_reference.py; #394). Synthetic data only (T-W*, T-S*, T-G*, T-E* ids).
"""

from __future__ import annotations

import copy
import csv
import hashlib
import json
import os
import re
import subprocess
import uuid
from functools import cache
from pathlib import Path

import draft_scenario as sc
import list_item_reference as lr
import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from nut_sesame_reference import NUT_SESAME_RULES, nut_sesame_evidence
from psycopg import sql
from test_relabel_catalog_safety import _admin_url, _relabel

from flavor_pipeline import lexicon as lx
from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import DBT_DIR, run_dbt, target_dir
from flavor_pipeline.export_catalog import export_catalog
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate
from flavor_pipeline.normalize import norm

HERE = Path(__file__).parent
REPO = HERE.parents[1]
SEED_FILE = REPO / "data" / "seed" / "dietary" / "wheat_evidence.csv"
LEXICON_FILE = REPO / "data" / "seed" / "ingredient_lexicon.json"
EXPANSION_FILE = REPO / "data" / "seed" / "draft_expansion_rules.json"
# sha256 of data/seed/ingredient_lexicon.json version 1.1.0 (main before #327, commit 1631884, unchanged until #399).
# AC-11-93 (#399): the lexicon becomes 1.2.0, and the only difference from 1.1.0 is the gluten term `wheaten` and the
# version; LEXICON_1_1_0_FILE is a byte copy of 1.1.0 (checked against this sha256) for that comparison.
LEXICON_SHA256 = "f4b8ca167f7c6bd6ce1cda74397609185ad7adee5ad057ca2d5c0d6bfce4941a"
LEXICON_1_1_0_FILE = HERE / "fixtures" / "lexicon_1_1_0" / "ingredient_lexicon.json"


def assert_lexicon_is_1_1_0_plus_wheaten() -> None:
    """AC-11-93, AC-11-105 Where it applies 4 (#412): data/seed/ingredient_lexicon.json is version 1.3.0 and equals
    1.1.0 (parsed) except that the `gluten` rule's `terms` also hold `wheaten` (once, #399), `version` is 1.3.0 and
    `matching` rule 3 says the shield applies only within one list item and cites AC-11-105 (#412); nothing else
    changes (no term, hidden form, may-contain entry, exception or skip synonym)."""
    assert hashlib.sha256(LEXICON_1_1_0_FILE.read_bytes()).hexdigest() == LEXICON_SHA256, "the 1.1.0 copy changed"
    old = json.loads(LEXICON_1_1_0_FILE.read_text(encoding="utf-8"))
    new = json.loads(LEXICON_FILE.read_text(encoding="utf-8"))
    assert old["version"] == "1.1.0"
    assert new["version"] == "1.3.0"
    assert len(new["matching"]) == len(old["matching"])
    assert new["matching"][2] != old["matching"][2] and "AC-11-105" in new["matching"][2], (
        "matching rule 3 must cite AC-11-105 (the shield applies only within one list item)")
    assert "list item" in new["matching"][2]
    assert [m for i, m in enumerate(new["matching"]) if i != 2] == [m for i, m in enumerate(old["matching"]) if i != 2]
    terms = new["rules"]["gluten"]["terms"]
    assert terms.count("wheaten") == 1, "`wheaten` must be one `terms` entry of the gluten rule"
    assert [t for t in terms if t != "wheaten"] == old["rules"]["gluten"]["terms"]
    rest_new = copy.deepcopy(new)
    rest_old = copy.deepcopy(old)
    for doc in (rest_new, rest_old):
        doc.pop("version")
        doc.pop("matching")
        doc["rules"]["gluten"]["terms"] = [t for t in doc["rules"]["gluten"]["terms"] if t != "wheaten"]
    assert rest_new == rest_old, "the lexicon changed in more than the `wheaten` term and the version"
BEFORE_FILE = HERE / "fixtures" / "wheat_evidence" / "before_batch_b.json"
SEED_NODE = "seed.flavor_hunter.wheat_evidence"
SEED_TEST = "assert_wheat_evidence_seed_valid"
TWO_WAY_TEST = "assert_gluten_wheat_evidence_two_way"
NINE_RULES_TEST = "assert_new_rules_unknown_unless_evidence"
WARN_TEST = "warn_gluten_compatible_with_soy_sauce_match"
GATE = "assert_no_compatible_with_required_lexicon_hit"

# ------------------------------------------------------------------------------- the seed rows (AC-11-80, -85, -86)
TERMS_327 = {"wheat"}
EXCEPTIONS_327 = {"gluten free wheat", "wheat free", "without wheat", "no wheat", "non wheat", "saracen wheat"}
TERMS_85 = {"shoyu"}
TERMS_93 = {"wheaten"}  # AC-11-93 (#399)
SAUCE_TERMS_85 = {"soy", "soya"}
SAUCE_CONTEXTS_85 = {"sauce", "brine", "glaze", "glazed", "tare", "marinade", "marinated", "braise", "braised",
                     "braising", "dressing", "dip", "dipping", "baste", "seasoning", "seasoned", "light soy",
                     "dark soy"}
EXCEPTIONS_85 = {"soy milk", "soy bean", "soy protein", "soy chunk", "soy curl", "soy yogurt", "soy yoghurt",
                 "soy cream", "soy nut", "soy sprout", "soy lecithin", "soy oil", "soy mince", "soy cheese",
                 "soy meat", "soy puff", "soy pulp", "soy free", "no soy", "without soy", "gluten free soy",
                 "wheat free soy", "soya milk", "soya bean", "soya chunk"}
TERMS_86 = {"barley", "rye", "spelt", "farro", "einkorn", "emmer", "kamut", "triticale", "semolina", "durum",
            "bulgur", "couscous", "freekeh", "seitan", "flour"}
EXCEPTIONS_86 = {"gluten free flour", "bean flour", "chestnut flour", "acorn flour", "arrowroot flour",
                 "lotus root flour", "quinoa flour", "oat flour", "nut flour", "lentil flour", "masa flour",
                 "besan flour", "glutinous flour", "chinese pearl barley", "cauliflower couscous",
                 "gluten free couscous"}
# AC-11-84 Seed rows (#387): the 21 lexicon gluten exceptions that contain `flour` or `couscous`
EXCEPTIONS_84 = {"rice flour", "corn flour", "chickpea flour", "gram flour", "almond flour", "coconut flour",
                 "tapioca flour", "potato flour", "cassava flour", "buckwheat flour", "sorghum flour", "millet flour",
                 "teff flour", "manioc flour", "maize flour", "yam flour", "plantain flour", "banana flour",
                 "soybean flour", "soy flour", "millet couscous"}
SPEC_ROWS = ({("term", p) for p in TERMS_327 | TERMS_85 | TERMS_86 | TERMS_93}
             | {("sauce_term", p) for p in SAUCE_TERMS_85}
             | {("sauce_context", p) for p in SAUCE_CONTEXTS_85}
             | {("exception", p) for p in EXCEPTIONS_327 | EXCEPTIONS_85 | EXCEPTIONS_86 | EXCEPTIONS_84})
# AC-11-80 counts (rewritten for #399: 106 rows, 18 terms; #387: 105 rows, 17 terms, 68 exceptions; before 84 rows,
# 47 exceptions)
SPEC_COUNTS = {"term": 18, "sauce_term": 2, "sauce_context": 18, "exception": 68}
SPEC_TOTAL = 106
KINDS = tuple(SPEC_COUNTS)

STATUS_COLUMNS = {
    "vegetarian": "veg_status", "vegan": "vegan_status", "gluten_free": "gluten_status", "dairy_free": "dairy_status",
    "peanut_free": "peanut_status", "tree_nut_free": "treenut_status", "sesame_free": "sesame_status",
    "fish_free": "fish_status", "pork_free": "pork_status", "halal": "halal_status",
    "shellfish_free": "shellfish_status", "egg_free": "egg_status", "soy_free": "soy_status",
}
# AC-11-13: the twelve rules whose evidence is a definite lexicon match, with their lexicon keys (peanut, tree nut and
# sesame added by AC-11-90, #394: their evidence also needs no free-from phrase of the rule in the item, AC-11-91)
LEXICON_EVIDENCE = {"shellfish_free": "shellfish", "egg_free": "egg", "soy_free": "soy", "pork_free": "pork",
                    "halal": "halal", "fish_free": "fish", "dairy_free": "dairy", "vegetarian": "veg",
                    "vegan": "vegan", **NUT_SESAME_RULES}
SIX_RULES = ("pork_free", "halal", "fish_free", "dairy_free", "vegetarian", "vegan")  # AC-11-87
NUT_SESAME = tuple(NUT_SESAME_RULES)  # AC-11-90 (#394): peanut_free, tree_nut_free, sesame_free
CATALOG_TEMPLATE = "T-9/ref"  # a China main with a country code
NC = "not_compatible"
# AC-11-13, AC-11-94 (#399): the labelled statuses that required ingredient evidence turns into not_compatible
EVIDENCE_LABELS = ("unknown", "omit_on_request")


def _item(ingredient: str, optional: bool = False) -> dict:
    out: dict = {"ingredient": ingredient, "prominence": 0.6, "drives": ["umami"]}
    if optional:
        out["optional"] = True
    return out


def _g(body: list[str], accent: list[dict] | None = None) -> dict:
    return {"base": [_item("salt")], "body": [_item(i) for i in body], "accent": accent or []}


# ------------------------------------------------------------------------------- catalog cases
# dish_id -> (grammar, label overrides {rule: status}, hidden_ingredient_risks, column overrides,
#             expected {rule: (status, source, derived_from)})
# derived_from of a `label` row is the catalog column it came from (macro dietary_derived). Rules not named in the
# expected dict are checked by the Python reference tests.


def _flip(derived_from: str) -> tuple[str, str, str]:
    return (NC, "ingredients", derived_from)


def _kept(rule: str, status: str = "unknown") -> tuple[str, str, str]:
    return (status, "label", STATUS_COLUMNS[rule])


def _gl(expected: tuple[str, str, str]) -> dict:
    return {"gluten_free": expected}


KEPT_G = _kept("gluten_free")
CATALOG: dict[str, tuple[dict, dict, str | None, dict, dict]] = {}


def _case(dish_id: str, grammar: dict, expected: dict, labels: dict | None = None, risks: str | None = None,
          columns: dict | None = None) -> None:
    assert dish_id not in CATALOG
    CATALOG[dish_id] = (grammar, labels or {}, risks, columns or {}, expected)


# --- #327 wheat (AC-11-80 bullet 4, AC-11-81), unchanged
_case("T-W01/ref", _g(["wheat noodles"]), _gl(_flip("wheat noodles")))
_case("T-W02/ref", _g(["wheat-starch noodles"]), _gl(_flip("wheat-starch noodles")))
_case("T-W03/ref", _g(["whole wheat bigoli"]), _gl(_flip("whole wheat bigoli")))
_case("T-W04/ref", _g(["buckwheat wheat pasta ribbons"]), _gl(_flip("buckwheat wheat pasta ribbons")))
_case("T-W05/ref", _g(["green wheat freekeh"]), _gl(_flip("green wheat freekeh")))
# two wheat items and a gluten word that is no evidence (udon): derived_from lists only the evidence items, sorted
_case("T-W06/ref", _g(["whole wheat bread", "udon", "wheat noodles"]), _gl(_flip("wheat noodles; whole wheat bread")))
_case("T-W10/ref", _g(["buckwheat"]), _gl(KEPT_G))
_case("T-W11/ref", _g(["buckwheat soba noodles"]), _gl(KEPT_G))
_case("T-W12/ref", _g(["wheatgrass"]), _gl(KEPT_G))
_case("T-W13/ref", _g(["gluten-free wheat starch"]), _gl(KEPT_G))
_case("T-W14/ref", _g(["wheat-free tamari"]), _gl(KEPT_G))
_case("T-W15/ref", _g(["tamari (without wheat)"]), _gl(KEPT_G))
_case("T-W16/ref", _g(["tamari, no wheat"]), _gl(KEPT_G))
_case("T-W17/ref", _g(["non-wheat crackers"]), _gl(KEPT_G))
_case("T-W18/ref", _g(["saracen wheat porridge"]), _gl(KEPT_G))
_case("T-W20/ref", _g(["rice"], [_item("wheat flour (in some)", optional=True)]), _gl(KEPT_G))
_case("T-W21/ref", _g(["rice"]), _gl(KEPT_G), risks="May contain wheat.")
# only gluten words that are no evidence (AC-11-80 bullet 5)
for _n, _word in enumerate(("udon", "bread", "noodle", "ramen", "pasta", "malt", "teriyaki", "oats", "oat"), 22):
    _case(f"T-W{_n}/ref", _g([_word]), _gl(KEPT_G))
# labelled statuses other than unknown are kept (AC-11-13)
_case("T-W40/ref", _g(["wheat noodles"]), _gl(_kept("gluten_free", "variant_only")),
      labels={"gluten_free": "variant_only"})
_case("T-W41/ref", _g(["wheat noodles"]), _gl(_kept("gluten_free", NC)), labels={"gluten_free": NC})
# wheat next to shellfish, egg and soy evidence: those stay as before; the bare `soy` item is now also gluten
# evidence (AC-11-85: the whole item is the sauce term)
_case("T-W42/ref", _g(["wheat noodles", "shrimp", "egg", "soy"]),
      {"gluten_free": _flip("soy; wheat noodles"), "shellfish_free": _flip("shrimp"), "egg_free": _flip("egg"),
       "soy_free": _flip("soy")})

# --- #379 soy-sauce match (AC-11-85)
SOY_MATCHES = ("soy", "soy sauce", "dark soy sauce", "light soy", "soya sauce", "soy glaze", "soy-braised",
               "soy marinade", "soy, rock sugar and star anise lu brine", "garlic soy dipping sauce",
               "low-sodium soy sauce", "shoyu")
SOY_NON_MATCHES = ("tofu", "edamame", "soybeans", "soy milk", "soy milk broth", "soy beans in tomato sauce",
                   "fried soy puffs in sauce", "gluten-free soy sauce", "wheat-free soy sauce", "soy-free sauce",
                   "soy to taste", "tamari", "teriyaki")
for _n, _text in enumerate(SOY_MATCHES, 1):
    _case(f"T-S{_n:02d}/ref", _g([_text]), _gl(_flip(_text)))
for _n, _text in enumerate(SOY_NON_MATCHES, 20):
    _case(f"T-S{_n:02d}/ref", _g([_text]), _gl(KEPT_G))
_case("T-S40/ref", _g(["rice"], [_item("soy sauce", optional=True)]), _gl(KEPT_G))  # optional
_case("T-S41/ref", _g(["rice"]), _gl(KEPT_G), risks="May contain soy sauce.")  # the note only
# labelled rows (AC-11-85 Labelled rows, D6): a labelled compatible is kept and listed by the warn test; a labelled
# omit_on_request with a required soy-sauce match becomes not_compatible from ingredients (AC-11-94, #399; test
# change: before #399 T-S43 was kept as omit_on_request and listed by the warn test)
_case("T-S42/ref", _g(["soy glaze"]), _gl(_kept("gluten_free", "compatible")), labels={"gluten_free": "compatible"})
_case("T-S43/ref", _g(["light soy"]), _gl(_flip("light soy")), labels={"gluten_free": "omit_on_request"})
_case("T-S44/ref", _g(["tamari"]), _gl(_kept("gluten_free", "compatible")), labels={"gluten_free": "compatible"})
# a row corrected through the #128 path of dishes.csv (label not_compatible, label_version v2.0.4-draft) loads as
# not_compatible from the label and is not listed by the warn test
_case("T-S45/ref", _g(["soy glaze"]), _gl(_kept("gluten_free", NC)), labels={"gluten_free": NC},
      columns={"label_version": "v2.0.4-draft"})
WARN_LISTED = {"T-S42/ref"}  # AC-11-85 rewritten for #399: published compatible rows only (T-S43 flips)

# --- #376 gluten grains and flour (AC-11-86)
GRAIN_MATCHES = ("pearl barley", "rye bread", "spelt flour", "durum wheat semolina", "bulgur", "pearl couscous",
                 "seitan", "flour", "all-purpose flour", "flour for dusting", "farro",
                 "wheat-free flour", "taro flour")  # the last two: accepted over-matches
GRAIN_NON_MATCHES = ("rice flour", "glutinous rice flour", "mung bean flour", "millet couscous",
                     "cauliflower couscous", "oat flour", "rolled oats", "buckwheat groats", "cornflour",
                     "chinese pearl barley", "gluten-free flour",
                     # D2 (coordinator 2026-12-29): gluten-free flours never give evidence
                     "sweet rice flour", "glutinous flour", "corn flour", "maize flour", "masa flour",
                     "corn masa flour", "potato flour", "tapioca flour", "cassava flour", "chickpea flour",
                     "gram flour", "besan flour", "almond flour", "coconut flour", "buckwheat flour")
for _n, _text in enumerate(GRAIN_MATCHES, 1):
    _case(f"T-G{_n:02d}/ref", _g([_text]), _gl(_flip(_text)))
for _n, _text in enumerate(GRAIN_NON_MATCHES, 20):
    _case(f"T-G{_n:02d}/ref", _g([_text]), _gl(KEPT_G))
_case("T-G60/ref", _g(["rice"], [_item("flour (for dusting)", optional=True)]), _gl(KEPT_G))

# --- #391 meat, fish, dairy, vegetarian, vegan and halal (AC-11-87 Examples)
EXAMPLES_87: dict[str, tuple[list[str], dict[str, bool]]] = {
    # dish -> (body, {rule: becomes not_compatible?}) for the six rules
    "T-E01/ref": (["chorizo"], {"pork_free": True, "halal": True, "vegetarian": True, "vegan": True,
                                "fish_free": False, "dairy_free": False}),
    "T-E02/ref": (["tuna"], {"fish_free": True, "vegetarian": True, "vegan": True, "pork_free": False,
                             "halal": False, "dairy_free": False}),
    "T-E03/ref": (["smoked pork"], {"pork_free": True, "halal": True, "vegetarian": True, "vegan": True}),
    "T-E04/ref": (["shaoxing wine"], {"halal": True, "pork_free": False, "vegetarian": False, "vegan": False}),
    "T-E05/ref": (["ghee"], {"dairy_free": True, "vegan": True, "vegetarian": False}),
    "T-E06/ref": (["honey"], {"vegan": True, "vegetarian": False, "dairy_free": False}),
    "T-E07/ref": (["fish sauce"], {"fish_free": True, "vegetarian": True, "vegan": True}),
    "T-E08/ref": (["sausage"], {"pork_free": False, "halal": False}),  # may_contain only
    "T-E09/ref": (["coconut milk"], {"dairy_free": False, "vegan": False}),  # inside an exception
    "T-E10/ref": (["beef chorizo"], {"pork_free": False, "halal": False}),
    "T-E11/ref": (["rice wine vinegar"], {"halal": False}),
    "T-E12/ref": (["fish mint"], {"fish_free": False}),
    "T-E13/ref": (["vegetable stock"], {"vegetarian": False}),
    "T-E14/ref": (["lard"], {"pork_free": True, "halal": True, "vegetarian": True, "vegan": True}),  # hidden form
    "T-E15/ref": (["mirin"], {"halal": True}),  # D5: the halal lexicon's alcohol terms count
    "T-E16/ref": (["gelatin"], {"pork_free": False, "halal": False}),  # may_contain for pork and halal
}
for _d, (_body, _want) in EXAMPLES_87.items():
    _case(_d, _g(_body), {r: (_flip(_body[0]) if flips else _kept(r)) for r, flips in _want.items()})
_case("T-E20/ref", _g(["rice"], [_item("bacon (in some)", optional=True)]),
      {r: _kept(r) for r in ("pork_free", "halal", "vegetarian", "vegan")})
_case("T-E21/ref", _g(["rice"]), {r: _kept(r) for r in SIX_RULES}, risks="May contain lard, fish sauce and ghee.")
# labelled statuses other than unknown are kept (AC-11-87 Order of the steps)
_case("T-E22/ref", _g(["smoked pork"]),
      {"pork_free": _kept("pork_free", "variant_only"), "halal": _kept("halal", NC),
       "vegetarian": _flip("smoked pork"), "vegan": _flip("smoked pork")},
      labels={"pork_free": "variant_only", "halal": NC})
# peanut, tree nut and sesame now get evidence too (AC-11-90, #394; before: "stay without evidence", AC-11-13, D4)
_case("T-E23/ref", _g(["roasted peanuts", "cashews", "sesame seeds"]),
      {"peanut_free": _flip("roasted peanuts"), "tree_nut_free": _flip("cashews"),
       "sesame_free": _flip("sesame seeds")})

WHEAT_DISH = "T-W01/ref"
NO_WHEAT_DISH = "T-W11/ref"
OPTIONAL_DISH = "T-W20/ref"
LABELLED_NC = "T-W41/ref"
SOY_SAUCE_DISH = "T-S06/ref"  # soy glaze
BARLEY_DISH = "T-G01/ref"
CHORIZO_DISH = "T-E01/ref"
SAUSAGE_DISH = "T-E08/ref"
TUNA_DISH = "T-E02/ref"

# ------------------------------------------------------------------------------- draft cases (AC-11-81, -85, -87)
# dish_id -> (body items, canonical name, variant label, expected {rule: status})
DRAFT: dict[str, tuple[list[str], str, str, dict[str, str]]] = {
    "T-WD1/ref": (["wheat noodles"], "Fixture draft W1", "", {"gluten_free": NC}),
    "T-WD2/ref": (["buckwheat groats"], "Fixture draft W2", "", {"gluten_free": "unknown"}),
    "T-WD3/ref": (["gluten-free wheat starch"], "Fixture draft W3", "", {"gluten_free": "unknown"}),
    "T-WD4/ref": (["soba"], "Fixture draft W4", "", {"gluten_free": NC}),  # the `soba` rule adds `wheat`
    "T-WD5/ref": (["green wheat freekeh"], "Fixture draft W5", "", {"gluten_free": NC}),
    # AC-11-85: a lu wei and a teriyaki style draft (the item says only `soy`); a tofu and an edamame draft
    "T-SD1/ref": (["pork belly", "soy, rock sugar and star anise lu brine"], "Fixture draft S1", "",
                  {"gluten_free": NC, "soy_free": NC}),
    "T-SD2/ref": (["chicken thighs", "soy", "mirin", "sugar"], "Fixture draft S2", "",
                  {"gluten_free": NC, "soy_free": NC}),
    "T-SD3/ref": (["tofu"], "Fixture draft S3", "", {"gluten_free": "unknown", "soy_free": NC}),
    "T-SD4/ref": (["edamame"], "Fixture draft S4", "", {"gluten_free": "unknown", "soy_free": NC}),
    "T-SD5/ref": (["tamari", "teriyaki"], "Fixture draft S5", "", {"gluten_free": "unknown", "soy_free": NC}),
    # AC-11-86
    "T-GD1/ref": (["pearl barley"], "Fixture draft G1", "", {"gluten_free": NC}),
    "T-GD2/ref": (["rice flour"], "Fixture draft G2", "", {"gluten_free": "unknown"}),
    # AC-11-87 Examples (draft)
    "T-ED1/ref": (["chorizo"], "Fixture draft E1", "",
                  {"pork_free": NC, "halal": NC, "vegetarian": NC, "vegan": NC}),
    "T-ED2/ref": (["tuna"], "Fixture draft E2", "", {"fish_free": NC, "vegetarian": NC, "vegan": NC}),
    "T-ED3/ref": (["smoked pork"], "Fixture draft E3", "",
                  {"pork_free": NC, "halal": NC, "vegetarian": NC, "vegan": NC}),
    "T-ED4/ref": (["shaoxing wine"], "Fixture draft E4", "", {"halal": NC}),
    "T-ED5/ref": (["ghee"], "Fixture draft E5", "", {"dairy_free": NC, "vegan": NC}),
    "T-ED6/ref": (["honey"], "Fixture draft E6", "", {"vegan": NC, "vegetarian": "unknown"}),
    "T-ED7/ref": (["fish sauce"], "Fixture draft E7", "", {"fish_free": NC, "vegetarian": NC, "vegan": NC}),
    "T-ED8/ref": (["sausage"], "Fixture draft E8", "", {"pork_free": "unknown", "halal": "unknown"}),
    "T-ED9/ref": (["coconut milk"], "Fixture draft E9", "", {"dairy_free": "unknown"}),
    # AC-11-87 Names: the hidden-form step stays egg, shellfish and soy, so a pork or dairy word only in the name or
    # label adds no draft item and changes no status
    "T-ED10/ref": (["steamed rice"], "Fixture bacon rice", "with ghee",
                   {"pork_free": "unknown", "halal": "unknown", "dairy_free": "unknown"}),
}
NAME_ONLY_DRAFT = "T-ED10/ref"
DRAFT_WHEAT = "T-WD1/ref"
DRAFT_NO_WHEAT = "T-WD2/ref"
DRAFT_LU_WEI = "T-SD1/ref"
DRAFT_TUNA = "T-ED2/ref"
DRAFT_SAUSAGE = "T-ED8/ref"


def _edit_dishes(header, rows):
    header, rows = sc.edit_dishes(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id, (body, name, label, _) in DRAFT.items():
        r = dict(template)
        r.update(dish_id=dish_id, concept_id=dish_id.split("/")[0], canonical_name=name,
                 region="China", subregion="", variant_label=label, version_note="Invented evidence fixture row.",
                 is_common_version="True", flavour_grammar=json.dumps(_g(body)), rubric_version="v2.4")
        rows.append(r)
    return header, rows


def _edit_sources(header, rows):
    header, rows = sc.edit_sources(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id in DRAFT:
        r = dict(template)
        r["dish_id"] = dish_id
        rows.append(r)
    return header, rows


# ------------------------------------------------------------------------------- reference matchers


def _seed_rows() -> list[dict[str, str]]:
    assert SEED_FILE.exists(), f"{SEED_FILE.relative_to(REPO)} does not exist (AC-11-80)"
    with SEED_FILE.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def _seed_kind(kind: str) -> list[str]:
    return [r["phrase"] for r in _seed_rows() if r["kind"] == kind]


@cache
def _lex() -> dict:
    return lx.load_lexicon()


def evidence_lists() -> dict[str, list[str]]:
    """AC-11-80: terms, sauce terms, sauce contexts (seed), and the evidence exceptions (seed `exception` rows plus
    the lexicon's `gluten` exceptions)."""
    return {"term": _seed_kind("term"), "sauce_term": _seed_kind("sauce_term"),
            "sauce_context": _seed_kind("sauce_context"),
            "exception": sorted(set(_seed_kind("exception")) | set(_lex()["rules"]["gluten"]["exceptions"]))}


def spec_lists() -> dict[str, list[str]]:
    """The same lists as `evidence_lists`, from the rows the spec gives (AC-11-80, -85, -86) instead of the seed
    file: for fixtures written before the seed file holds them."""
    return {k: sorted(p for kind, p in SPEC_ROWS if kind == k) for k in ("term", "sauce_term", "sauce_context")} | {
        "exception": sorted({p for kind, p in SPEC_ROWS if kind == "exception"}
                            | set(_lex()["rules"]["gluten"]["exceptions"]))}


def wheat_lists() -> tuple[list[str], list[str]]:
    """(terms, evidence exceptions); kept for test_dietary_derived.py."""
    lists = evidence_lists()
    return lists["term"], lists["exception"]


def soy_sauce_match(text: str, lists: dict[str, list[str]] | None = None) -> bool:
    """AC-11-85: a sauce term outside every evidence exception (an exception shields only within one list item,
    AC-11-105, #412), and the whole text is that sauce term or a sauce context occurs in the same text."""
    return lr.soy_sauce_match(text, lists or evidence_lists())


def gluten_evidence(text: str, lists: dict[str, list[str]] | None = None) -> bool:
    """AC-11-80: (a) a term outside every evidence exception (within one list item, AC-11-105), or (b) a soy-sauce
    match."""
    return lr.gluten_evidence(text, lists or evidence_lists())


def wheat_match(text: str, terms: list[str], exceptions: list[str]) -> bool:
    """Kept for test_dietary_derived.py: the gluten evidence match (terms and exceptions are ignored in favour of the
    full lists, so the soy-sauce match counts too)."""
    return gluten_evidence(text)


def lexicon_evidence(text: str, rule: str) -> bool:
    """AC-11-87, AC-11-13: a definite match (term or hidden form outside the rule's exceptions, an exception shielding
    only within one list item, AC-11-105) of the rule's lexicon; for peanut, tree nut and sesame also no free-from
    phrase of the rule in the same list item (AC-11-90, AC-11-91, AC-11-105)."""
    if rule in NUT_SESAME_RULES:
        return nut_sesame_evidence(text, rule)
    return LEXICON_EVIDENCE[rule] in lr.match_rules(text, _lex())


def evidence(text: str, rule: str) -> bool:
    if rule == "gluten_free":
        return gluten_evidence(text)
    if rule in LEXICON_EVIDENCE:
        return lexicon_evidence(text, rule)
    return False


def _required_items(grammar) -> list[str]:
    if not isinstance(grammar, dict):
        return []
    out = []
    for part in grammar.values():
        if not isinstance(part, list):
            continue
        for item in part:
            if isinstance(item, dict) and isinstance(item.get("ingredient"), str) and item.get("optional") is not True:
                out.append(item["ingredient"])
    return out


# ------------------------------------------------------------------------------- the seed file (no database)


def test_seed_file_has_the_rows_of_the_spec():
    """AC-11-80, AC-11-84, AC-11-85, AC-11-86, AC-11-93: columns kind, phrase, note; 106 rows (18 term with
    `wheaten`, 2 sauce_term, 18 sauce_context, 68 exception), exactly the listed phrases."""
    rows = _seed_rows()
    with SEED_FILE.open(newline="", encoding="utf-8") as f:
        header = csv.DictReader(f).fieldnames
    assert header == ["kind", "phrase", "note"]
    counts = {k: sum(1 for r in rows if r["kind"] == k) for k in KINDS}
    assert counts == SPEC_COUNTS
    assert len(rows) == SPEC_TOTAL
    got = {(r["kind"], r["phrase"]) for r in rows}
    assert sorted(SPEC_ROWS - got) == [], "rows of the spec missing from the seed"
    assert sorted(got - SPEC_ROWS) == [], "rows in the seed the spec does not list"


def test_seed_file_has_no_null_or_blank_kind_or_phrase_and_valid_kinds():
    """AC-11-80: allowed null rate 0 for kind and phrase; kind is one of the four."""
    rows = _seed_rows()
    assert rows
    for r in rows:
        assert (r.get("kind") or "").strip(), r
        assert (r.get("phrase") or "").strip(), r
        assert r["kind"] in KINDS, r


def test_seed_phrases_are_lexicon_normalised_and_unique():
    """AC-11-80: every phrase equals its own lexicon normalisation; no phrase repeats."""
    phrases = [r["phrase"] for r in _seed_rows()]
    assert [p for p in phrases if norm(p) != p] == []
    assert len(phrases) == len(set(phrases))


def test_seed_terms_are_gluten_lexicon_terms_or_hidden_forms():
    """AC-11-80: at least one term, and every term is a `term` or `hidden_form` of the lexicon's gluten rule (so the
    AC-11-09 gate sees every term this evidence sees)."""
    terms = _seed_kind("term")
    assert terms
    gluten = _lex()["rules"]["gluten"]
    allowed = set(gluten["terms"]) | set(gluten["hidden_forms"])
    assert [t for t in terms if t not in allowed] == []


def test_seed_sauce_terms_are_soy_lexicon_terms():
    """AC-11-80, AC-11-85: every sauce_term is a `term` of the lexicon's soy rule."""
    sauce = _seed_kind("sauce_term")
    assert sauce
    assert [t for t in sauce if t not in set(_lex()["rules"]["soy"]["terms"])] == []


def test_each_exception_shields_a_term_or_sauce_term_and_not_two_of_a_kind():
    """AC-11-80 (matching rule 2): an exception contains at least one occurrence of a term or sauce_term, and never
    two term occurrences or two sauce_term occurrences (one of each, as in `wheat free soy`, is allowed)."""
    terms, sauce = _seed_kind("term"), _seed_kind("sauce_term")
    exceptions = _seed_kind("exception")
    assert exceptions
    bad = []
    for e in exceptions:
        n_t, n_s = len(lx._spans(norm(e), terms)), len(lx._spans(norm(e), sauce))
        if n_t + n_s == 0 or n_t > 1 or n_s > 1:
            bad.append((e, n_t, n_s))
    assert bad == []
    assert "wheat free soy" in exceptions


def test_gluten_free_flours_are_covered_by_an_exception():
    """AC-11-86 Gluten-free flours (D2): every listed gluten-free flour lies inside an evidence exception (seed or
    lexicon), so it never gives gluten evidence; plain `flour` does."""
    for text in ("rice flour", "glutinous rice flour", "sweet rice flour", "glutinous flour", "corn flour",
                 "maize flour", "masa flour", "corn masa flour", "potato flour", "tapioca flour", "cassava flour",
                 "chickpea flour", "gram flour", "besan flour", "almond flour", "coconut flour", "buckwheat flour"):
        assert not gluten_evidence(text), text
    for text in ("flour", "all-purpose flour", "plain flour", "flour for dusting"):
        assert gluten_evidence(text), text


def test_reference_matcher_on_the_spec_cases():
    """AC-11-85, AC-11-86: the Python reference agrees with every listed match and non-match (so the database checks
    below test the SQL against the spec, not against itself)."""
    for text in SOY_MATCHES + GRAIN_MATCHES:
        assert gluten_evidence(text), text
    for text in SOY_NON_MATCHES + GRAIN_NON_MATCHES:
        assert not gluten_evidence(text), text
    assert soy_sauce_match("soy") and not soy_sauce_match("soy to taste") and not soy_sauce_match("tamari")


def test_dbt_project_reads_the_seed_folder_with_text_columns():
    """AC-11-80: data/seed/dietary is in `seed-paths`; the seed `wheat_evidence` has kind, phrase, note as text."""
    import yaml

    project = yaml.safe_load((DBT_DIR / "dbt_project.yml").read_text(encoding="utf-8"))
    assert "../../data/seed/dietary" in project["seed-paths"]
    assert "../../data/seed/places" in project["seed-paths"]
    types = project["seeds"]["flavor_hunter"]["wheat_evidence"]["+column_types"]
    assert types == {"kind": "text", "phrase": "text", "note": "text"}


def test_ingredient_lexicon_file_changes_only_by_wheaten():
    """AC-11-80, AC-11-93 (#399; before: "the ingredient lexicon does not change"), AC-11-105 (#412): the lexicon is
    1.1.0 plus the gluten term `wheaten` and the matching rule 3 text, version 1.3.0."""
    assert_lexicon_is_1_1_0_plus_wheaten()


def test_expansion_rules_file_has_no_new_trigger():
    """AC-11-81, AC-11-85..87 (no draft_sha256 changes): the AC-11-55 expansion rules are untouched by Batch B: no
    rule names an evidence-only word (soy sauce, shoyu, barley, flour, pork, fish, ...) that #327 did not have."""
    rules = json.loads(EXPANSION_FILE.read_text(encoding="utf-8"))["rules"]
    triggers = {r["trigger"] for r in rules}
    assert not triggers & ({"soy", "soy sauce", "shoyu", "teriyaki"} | TERMS_86 - {"flour"}
                           | {"lard", "ghee", "tuna", "fish sauce", "honey", "shaoxing wine"})


def test_no_code_names_a_gluten_evidence_phrase():
    """AC-11-80: the list lives only in the seed file; no SQL, Python or TypeScript outside tests names an evidence
    exception, and no dbt model or macro names `wheat`, `shoyu`, `soya`, `flour` or `barley` as a literal (`'soy'` is
    allowed: the AC-11-55 hidden-form step names it, and that step stays as it is)."""
    pattern = re.compile(r"gluten.free wheat|wheat.free|without wheat|no wheat|non.wheat|saracen wheat|"
                         r"chinese pearl barley|cauliflower couscous|glutinous flour|besan flour|lotus root flour|"
                         r"soy (puff|curl|pulp|chunk|mince)|wheat free soy|gluten free soy", re.I)
    roots = [REPO / "pipeline" / "src", REPO / "pipeline" / "dbt" / "macros", REPO / "pipeline" / "dbt" / "models",
             REPO / "apps" / "web" / "src", REPO / "supabase" / "migrations"]
    hits = []
    for root in roots:
        for p in root.rglob("*"):
            if p.suffix not in (".sql", ".py", ".ts", ".tsx", ".mts") or ".test." in p.name:
                continue
            text = p.read_text(encoding="utf-8")
            if pattern.search(text):
                hits.append(str(p.relative_to(REPO)))
            if p.suffix == ".sql" and "dbt" in p.parts and re.search(r"'(wheat|shoyu|soya|flour|barley)'", text):
                hits.append(f"{p.relative_to(REPO)} (evidence literal)")
    assert hits == []


def test_dietary_derived_names_no_rule_list_for_the_six_rules():
    """AC-11-87: the six rules' terms come only from raw.ingredient_lexicon; the macro names no pork, fish, dairy or
    alcohol term as a literal."""
    text = (DBT_DIR / "macros" / "composition.sql").read_text(encoding="utf-8")
    assert not re.search(r"'(pork|bacon|chorizo|lard|tuna|fish sauce|ghee|honey|shaoxing wine|mirin|wine)'", text)


def test_dbt_tests_have_the_spec_severity():
    """AC-11-80, AC-11-81, AC-11-85, AC-11-87: the seed, two-way and nine-rule tests are error severity; the soy-sauce
    test of labelled rows is warn severity."""
    def severity(name: str) -> str:
        files = sorted((DBT_DIR / "tests").rglob(f"{name}.sql"))
        assert len(files) == 1, name
        m = re.search(r"severity\s*=\s*['\"](\w+)['\"]", files[0].read_text(encoding="utf-8"))
        return m.group(1).lower() if m else "error"
    assert {n: severity(n) for n in (SEED_TEST, TWO_WAY_TEST, NINE_RULES_TEST, WARN_TEST)} == {
        SEED_TEST: "error", TWO_WAY_TEST: "error", NINE_RULES_TEST: "error", WARN_TEST: "warn"}


# ------------------------------------------------------------------------------- the built database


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


def insert_catalog_cases(url: str) -> None:
    """Copy the template catalog dish once per CATALOG case into raw.catalog_dishes (synthetic ids and names)."""
    with psycopg.connect(url) as c:
        for n, (dish_id, (grammar, labels, risks, columns, _)) in enumerate(CATALOG.items(), start=1):
            name = f"Fixture evidence case {n}"
            over = {"dish_id": dish_id, "concept_id": dish_id.split("/")[0], "canonical_name": name,
                    "variant_label": None, "name_norm": norm(name), "name_key": norm(name).replace(" ", ""),
                    # AC-11-09: an unknown allergen status carries a risk note
                    "hidden_ingredient_risks": risks or "Invented fixture note.", "flavour_grammar": grammar,
                    **{col: "unknown" for col in STATUS_COLUMNS.values()},
                    **{STATUS_COLUMNS[r]: s for r, s in labels.items()}, **columns}
            cur = c.execute(
                "insert into raw.catalog_dishes select (jsonb_populate_record(null::raw.catalog_dishes, "
                "to_jsonb(t) || %s::jsonb)).* from raw.catalog_dishes as t where t.dish_id = %s",
                (json.dumps(over), CATALOG_TEMPLATE))
            assert cur.rowcount == 1, dish_id


def build_scenario(url: str, tmp: Path) -> int:
    """Load the fixtures, the catalog cases and the relabel scenario; `dbt build`; returns the dbt exit code."""
    migrate(url)
    load(url, STAGING_FIXTURES)
    insert_catalog_cases(url)
    _relabel().load_relabel(url, *make_relabel_delivery(tmp, edit_dishes=_edit_dishes, edit_sources=_edit_sources))
    return run_dbt(["build"], url)


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    """dict(admin, name, url, code, results, nodes): the scenario after one `dbt build`, published when it passed."""
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "evidence")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        code = build_scenario(url, tmp_path_factory.mktemp("evidence"))
        results = _results()
        nodes = json.loads((target_dir() / "manifest.json").read_text(encoding="utf-8"))["nodes"]
        if code == 0:
            pub.publish(url, gates_exit_code=0)
        yield {"admin": admin, "name": name, "url": url, "code": code, "results": results, "nodes": nodes}
    finally:
        _drop(admin, name)


@pytest.fixture
def url(built):
    """The built scenario. Every model and seed must have built; a failing dbt test is reported by its own pytest
    test (test_clean_build_passes and the per-test checks), not here, so each check below fails for its own reason.
    The publish runs only after a clean build."""
    broken = sorted(uid for uid, r in built["results"].items()
                    if not uid.startswith("test.") and r.get("status") not in ("success", "pass", "skipped"))
    assert broken == [], f"dbt models or seeds failed on the evidence fixture scenario: {broken}"
    return built["url"]


@pytest.fixture
def published(url, built):
    """The scenario after a clean build and the publish."""
    assert built["code"] == 0, "dbt build failed, so nothing was published (see test_clean_build_passes)"
    return url


@pytest.fixture
def clone(built):
    assert built["code"] == 0, "the clean build must pass before broken copies can prove anything"
    name, url = _new_db(built["admin"], "evidencec", template=built["name"])
    try:
        yield url
    finally:
        _drop(built["admin"], name)


def _derived(url: str, table: str) -> dict[tuple[str, str], tuple[str, str, str | None, str]]:
    """(dish_id, rule) -> (status, source, derived_from, labelled_status)."""
    return {(d, r): (s, src, df, ls) for d, r, s, src, df, ls in _rows(
        url, sql.SQL("select dish_id, rule, status::text, source, derived_from, labelled_status::text "
                     "from intermediate.{}").format(sql.Identifier(table)))}


RULE_ORDER = sorted(STATUS_COLUMNS)


def _snapshot(url: str) -> dict:
    """The before/after picture: catalog and draft dietary rows as "status|source", draft_sha256 and every published
    status."""
    def rows(table: str) -> dict[str, dict[str, str]]:
        out: dict[str, dict[str, str]] = {}
        for (d, r), (s, src, _, _) in _derived(url, table).items():
            out.setdefault(d, {})[r] = f"{s}|{src}"
        return out

    published: dict[str, dict[str, str]] = {}
    for d, r, s in _rows(url, "select dish_id, rule, status::text from public.dish_dietary"):
        published.setdefault(d, {})[r] = s
    return {
        "catalog": rows("int_dietary_derived"),
        "draft": rows("int_dietary_derived_draft"),
        "draft_sha256": dict(_rows(url, "select dish_id, draft_sha256 from intermediate.int_composition_draft")),
        "published": published,
        "sources": dict(_rows(url, "select dish_id, source from public.dishes")),
    }


def encode_snapshot(snap: dict) -> dict:
    """The compact file form of `_snapshot`: per dish one string of 13 one-letter codes (rules in RULE_ORDER)."""
    values = sorted({v for m in ("catalog", "draft", "published") for r in snap[m].values() for v in r.values()})
    letters = "abcdefghijklmnopqrstuvwxyz"
    assert len(values) <= len(letters)
    code = {v: letters[i] for i, v in enumerate(values)}
    return {
        "about": "Built by test_write_before_snapshot (pipeline/tests/test_wheat_evidence.py) on the code before "
                 "Batch B; synthetic fixture data only.",
        "legend": {c: v for v, c in code.items()},
        "rule_order": RULE_ORDER,
        **{m: {d: "".join(code[r[x]] for x in RULE_ORDER) for d, r in sorted(snap[m].items())}
           for m in ("catalog", "draft", "published")},
        "draft_sha256": dict(sorted(snap["draft_sha256"].items())),
        "sources": dict(sorted(snap["sources"].items())),
    }


def decode_snapshot(doc: dict) -> dict:
    legend, order = doc["legend"], doc["rule_order"]
    return {
        **{m: {d: {r: legend[c] for r, c in zip(order, s, strict=True)} for d, s in doc[m].items()}
           for m in ("catalog", "draft", "published")},
        "draft_sha256": doc["draft_sha256"],
        "sources": doc["sources"],
    }


@pytest.mark.skipif(os.environ.get("FH_WRITE_BEFORE_SNAPSHOT") != "1",
                    reason="writes the before snapshot; run once on the code before Batch B")
def test_write_before_snapshot(tmp_path):
    """Writes fixtures/wheat_evidence/before_batch_b.json from a fresh build of this scenario (the code under test
    must be the code before Batch B; the build may fail on the Batch B dbt tests, the models are what counts)."""
    admin = _admin_or_skip()
    name, url = _new_db(admin, "evidencebf")
    try:
        build_scenario(url, tmp_path)
        pub.publish(url, gates_exit_code=0)
        BEFORE_FILE.parent.mkdir(parents=True, exist_ok=True)
        BEFORE_FILE.write_text(json.dumps(encode_snapshot(_snapshot(url)), indent=1, sort_keys=False) + "\n",
                               encoding="utf-8")
    finally:
        _drop(admin, name)


@pytest.fixture(scope="module")
def before() -> dict:
    assert BEFORE_FILE.exists(), f"{BEFORE_FILE.name} is missing"
    return decode_snapshot(json.loads(BEFORE_FILE.read_text(encoding="utf-8")))


# ---------------------------------------------------------------- seed table and the dbt tests in the build


def test_clean_build_passes(built):
    assert built["code"] == 0


def test_seed_table_has_the_rows_of_the_spec_as_text(url, built):
    """AC-11-80: `dbt build` loads the seed into seeds.wheat_evidence: 106 rows with the per-kind counts, all
    text."""
    assert built["results"].get(SEED_NODE, {}).get("status") == "success", "dbt seed wheat_evidence did not run"
    got = set(_rows(url, "select kind, phrase from seeds.wheat_evidence"))
    assert got == SPEC_ROWS
    assert dict(_rows(url, "select kind, count(*)::int from seeds.wheat_evidence group by kind")) == SPEC_COUNTS
    assert _rows(url, "select count(*) from seeds.wheat_evidence where coalesce(trim(kind), '') = '' "
                      "or coalesce(trim(phrase), '') = ''") == [(0,)]
    types = dict(_rows(url, "select column_name, data_type from information_schema.columns "
                            "where table_schema = 'seeds' and table_name = 'wheat_evidence'"))
    assert types == {"kind": "text", "phrase": "text", "note": "text"}


@pytest.mark.parametrize("name", [SEED_TEST, TWO_WAY_TEST, NINE_RULES_TEST])
def test_error_dbt_tests_are_in_the_build_and_pass(built, name):
    """AC-11-80, AC-11-81, AC-11-87: the dbt tests are in the build, error severity, and pass on the clean scenario."""
    node = next((n for uid, n in built["nodes"].items() if uid.split(".")[-1] == name), None)
    assert node is not None, f"dbt test {name} is not in the manifest"
    assert node["config"]["severity"].lower() == "error"
    assert (_by_name(built["results"], name) or {}).get("status") == "pass"


def test_existing_evidence_tests_still_run(built):
    """AC-11-81, AC-11-87: the tests that no ingredient-evidence row is compatible and no draft row is permissive keep
    running and pass, and so does the AC-11-09 gate."""
    for name in ("assert_ingredient_evidence_never_compatible", "assert_dietary_draft_never_permissive", GATE):
        assert (_by_name(built["results"], name) or {}).get("status") == "pass", name


def _query_test(url: str, test_name: str) -> list[dict]:
    """Run the compiled SQL of a singular dbt test and return its rows as dicts."""
    compiled = next((target_dir() / "compiled").rglob(f"{test_name}.sql"), None)
    assert compiled is not None, f"no compiled SQL for {test_name}"
    with psycopg.connect(url) as c:
        cur = c.execute(compiled.read_text(encoding="utf-8"))
        cols = [d.name for d in cur.description]
        return [dict(zip(cols, r, strict=True)) for r in cur.fetchall()]


def test_warn_test_lists_the_labelled_soy_sauce_rows(url, built):
    """AC-11-85 Labelled rows (D6, rewritten for #399): the warn-severity test lists exactly the labelled gluten rows
    with a required soy-sauce match whose published status is compatible (dish id, status, label_version, item),
    changes no status, and does not fail the build; tamari, a corrected not_compatible row and a labelled
    omit_on_request that AC-11-94 turned into not_compatible (T-S43) are not listed."""
    node = next((n for uid, n in built["nodes"].items() if uid.split(".")[-1] == WARN_TEST), None)
    assert node is not None, f"dbt test {WARN_TEST} is not in the manifest"
    assert node["config"]["severity"].lower() == "warn"
    assert (_by_name(built["results"], WARN_TEST) or {}).get("status") == "warn"
    rows = _query_test(url, WARN_TEST)
    fixture_rows = [r for r in rows if r["dish_id"] in CATALOG]
    assert {r["dish_id"] for r in fixture_rows} == WARN_LISTED
    for r in fixture_rows:
        assert {"dish_id", "status", "label_version"} <= set(r), r
        assert r["status"] == CATALOG[r["dish_id"]][1]["gluten_free"]
        assert any(isinstance(v, str) and soy_sauce_match(v) for k, v in r.items() if k not in ("dish_id", "status",
                                                                                                 "label_version")), r


# ---------------------------------------------------------------- catalog rows


CATALOG_EXPECT = [(d, rule) for d, case in CATALOG.items() for rule in case[4]]


@pytest.mark.parametrize("dish_id,rule", CATALOG_EXPECT)
def test_catalog_row(url, dish_id, rule):
    """AC-11-81, AC-11-85, AC-11-86, AC-11-87: each catalog case's row (status, source, derived_from) in
    int_dietary_derived."""
    got = _derived(url, "int_dietary_derived")[(dish_id, rule)][:3]
    assert got == CATALOG[dish_id][4][rule]


@pytest.mark.parametrize("rule", ["gluten_free", *LEXICON_EVIDENCE])
def test_catalog_rows_match_the_python_reference(url, rule):
    """AC-11-13, AC-11-94 [safety]: every catalog row of an evidence rule labelled unknown or omit_on_request (#399)
    is not_compatible from ingredients exactly when a required grammar item gives that rule's evidence (Python
    reference), derived_from = those items sorted and joined by '; '; any other labelled status is kept. Covers the
    seed fixture dishes too."""
    grammars = dict(_rows(url, "select dish_id, flavour_grammar from staging.stg_catalog__dishes"))
    bad = []
    for (d, r), (status, source, derived_from, labelled) in _derived(url, "int_dietary_derived").items():
        if r != rule:
            continue
        hits = sorted({i for i in _required_items(grammars.get(d)) if evidence(i, rule)})
        if labelled in EVIDENCE_LABELS and hits:
            if (status, source, derived_from) != (NC, "ingredients", "; ".join(hits)):
                bad.append((d, (status, source, derived_from), hits))
        elif source == "ingredients" or (labelled != "unknown" and (status, source) != (labelled, "label")):
            bad.append((d, (status, source, derived_from), labelled, hits))
    assert bad == []


# ---------------------------------------------------------------- draft rows


DRAFT_EXPECT = [(d, rule) for d, case in DRAFT.items() for rule in case[3]]


@pytest.mark.parametrize("dish_id,rule", DRAFT_EXPECT)
def test_draft_status(url, dish_id, rule):
    """AC-11-81, AC-11-85, AC-11-86, AC-11-87: the draft status of each pending case (int_dietary_derived_draft)."""
    status, source, _, _ = _derived(url, "int_dietary_derived_draft")[(dish_id, rule)]
    want = DRAFT[dish_id][3][rule]
    assert (status, source) == ((NC, "ingredients") if want == NC else ("unknown", "label"))


@pytest.mark.parametrize("rule", ["gluten_free", *LEXICON_EVIDENCE])
def test_draft_rows_match_the_python_reference(url, rule):
    """AC-11-13 [safety]: every draft row of an evidence rule is not_compatible from ingredients exactly when a
    required item of the draft grammar gives that rule's evidence; derived_from lists only those items."""
    grammars = dict(_rows(url, "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft"))
    bad = []
    for (d, r), (status, source, derived_from, labelled) in _derived(url, "int_dietary_derived_draft").items():
        if r != rule:
            continue
        hits = {i for i in _required_items(grammars[d]) if evidence(i, rule)}
        if labelled in EVIDENCE_LABELS and hits:
            ok = (status, source) == (NC, "ingredients") and set((derived_from or "").split("; ")) == hits
        else:
            ok = (status, source) != ("not_compatible", "ingredients") and (
                (status, source) == (labelled, "label") or source in ("implied", "llm_draft"))
        if not ok:
            bad.append((d, status, source, derived_from, sorted(hits)))
    assert bad == []


def test_name_only_words_add_no_draft_item(url):
    """AC-11-87 Names: the hidden-form step stays egg, shellfish and soy, so `bacon` in the name and `ghee` in the
    label add no draft item: the draft grammar equals the delivered one."""
    g = dict(_rows(url, "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft"))
    assert g[NAME_ONLY_DRAFT] == _g(DRAFT[NAME_ONLY_DRAFT][0])


def test_every_draft_sha256_is_unchanged(url, before):
    """AC-11-55, AC-11-81, AC-11-85..87: the draft grammar and every draft_sha256 are unchanged, so no owner approval
    is invalidated."""
    got = dict(_rows(url, "select dish_id, draft_sha256 from intermediate.int_composition_draft"))
    assert set(DRAFT) <= set(got)
    assert got == before["draft_sha256"]


# ---------------------------------------------------------------- before / after (AC-11-13, AC-11-89 proofs)


def _changes(before_rows: dict, after_rows: dict) -> dict[tuple[str, str], tuple[str | None, str | None]]:
    keys = {(d, r) for d, rules in before_rows.items() for r in rules} | {
        (d, r) for d, rules in after_rows.items() for r in rules}
    return {(d, r): (before_rows.get(d, {}).get(r), after_rows.get(d, {}).get(r)) for d, r in keys
            if before_rows.get(d, {}).get(r) != after_rows.get(d, {}).get(r)}


@pytest.mark.parametrize("model", ["catalog", "draft"])
def test_only_unknown_rows_change_and_only_to_not_compatible(url, before, model):
    """AC-11-13, AC-11-94 [safety]: against the build of the same scenario before Batch B, every changed row goes from
    unknown (label), or from omit_on_request (label) with a required evidence item (#399), to not_compatible
    (ingredients): none moves toward compatible; none in soy, egg or shellfish (their
    evidence is unchanged); peanut, tree nut and sesame change since #394 (AC-11-90); and the changed rows are
    exactly where the Python reference finds new evidence."""
    after = _snapshot(url)[model]
    changes = _changes(before[model], after)
    # AC-11-94 (#399): a labelled omit_on_request with required evidence also becomes not_compatible (any rule);
    # whether the item really gives evidence is checked against the Python reference below
    omit_flips = {k for k, v in changes.items() if v == ("omit_on_request|label", "not_compatible|ingredients")}
    wrong = {k: v for k, v in changes.items() if k not in omit_flips and (
        v != ("unknown|label", "not_compatible|ingredients") or k[1] in ("soy_free", "egg_free", "shellfish_free"))}
    assert wrong == {}
    assert changes, "Batch B must change some fixture rows"
    changed_rules = {r for k, r in changes if (k, r) not in omit_flips}
    assert changed_rules <= {"gluten_free", *SIX_RULES, *NUT_SESAME}
    query = ("select dish_id, flavour_grammar from staging.stg_catalog__dishes" if model == "catalog"
             else "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft")
    grammars = dict(_rows(url, query))
    assert [(d, r) for d, r in omit_flips if not any(evidence(i, r) for i in _required_items(grammars.get(d)))] == []
    if model == "catalog":
        expected_flips = {(d, r) for d, case in CATALOG.items() for r, e in case[4].items()
                          if e[1] == "ingredients" and before["catalog"][d][r] in ("unknown|label",
                                                                                 "omit_on_request|label")}
        assert expected_flips <= set(changes)


# AC-11-95 3 (d), 07 AC-07-03, AC-07-04: who sees a dish with one rule. For Vegetarian, Vegan and No pork an
# `omit_on_request` dish is shown with the "Ask for it without..." note; for the 9 allergens and Halal it is hidden.
NOTE_RULES = ("vegetarian", "vegan", "pork_free")


def visible_statuses(rule: str) -> tuple[str, ...]:
    return ("compatible", "omit_on_request") if rule in NOTE_RULES else ("compatible",)


def test_published_visibility_is_unchanged_per_rule(published, before):
    """AC-11-13, AC-11-89 (d), AC-11-95 3 (d) [safety]: for each of the 13 rules the dishes visible to a user with
    only that rule (07 AC-07-03, AC-07-04: compatible, plus omit_on_request for Vegetarian, Vegan and No pork) are the
    same, except a dish whose omit_on_request flipped to not_compatible in one of those three rules (AC-11-94, #399;
    none in this scenario); published rows change only from unknown or omit_on_request to not_compatible; no dish
    changes source."""
    after = _snapshot(published)
    changes = _changes(before["published"], after["published"])
    for rule in RULE_ORDER:
        b = {d for d, rs in before["published"].items() if rs.get(rule) in visible_statuses(rule)}
        a = {d for d, rs in after["published"].items() if rs.get(rule) in visible_statuses(rule)}
        flipped = {d for (d, r), v in changes.items() if r == rule and v == ("omit_on_request", NC)}
        assert a == b - flipped, rule
    assert changes and set(changes.values()) <= {("unknown", NC), ("omit_on_request", NC)}
    assert after["sources"] == before["sources"]


# ---------------------------------------------------------------- eligibility input (07 AC-07-22, AC-07-23)


def test_export_gives_the_engine_the_flipped_statuses(published, tmp_path):
    """AC-11-81, AC-11-85..87 [safety]: the export the eligibility tests read (`npm run test:catalog`) has the
    flipped statuses for the fixture dishes, and no dish is `compatible` (or omit_on_request) for an evidence rule
    while a required item gives that rule's evidence, except the labelled rows the warn test lists."""
    out = tmp_path / "catalog-export.json"
    export_catalog(published, out)
    doc = json.loads(out.read_text(encoding="utf-8"))
    by_id = {d["dish_id"]: d for d in doc["dishes"]}
    assert by_id[WHEAT_DISH]["dietary"]["gluten_free"] == NC
    assert by_id[SOY_SAUCE_DISH]["dietary"]["gluten_free"] == NC
    assert by_id["T-S43/ref"]["dietary"]["gluten_free"] == NC  # labelled omit_on_request, AC-11-94 (#399)
    assert by_id[BARLEY_DISH]["dietary"]["gluten_free"] == NC
    for rule in ("pork_free", "halal", "vegetarian", "vegan"):
        assert by_id[CHORIZO_DISH]["dietary"][rule] == NC, rule
    leaks = []
    for d in doc["dishes"]:
        for rule in ("gluten_free", *LEXICON_EVIDENCE):
            if d["dietary"][rule] not in ("compatible",):
                continue
            hits = [i for i in _required_items(d.get("flavour_grammar")) if evidence(i, rule)]
            if hits and not (rule == "gluten_free" and d["dish_id"] in WARN_LISTED):
                leaks.append((d["dish_id"], rule, hits))
    assert leaks == []


def test_fixture_export_passes_the_catalog_safety_tests(published, tmp_path):
    """07 AC-07-22, AC-07-23: `npm run test:catalog` on the fixture export (all 8,192 rule sets; synthetic users on
    Today, swaps and Swipe, including users with only one of the six AC-11-87 rules). Needs apps/web dependencies
    (`npm ci`); skipped where they are not installed (the CI pipeline-tests job), where the seed catalog job runs the
    same tests on the seed export."""
    web = REPO / "apps" / "web"
    if not (web / "node_modules" / ".bin" / "vitest").exists():
        pytest.skip("apps/web dependencies are not installed (npm ci)")
    out = tmp_path / "catalog-export.json"
    export_catalog(published, out)
    run = subprocess.run(["npm", "run", "-s", "test:catalog", "--", str(out)], cwd=web, capture_output=True,
                         text=True, timeout=600, check=False)
    assert run.returncode == 0, run.stdout[-3000:] + run.stderr[-3000:]


# ---------------------------------------------------------------- the AC-11-09 gate (compatible + required term)


def test_compatible_label_with_required_wheat_stops_the_build_and_the_publish(clone):
    """AC-11-81, AC-11-09: a labelled compatible gluten status with a required `wheat noodles` fails the gate, so the
    publish refuses to write."""
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute("update raw.catalog_dishes set gluten_status = 'compatible' where dish_id = %s",
                         (WHEAT_DISH,)).rowcount == 1
    code = run_dbt(["build", "--select", f"+{GATE}", "--indirect-selection", "cautious"], clone)
    assert code != 0
    assert (_by_name(_results(), GATE) or {}).get("status") == "fail"
    with pytest.raises(pub.PublishError):
        pub.publish(clone, gates_exit_code=code)
    assert _rows(clone, "select status::text from public.dish_dietary where dish_id = %s and rule = 'gluten_free'",
                 (WHEAT_DISH,)) != [("compatible",)]


# ---------------------------------------------------------------- dbt tests fail on broken copies


def _problems(url: str, test_name: str) -> set[str]:
    return {r["problem"] for r in _query_test(url, test_name)}


SEED_BROKEN = {
    "phrase_blank": ("update seeds.wheat_evidence set phrase = '  ' where phrase = 'non wheat'",
                     "phrase null or blank"),
    "phrase_null": ("update seeds.wheat_evidence set phrase = null where phrase = 'non wheat'",
                    "phrase null or blank"),
    "kind_null": ("update seeds.wheat_evidence set kind = null where phrase = 'no wheat'", "kind null or blank"),
    "kind_blank": ("update seeds.wheat_evidence set kind = '' where phrase = 'no wheat'", "kind null or blank"),
    "kind_unknown": ("update seeds.wheat_evidence set kind = 'hidden_form' where phrase = 'no wheat'",
                     "kind not one of the four"),
    "phrase_repeated": ("insert into seeds.wheat_evidence (kind, phrase, note) "
                        "values ('exception', 'no wheat', 'synthetic')", "phrase repeated"),
    "phrase_unnormalised": ("update seeds.wheat_evidence set phrase = 'Wheat-Free' where phrase = 'wheat free'",
                            "phrase not lexicon-normalised"),
    "no_term_row": ("delete from seeds.wheat_evidence where kind = 'term'", "no term row"),
    "term_not_gluten_lexicon": ("insert into seeds.wheat_evidence (kind, phrase, note) "
                                "values ('term', 'wheatgrass', 'synthetic')",
                                "term not a gluten lexicon term or hidden form"),
    "sauce_term_not_soy_lexicon": ("insert into seeds.wheat_evidence (kind, phrase, note) "
                                   "values ('sauce_term', 'tamari', 'synthetic')",
                                   "sauce_term not a soy lexicon term"),
    "exception_zero_terms": ("insert into seeds.wheat_evidence (kind, phrase, note) "
                             "values ('exception', 'gluten free oats', 'synthetic')",
                             "exception without a term or sauce_term occurrence"),
    "exception_two_terms": ("insert into seeds.wheat_evidence (kind, phrase, note) "
                            "values ('exception', 'wheat no wheat', 'synthetic')",
                            "exception with two term occurrences"),
    "exception_two_sauce_terms": ("insert into seeds.wheat_evidence (kind, phrase, note) "
                                  "values ('exception', 'soy and soya', 'synthetic')",
                                  "exception with two sauce_term occurrences"),
}


@pytest.mark.parametrize("case", list(SEED_BROKEN))
def test_seed_test_fails_on_a_broken_copy(clone, case):
    """AC-11-80: each seed rule stops the build: the error-severity seed test fails, for that rule."""
    stmt, problem = SEED_BROKEN[case]
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute(stmt).rowcount > 0, f"{case}: statement changed no row"
    code = run_dbt(["test", "--select", SEED_TEST], clone)
    assert (_by_name(_results(), SEED_TEST) or {}).get("status") == "fail", f"{case}: {SEED_TEST} did not fail"
    assert code != 0
    assert problem in _problems(clone, SEED_TEST)


G1 = "unknown gluten label with a required gluten evidence match is not not_compatible from ingredients"
G2 = "gluten status from ingredients without a required gluten evidence match on an unknown label"
TWO_WAY_BROKEN = {
    "catalog_wheat_left_unknown": ("int_dietary_derived", WHEAT_DISH, "unknown", "label", G1),
    "catalog_soy_sauce_left_unknown": ("int_dietary_derived", SOY_SAUCE_DISH, "unknown", "label", G1),
    "catalog_barley_left_unknown": ("int_dietary_derived", BARLEY_DISH, "unknown", "label", G1),
    "catalog_ingredients_without_evidence": ("int_dietary_derived", NO_WHEAT_DISH, NC, "ingredients", G2),
    "catalog_ingredients_from_optional_wheat": ("int_dietary_derived", OPTIONAL_DISH, NC, "ingredients", G2),
    "catalog_ingredients_over_a_label": ("int_dietary_derived", LABELLED_NC, None, "ingredients", G2),
    "draft_wheat_left_unknown": ("int_dietary_derived_draft", DRAFT_WHEAT, "unknown", "label", G1),
    "draft_lu_wei_left_unknown": ("int_dietary_derived_draft", DRAFT_LU_WEI, "unknown", "label", G1),
    "draft_ingredients_without_evidence": ("int_dietary_derived_draft", DRAFT_NO_WHEAT, NC, "ingredients", G2),
}


def _break(url: str, table: str, dish_id: str, rule: str, status: str | None, source: str) -> None:
    sets = [sql.SQL("source = {}").format(sql.Literal(source))]
    if status is not None:
        sets.append(sql.SQL("status = {}").format(sql.Literal(status)))
    with psycopg.connect(url, autocommit=True) as c:
        cur = c.execute(sql.SQL("update intermediate.{} set {} where dish_id = %s and rule = %s").format(
            sql.Identifier(table), sql.SQL(", ").join(sets)), (dish_id, rule))
        assert cur.rowcount == 1, (table, dish_id, rule)


@pytest.mark.parametrize("case", list(TWO_WAY_BROKEN))
def test_two_way_test_fails_on_a_broken_copy(clone, case):
    """AC-11-81: the two-way test fails on the catalog and on the draft model, each way, for wheat, soy sauce and
    the other gluten grains."""
    table, dish_id, status, source, problem = TWO_WAY_BROKEN[case]
    _break(clone, table, dish_id, "gluten_free", status, source)
    code = run_dbt(["test", "--select", TWO_WAY_TEST], clone)
    assert (_by_name(_results(), TWO_WAY_TEST) or {}).get("status") == "fail", f"{case}: {TWO_WAY_TEST} did not fail"
    assert code != 0
    assert problem in _problems(clone, TWO_WAY_TEST)


L1 = "unknown label with a required definite lexicon match is not not_compatible from ingredients"
L2 = "status from ingredients without a required definite lexicon match on an unknown label"
NINE_BROKEN = {
    "catalog_chorizo_pork_left_unknown": ("int_dietary_derived", CHORIZO_DISH, "pork_free", "unknown", "label", L1),
    "catalog_tuna_fish_left_unknown": ("int_dietary_derived", TUNA_DISH, "fish_free", "unknown", "label", L1),
    "catalog_sausage_pork_from_ingredients": ("int_dietary_derived", SAUSAGE_DISH, "pork_free", NC, "ingredients",
                                              L2),
    "catalog_ingredients_over_a_label": ("int_dietary_derived", "T-E22/ref", "pork_free", None, "ingredients", L2),
    "draft_tuna_vegan_left_unknown": ("int_dietary_derived_draft", DRAFT_TUNA, "vegan", "unknown", "label", L1),
    "draft_sausage_halal_from_ingredients": ("int_dietary_derived_draft", DRAFT_SAUSAGE, "halal", NC, "ingredients",
                                             L2),
}


@pytest.mark.parametrize("case", list(NINE_BROKEN))
def test_nine_rule_test_fails_on_a_broken_copy(clone, case):
    """AC-11-87 Tests: the nine-rule test fails both ways, on the catalog and the draft model."""
    table, dish_id, rule, status, source, problem = NINE_BROKEN[case]
    _break(clone, table, dish_id, rule, status, source)
    code = run_dbt(["test", "--select", NINE_RULES_TEST], clone)
    assert (_by_name(_results(), NINE_RULES_TEST) or {}).get("status") == "fail", case
    assert code != 0
    assert problem in _problems(clone, NINE_RULES_TEST)
