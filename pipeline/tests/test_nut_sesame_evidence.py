"""Ingredient evidence for peanut, tree nut and sesame [safety]: #394. AC-11-90 (strict direction), AC-11-91 (free-from
phrases), AC-11-13 (rewritten), AC-11-87 Tests (extended to twelve rules), AC-11-55 (no draft_sha256 changes),
coordinator answer 2026-12-29 (D1-D6, whole-word matching, `til`).

Three parts:

- The seed file `data/seed/dietary/nut_sesame_evidence.csv` (dbt seed `nut_sesame_evidence`, schema `seeds`): 18
  free-from rows (8 peanut, 6 treenut, 4 sesame), columns rule, kind, phrase, note, all text; the shape rule (a phrase
  ends with the word `free` or starts with `no` / `without`, so no bare term can silence evidence); the lexicon file
  unchanged; no pipeline SQL or Python naming a free-from phrase.
- One throwaway database (`fh_test_*`): the staging fixtures, invented catalog dishes (CATALOG, inserted into
  `raw.catalog_dishes` from the template T-9/ref, every rule labelled `unknown` unless the case says otherwise) and
  the synthetic relabel delivery of draft_scenario.py plus invented pending dishes (DRAFT), then one `dbt build` and
  the publish. Checks the catalog and draft rows of the three rules (status, source, derived_from), the seed table,
  the dbt tests (clean and on broken copies), the AC-11-09 gate and the export the eligibility tests read.
- A snapshot of the same scenario built by the code before #394 (fixtures/nut_sesame_evidence/before_394.json,
  written on 2026-12-29 by `test_write_before_snapshot` below from main 7b698f1 with FH_WRITE_BEFORE_SNAPSHOT=1):
  after #394 the only changes allowed are rows of peanut_free, tree_nut_free and sesame_free going from `unknown`
  (label) to `not_compatible` (ingredients), exactly where the Python reference finds evidence, plus (since #399,
  AC-11-94) labelled `omit_on_request` rows of any rule with a required evidence item going to `not_compatible`
  (ingredients), and no draft_sha256 changes.

The reference matcher is nut_sesame_reference.py (the Python lexicon matcher plus the 18 free-from phrases of the
spec). Synthetic data only (T-NS*, T-NSD* ids).

dbt tests this file expects (singular tests in pipeline/dbt/tests/dietary/, error severity, one `problem` column):
`assert_new_rules_unknown_unless_evidence` (twelve rules, free-from aware), `assert_nut_sesame_evidence_seed_valid`
(the seed rules of AC-11-91) and `assert_ingredient_evidence_names_its_items` (derived_from never null or blank on a
row from `ingredients`, catalog and draft; AC-11-90 Data source and nulls).
"""

from __future__ import annotations

import csv
import json
import os
import re
import subprocess
from pathlib import Path

import draft_scenario as sc
import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from nut_sesame_reference import (
    FREE_FROM_COUNTS,
    FREE_FROM_ROWS,
    NUT_SESAME_RULES,
    definite,
    free_from_stops,
    nut_sesame_evidence,
)
from test_relabel_catalog_safety import _relabel
from test_wheat_evidence import (
    EVIDENCE_LABELS,
    GATE,
    L1,
    L2,
    NINE_RULES_TEST,
    STATUS_COLUMNS,
    _admin_or_skip,
    _break,
    _by_name,
    _changes,
    _derived,
    _drop,
    _g,
    _item,
    _new_db,
    _query_test,
    _required_items,
    _results,
    _rows,
    _snapshot,
    assert_lexicon_is_1_1_0_plus_wheaten,
    decode_snapshot,
    encode_snapshot,
    evidence,
    visible_statuses,
)

from flavor_pipeline import lexicon as lx
from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import DBT_DIR, run_dbt, target_dir
from flavor_pipeline.export_catalog import export_catalog
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate
from flavor_pipeline.normalize import norm

HERE = Path(__file__).parent
REPO = HERE.parents[1]
SEED_FILE = REPO / "data" / "seed" / "dietary" / "nut_sesame_evidence.csv"
BEFORE_FILE = HERE / "fixtures" / "nut_sesame_evidence" / "before_394.json"
SEED_NODE = "seed.flavor_hunter.nut_sesame_evidence"
SEED_TEST = "assert_nut_sesame_evidence_seed_valid"
TWELVE_RULES_TEST = NINE_RULES_TEST  # AC-11-90 Tests: the AC-11-87 test now covers twelve rules
NAMES_TEST = "assert_ingredient_evidence_names_its_items"
THREE = tuple(NUT_SESAME_RULES)  # peanut_free, tree_nut_free, sesame_free
CATALOG_TEMPLATE = "T-9/ref"
NC = "not_compatible"

# ------------------------------------------------------------------------------- catalog cases
# dish_id -> (grammar, label overrides {rule: status}, hidden_ingredient_risks, expected {rule: (status, source,
# derived_from)}); every case states all three rules.
CATALOG: dict[str, tuple[dict, dict, str | None, dict]] = {}


def _kept(rule: str, status: str = "unknown") -> tuple[str, str, str]:
    return (status, "label", STATUS_COLUMNS[rule])


def _exp(flips: dict[str, str] | None = None, kept: dict[str, str] | None = None) -> dict:
    """All three rules: `flips` {rule: derived_from} become not_compatible from ingredients; the rest are kept as
    labelled (`kept` {rule: labelled status}, default unknown)."""
    flips, kept = flips or {}, kept or {}
    return {r: ((NC, "ingredients", flips[r]) if r in flips else _kept(r, kept.get(r, "unknown"))) for r in THREE}


def _case(dish_id: str, grammar: dict, expected: dict, labels: dict | None = None, risks: str | None = None) -> None:
    assert dish_id not in CATALOG
    CATALOG[dish_id] = (grammar, labels or {}, risks, expected)


# --- AC-11-90 Evidence (coordinator conditions 2026-12-29): one required item each
EVIDENCE = {
    "peanut oil": "peanut_free", "refined peanut oil": "peanut_free", "arachis oil": "peanut_free",
    "crushed peanuts": "peanut_free", "peanut butter": "peanut_free", "satay sauce": "peanut_free",
    "groundnut paste": "peanut_free",
    "sesame oil": "sesame_free", "toasted sesame oil": "sesame_free", "tahini": "sesame_free",
    "hummus": "sesame_free", "sesame seeds": "sesame_free",
    "sesame leaves": "sesame_free",  # D5: accepted over-match (perilla), no exception
    "cashews": "tree_nut_free", "pine nuts": "tree_nut_free", "pesto": "tree_nut_free",
    "chestnut": "tree_nut_free", "roasted chestnuts": "tree_nut_free", "chestnut flour": "tree_nut_free",  # D1
    "praline": "tree_nut_free",  # a peanut may_contain: peanut_free stays unknown
}
# --- AC-11-90 Not evidence, coordinator answer 2026-12-29 (whole words only; `til`): no rule changes
NOT_EVIDENCE = (
    "nutmeg", "coconut milk", "coconut", "coconut cream", "doughnut", "donut", "glazed donuts", "butternut squash",
    "nutritional yeast", "water chestnut", "chestnut mushroom", "nut", "mixed nuts", "nut oil", "burger bun",
    "lentils", "red lentil soup", "flour tortilla", "tilapia", "pastilla", "simmer until thick",
)
# --- AC-11-91: one item per free-from phrase (each item has a definite match of that rule); the rule stays unknown
FREE_FROM_ITEMS = {
    "peanut-free satay sauce": "peanut free", "groundnut-free satay sauce": "groundnut free",
    "nut-free satay sauce": "nut free",  # D4: `nut free` also stops peanut evidence
    "no peanuts": "no peanut", "satay sauce without peanuts": "without peanut", "satay sauce (no nuts)": "no nut",
    "satay sauce without nuts": "without nut", "allergen-free peanut butter": "allergen free",
    "Peanut-Free satay sauce": "peanut free",
    "nut-free pesto": "nut free", "pesto (no nuts)": "no nut", "pesto without nuts": "without nut",
    "pesto, no tree nuts": "no tree nut", "pesto without tree nuts": "without tree nut",
    "allergen-free pesto": "allergen free",
    "sesame-free hummus": "sesame free", "hummus (no sesame)": "no sesame", "hummus without sesame": "without sesame",
    "allergen-free tahini": "allergen free",
}
# AC-11-105 (#412) accepted over-match: the phrase lies in another list item than the match (the parentheses or the
# comma separate), so it stops nothing and the item gives evidence (fail closed, `unknown` -> `not_compatible`; both
# hide the dish, 07 AC-07-03). Before #412 these four expected the rule kept `unknown`.
SPANNING_FREE_FROM = {
    "satay sauce (no nuts)": "peanut_free", "pesto (no nuts)": "tree_nut_free",
    "pesto, no tree nuts": "tree_nut_free", "hummus (no sesame)": "sesame_free",
}
TIL_WORDS = ("lentil", "lentils", "tortilla", "tilapia", "pastilla", "until")

EVIDENCE_IDS = {t: f"T-NS{i:02d}/ref" for i, t in enumerate(EVIDENCE, 1)}
NOT_EVIDENCE_IDS = {t: f"T-NS{i:02d}/ref" for i, t in enumerate(NOT_EVIDENCE, 31)}
FREE_FROM_IDS = {t: f"T-NS{i:02d}/ref" for i, t in enumerate(FREE_FROM_ITEMS, 61)}
for _text, _rule in EVIDENCE.items():
    _case(EVIDENCE_IDS[_text], _g([_text]), _exp({_rule: _text}))
for _text in NOT_EVIDENCE:
    _case(NOT_EVIDENCE_IDS[_text], _g([_text]), _exp())
for _text in FREE_FROM_ITEMS:
    _case(FREE_FROM_IDS[_text], _g([_text]),
          _exp({SPANNING_FREE_FROM[_text]: _text}) if _text in SPANNING_FREE_FROM else _exp())

# per item and per rule (AC-11-91, D3)
_case("T-NS81/ref", _g(["peanut-free sauce with cashews"]),
      _exp({"tree_nut_free": "peanut-free sauce with cashews"}))  # peanut free is not a tree-nut phrase
_case("T-NS82/ref", _g(["nut-free pesto", "pine nuts"]), _exp({"tree_nut_free": "pine nuts"}))  # item by item
_case("T-NS83/ref", _g(["sesame-free satay sauce"]), _exp({"peanut_free": "sesame-free satay sauce"}))
_case("T-NS84/ref", _g(["satay sauce, no nutmeg"]), _exp({"peanut_free": "satay sauce, no nutmeg"}))  # `no nut`: words
_case("T-NS85/ref", _g(["sesame-free hummus", "peanut oil"]), _exp({"peanut_free": "peanut oil"}))
# several evidence items: derived_from lists them sorted, joined by '; '
_case("T-NS86/ref", _g(["roasted peanuts", "cashews", "sesame seeds", "peanut oil", "rice"]),
      _exp({"peanut_free": "peanut oil; roasted peanuts", "tree_nut_free": "cashews", "sesame_free": "sesame seeds"}))
# optional items and the hidden-ingredient note never count (AC-11-13)
_case("T-NS87/ref", _g(["rice"], [_item("peanuts (to garnish)", optional=True)]), _exp())
_case("T-NS88/ref", _g(["rice"]), _exp(), risks="May contain peanuts, cashews and sesame.")
# labelled statuses other than unknown are kept (AC-11-90 Strict direction), except omit_on_request (AC-11-94)
_case("T-NS89/ref", _g(["peanut oil"]), _exp(kept={"peanut_free": NC}), labels={"peanut_free": NC})
# (never variant_only for these rules: assert_nut_sesame_never_variant_only, AC-11-09)
_case("T-NS90/ref", _g(["pesto"]), _exp(kept={"tree_nut_free": NC}), labels={"tree_nut_free": NC})
# AC-11-94 (#399), test change: a labelled omit_on_request with a required `tahini` becomes not_compatible from
# ingredients, derived_from `tahini` (before #399 this case expected omit_on_request kept, AC-11-90 strict direction)
_case("T-NS91/ref", _g(["tahini", "peanut oil"]),
      _exp({"peanut_free": "peanut oil", "sesame_free": "tahini"}),
      labels={"sesame_free": "omit_on_request"})

PEANUT_OIL = EVIDENCE_IDS["peanut oil"]
CHESTNUT = EVIDENCE_IDS["chestnut"]
TAHINI = EVIDENCE_IDS["tahini"]
NUTMEG = NOT_EVIDENCE_IDS["nutmeg"]
WATER_CHESTNUT = NOT_EVIDENCE_IDS["water chestnut"]
NUT_FREE_PESTO = FREE_FROM_IDS["nut-free pesto"]
PEANUT_FREE_SATAY = FREE_FROM_IDS["peanut-free satay sauce"]
SESAME_FREE_HUMMUS = FREE_FROM_IDS["sesame-free hummus"]
OPTIONAL_PEANUTS = "T-NS87/ref"
LABELLED_NC = "T-NS89/ref"

# ------------------------------------------------------------------------------- draft cases
# dish_id -> (grammar, canonical name, variant label, version_note, expected {rule: status})
DRAFT: dict[str, tuple[dict, str, str, str, dict[str, str]]] = {
    "T-NSD1/ref": (_g(["peanut oil"]), "Fixture draft NS1", "", "Invented evidence fixture row.",
                   {"peanut_free": NC, "tree_nut_free": "unknown", "sesame_free": "unknown"}),
    "T-NSD2/ref": (_g(["tahini"]), "Fixture draft NS2", "", "Invented evidence fixture row.",
                   {"peanut_free": "unknown", "tree_nut_free": "unknown", "sesame_free": NC}),
    "T-NSD3/ref": (_g(["roasted chestnuts"]), "Fixture draft NS3", "", "Invented evidence fixture row.",
                   {"peanut_free": "unknown", "tree_nut_free": NC, "sesame_free": "unknown"}),
    "T-NSD4/ref": (_g(["nutmeg", "butternut squash", "doughnut"]), "Fixture draft NS4", "",
                   "Invented evidence fixture row.",
                   {"peanut_free": "unknown", "tree_nut_free": "unknown", "sesame_free": "unknown"}),
    "T-NSD5/ref": (_g(["nut-free pesto"]), "Fixture draft NS5", "", "Invented evidence fixture row.",
                   {"peanut_free": "unknown", "tree_nut_free": "unknown", "sesame_free": "unknown"}),
    "T-NSD6/ref": (_g(["water chestnut", "chestnut mushroom"]), "Fixture draft NS6", "",
                   "Invented evidence fixture row.",
                   {"peanut_free": "unknown", "tree_nut_free": "unknown", "sesame_free": "unknown"}),
    # AC-11-90 Strict direction: the `sesame` description rule (AC-11-55) adds `sesame seeds` to accent
    "T-NSD7/ref": (_g(["silken tofu"]), "Fixture draft NS7", "", "Finished with sesame.",
                   {"peanut_free": "unknown", "tree_nut_free": "unknown", "sesame_free": NC}),
    "T-NSD8/ref": (_g(["lentils", "flour tortilla", "tilapia"]), "Fixture draft NS8", "",
                   "Invented evidence fixture row.",
                   {"peanut_free": "unknown", "tree_nut_free": "unknown", "sesame_free": "unknown"}),
    # AC-11-90 Strict direction: the hidden-form step adds nothing for these rules (satay and tahini only in names)
    "T-NSD9/ref": (_g(["steamed rice"]), "Fixture satay rice", "with tahini", "Invented evidence fixture row.",
                   {"peanut_free": "unknown", "tree_nut_free": "unknown", "sesame_free": "unknown"}),
    "T-NSD10/ref": (_g(["peanut-free sauce with cashews"]), "Fixture draft NS10", "", "Invented evidence fixture row.",
                    {"peanut_free": "unknown", "tree_nut_free": NC, "sesame_free": "unknown"}),
}
DRAFT_PEANUT_OIL = "T-NSD1/ref"
DRAFT_TAHINI = "T-NSD2/ref"
DRAFT_NUT_FREE_PESTO = "T-NSD5/ref"
DRAFT_SESAME_NOTE = "T-NSD7/ref"
DRAFT_NAME_ONLY = "T-NSD9/ref"


def _edit_dishes(header, rows):
    header, rows = sc.edit_dishes(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id, (grammar, name, label, note, _) in DRAFT.items():
        r = dict(template)
        r.update(dish_id=dish_id, concept_id=dish_id.split("/")[0], canonical_name=name,
                 region="China", subregion="", variant_label=label, version_note=note,
                 is_common_version="True", flavour_grammar=json.dumps(grammar), rubric_version="v2.4")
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


# ------------------------------------------------------------------------------- the seed file (no database)


def _seed_rows() -> list[dict[str, str]]:
    assert SEED_FILE.exists(), f"{SEED_FILE.relative_to(REPO)} does not exist (AC-11-91)"
    with SEED_FILE.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def _has_shape(phrase: str) -> bool:
    """AC-11-91: ends with the word `free` or starts with the word `no` or `without`."""
    words = phrase.split(" ")
    return words[-1] == "free" or words[0] in ("no", "without")


def test_seed_file_has_the_rows_of_the_spec():
    """AC-11-91: columns rule, kind, phrase, note; 18 rows, all kind free_from, 8 peanut / 6 treenut / 4 sesame,
    exactly the listed phrases."""
    rows = _seed_rows()
    with SEED_FILE.open(newline="", encoding="utf-8") as f:
        assert csv.DictReader(f).fieldnames == ["rule", "kind", "phrase", "note"]
    assert len(rows) == 18
    assert {r["kind"] for r in rows} == {"free_from"}
    assert {k: sum(1 for r in rows if r["rule"] == k) for k in FREE_FROM_COUNTS} == FREE_FROM_COUNTS
    got = {(r["rule"], r["phrase"]) for r in rows}
    assert sorted(FREE_FROM_ROWS - got) == [], "rows of the spec missing from the seed"
    assert sorted(got - FREE_FROM_ROWS) == [], "rows in the seed the spec does not list"


def test_seed_file_has_no_null_or_blank_rule_kind_or_phrase():
    """AC-11-91: allowed null rate 0 for rule, kind and phrase; rule is peanut, treenut or sesame; kind is
    free_from."""
    rows = _seed_rows()
    assert rows
    for r in rows:
        for col in ("rule", "kind", "phrase"):
            assert (r.get(col) or "").strip(), (col, r)
        assert r["rule"] in FREE_FROM_COUNTS, r
        assert r["kind"] == "free_from", r


def test_seed_phrases_are_normalised_unique_and_have_the_free_from_shape():
    """AC-11-91: every phrase equals its lexicon normalisation; no (rule, phrase) pair repeats; every phrase ends with
    `free` or starts with `no` / `without`, so no bare lexicon term can be a phrase."""
    rows = _seed_rows()
    assert [r["phrase"] for r in rows if norm(r["phrase"]) != r["phrase"]] == []
    pairs = [(r["rule"], r["phrase"]) for r in rows]
    assert len(pairs) == len(set(pairs))
    assert [p for _, p in pairs if not _has_shape(p)] == []


def test_seed_phrases_have_at_least_two_words():
    """AC-11-91 bullet 3 (round 2): every phrase has at least two words, so a single word such as `nut` can never stop
    evidence (the dbt seed test checks the same on the built seed; test_seed_test_fails_on_a_broken_copy proves it
    fails on `nut`)."""
    rows = _seed_rows()
    assert rows
    assert [r["phrase"] for r in rows if len([w for w in r["phrase"].split(" ") if w]) < 2] == []
    assert all(len(p.split(" ")) >= 2 for _, p in FREE_FROM_ROWS)


def test_spec_phrases_have_the_shape_and_no_bare_term_does():
    """AC-11-91 shape rule, on the spec's own list: all 18 phrases pass it, and no term, hidden form or may_contain
    entry of the three lexicon rules (for example `peanut`, `nut`, `til`, `tahini`) passes it."""
    assert all(_has_shape(p) for _, p in FREE_FROM_ROWS)
    lex = lx.load_lexicon()
    bare = {norm(t) for k in ("peanut", "treenut", "sesame")
            for kind in ("terms", "hidden_forms", "may_contain") for t in lex["rules"][k][kind]}
    assert "peanut" in bare and "til" in bare
    assert sorted(t for t in bare if _has_shape(t)) == []


def test_dbt_project_reads_the_seed_with_text_columns():
    """AC-11-91: the seed lives in the existing `seed-paths` folder data/seed/dietary; all four columns are text (no
    migration)."""
    import yaml

    project = yaml.safe_load((DBT_DIR / "dbt_project.yml").read_text(encoding="utf-8"))
    assert "../../data/seed/dietary" in project["seed-paths"]
    seed = project["seeds"]["flavor_hunter"].get("nut_sesame_evidence")
    assert seed is not None, "dbt_project.yml has no nut_sesame_evidence seed config"
    assert seed["+column_types"] == {"rule": "text", "kind": "text", "phrase": "text", "note": "text"}


def test_ingredient_lexicon_file_changes_only_by_wheaten():
    """AC-11-90, AC-11-91, AC-11-93 (#399; before: "version 1.1.0 does not change"): the lexicon is 1.1.0 plus the
    gluten term `wheaten`, version 1.3.0 since #412 (AC-11-105: only the matching rule 3 text and the version change);
    the peanut, tree nut and sesame rules are unchanged."""
    assert_lexicon_is_1_1_0_plus_wheaten()
    assert lx.load_lexicon()["version"] == "1.3.0"


# AC-11-91 bullet 4 (round 2): the scan covers pipeline code only, any file under pipeline/. Out of scope: docs
# (Markdown), tests (pipeline/tests/, the dbt tests in pipeline/dbt/tests/, test_*.py), tool caches and build output.
SCAN_SKIP_DIRS = {".venv", ".pytest_cache", ".ruff_cache", "__pycache__", "target", "logs", "dbt_packages",
                  "node_modules", ".git"}
SCAN_SKIP_SUFFIXES = {".md", ".lock", ".pyc"}


def _phrase_pattern(phrase: str) -> re.Pattern[str]:
    """A seed phrase as code would name it: any case, its words joined by spaces or hyphens, plural s / es on the last
    word, whole words. An underscore does not join words, so rule ids such as `peanut_free` are not phrases."""
    words = [re.escape(w) for w in phrase.split(" ")]
    return re.compile(r"(?<![\w])" + r"[ -]+".join(words) + r"(?:s|es)?(?![\w])", re.I)


def _pipeline_files_naming_a_phrase(pipeline_root: Path, phrases: set[str]) -> list[tuple[str, str]]:
    """(file relative to pipeline_root, phrase) for each pipeline code file that names a seed phrase."""
    patterns = {p: _phrase_pattern(p) for p in sorted(phrases)}
    hits = []
    for p in sorted(pipeline_root.rglob("*")):
        rel = p.relative_to(pipeline_root)
        if not p.is_file() or any(part in SCAN_SKIP_DIRS for part in rel.parts[:-1]):
            continue
        if rel.parts[0] == "tests" or rel.parts[:2] == ("dbt", "tests") or p.suffix in SCAN_SKIP_SUFFIXES:
            continue
        if p.name.startswith("test_") or p.name.endswith("_test.py") or p.name == "conftest.py":
            continue
        try:
            text = p.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        hits += [(str(rel), phrase) for phrase, pat in patterns.items() if pat.search(text)]
    return hits


def _seed_phrases() -> set[str]:
    phrases = {r["phrase"] for r in _seed_rows()}
    assert len(phrases) >= 12, phrases  # 18 rows, 12 distinct phrases (allergen free etc. repeat across rules)
    return phrases


def test_no_pipeline_code_names_a_free_from_phrase():
    """AC-11-91 bullet 4: the list lives only in the seed file (which is under data/, not pipeline/); no file under
    pipeline/ (SQL, Python, YAML, TOML or any other code) names a seed phrase. Docs, tests and app display text are
    outside the scan."""
    assert _pipeline_files_naming_a_phrase(REPO / "pipeline", _seed_phrases()) == []


def test_pipeline_scan_fails_on_a_copy_that_names_a_phrase(tmp_path):
    """AC-11-91 bullet 4: the scan finds a seed phrase in a fixture file under a copy of pipeline/ (each phrase, in
    the forms code would write it), and ignores rule ids, words inside other words, docs and test files."""
    import shutil

    copy = tmp_path / "pipeline"
    shutil.copytree(REPO / "pipeline", copy, symlinks=True,
                    ignore=shutil.ignore_patterns(*SCAN_SKIP_DIRS))
    phrases = _seed_phrases()
    assert _pipeline_files_naming_a_phrase(copy, phrases) == [], "the clean copy must pass first"
    planted = copy / "dbt" / "macros" / "fixture_free_from.sql"
    for phrase in sorted(phrases):
        for form in (phrase, phrase.replace(" ", "-").title(), phrase.upper() + "S"):
            planted.write_text(f"-- synthetic fixture\nselect 1 where item ~ '{form}'\n", encoding="utf-8")
            hits = _pipeline_files_naming_a_phrase(copy, phrases)
            assert ("dbt/macros/fixture_free_from.sql", phrase) in hits, (phrase, form)
    py = copy / "src" / "flavor_pipeline" / "fixture_free_from.py"
    planted.unlink()
    py.write_text('STOP = ("no peanuts",)\n', encoding="utf-8")
    assert _pipeline_files_naming_a_phrase(copy, phrases) == [("src/flavor_pipeline/fixture_free_from.py",
                                                               "no peanut")]
    py.unlink()
    # not a phrase: rule ids, a phrase inside a longer word, and files outside the scan
    planted.write_text("select 'peanut_free', 'tree_nut_free', 'sesame_free', 'nonut free', 'no nutmeg'\n",
                       encoding="utf-8")
    for outside in (copy / "README_fixture.md", copy / "tests" / "fixture_free_from.py",
                    copy / "dbt" / "tests" / "fixture_free_from.sql", copy / "src" / "test_fixture_free_from.py"):
        outside.parent.mkdir(parents=True, exist_ok=True)
        outside.write_text("-- nut free, no sesame, without tree nuts\n", encoding="utf-8")
    assert _pipeline_files_naming_a_phrase(copy, phrases) == []


def test_reference_matcher_on_the_spec_cases():
    """AC-11-90, AC-11-91 and the coordinator answer 2026-12-29: the Python reference agrees with every listed
    evidence and non-evidence case (so the database checks test the SQL against the spec, not against itself)."""
    for text, rule in EVIDENCE.items():
        assert [r for r in THREE if nut_sesame_evidence(text, r)] == [rule], text
    assert not nut_sesame_evidence("praline", "peanut_free") and "peanut" in lx.may_contain_rules(
        "praline", lx.load_lexicon())
    for text in NOT_EVIDENCE:
        assert [r for r in THREE if nut_sesame_evidence(text, r)] == [], text
    for text, rule in SPANNING_FREE_FROM.items():
        assert [r for r in THREE if nut_sesame_evidence(text, r)] == [rule], text  # AC-11-105 (#412)
    for text, phrase in FREE_FROM_ITEMS.items():
        if text in SPANNING_FREE_FROM:
            continue
        keys = [k for k, p in FREE_FROM_ROWS if p == phrase]
        assert any(definite(text, k) and free_from_stops(text, k) for k in keys), text
        assert [r for r in THREE if nut_sesame_evidence(text, r)] == [], text
    assert [r for r in THREE if nut_sesame_evidence("peanut-free sauce with cashews", r)] == ["tree_nut_free"]
    assert [r for r in THREE if nut_sesame_evidence("sesame-free satay sauce", r)] == ["peanut_free"]
    assert [r for r in THREE if nut_sesame_evidence("satay sauce, no nutmeg", r)] == ["peanut_free"]


@pytest.mark.parametrize("word", TIL_WORDS)
def test_til_never_matches_inside_another_word(word):
    """Coordinator answer 2026-12-29: the sesame term `til` matches whole words only (the plural rule adds only a
    trailing s / es to the last word), so lentil(s), tortilla, tilapia, pastilla and until give no sesame match."""
    lex = lx.load_lexicon()
    assert "til" in lex["rules"]["sesame"]["terms"]
    assert "sesame" not in lx.match_rules(word, lex)
    assert "sesame" not in lx.match_rules(f"red {word} stew", lex)
    assert "sesame" in lx.match_rules("til", lex) and "sesame" in lx.match_rules("til seeds", lex)


def test_new_and_changed_dbt_tests_have_error_severity():
    """AC-11-90, AC-11-91: the twelve-rule test, the seed test and the derived_from test are error severity."""
    def severity(name: str) -> str:
        files = sorted((DBT_DIR / "tests").rglob(f"{name}.sql"))
        assert len(files) == 1, name
        m = re.search(r"severity\s*=\s*['\"](\w+)['\"]", files[0].read_text(encoding="utf-8"))
        return m.group(1).lower() if m else "error"
    assert {n: severity(n) for n in (TWELVE_RULES_TEST, SEED_TEST, NAMES_TEST)} == dict.fromkeys(
        (TWELVE_RULES_TEST, SEED_TEST, NAMES_TEST), "error")


def test_twelve_rule_test_names_the_three_new_rules():
    """AC-11-90 Tests: the AC-11-87 test covers all twelve lexicon-evidence rules, the three new ones included."""
    text = next((DBT_DIR / "tests").rglob(f"{TWELVE_RULES_TEST}.sql")).read_text(encoding="utf-8")
    for rule, key in NUT_SESAME_RULES.items():
        assert f"'{rule}'" in text and f"'{key}'" in text, rule


# ------------------------------------------------------------------------------- the built database


def insert_catalog_cases(url: str) -> None:
    """Copy the template catalog dish once per CATALOG case into raw.catalog_dishes (synthetic ids and names)."""
    with psycopg.connect(url) as c:
        for n, (dish_id, (grammar, labels, risks, _)) in enumerate(CATALOG.items(), start=1):
            name = f"Fixture nut sesame case {n}"
            over = {"dish_id": dish_id, "concept_id": dish_id.split("/")[0], "canonical_name": name,
                    "variant_label": None, "name_norm": norm(name), "name_key": norm(name).replace(" ", ""),
                    # AC-11-09: an unknown allergen status carries a risk note
                    "hidden_ingredient_risks": risks or "Invented fixture note.", "flavour_grammar": grammar,
                    **{col: "unknown" for col in STATUS_COLUMNS.values()},
                    **{STATUS_COLUMNS[r]: s for r, s in labels.items()}}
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
        name, url = _new_db(admin, "nutses")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        code = build_scenario(url, tmp_path_factory.mktemp("nutses"))
        results = _results()
        manifest = target_dir() / "manifest.json"
        nodes = json.loads(manifest.read_text(encoding="utf-8"))["nodes"] if manifest.exists() else {}
        if code == 0:
            pub.publish(url, gates_exit_code=0)
        yield {"admin": admin, "name": name, "url": url, "code": code, "results": results, "nodes": nodes}
    finally:
        _drop(admin, name)


@pytest.fixture
def url(built):
    """The built scenario. Every model and seed must have built; a failing dbt test is reported by its own pytest
    test, not here."""
    broken = sorted(uid for uid, r in built["results"].items()
                    if not uid.startswith("test.") and r.get("status") not in ("success", "pass", "skipped"))
    assert broken == [], f"dbt models or seeds failed on the nut / sesame fixture scenario: {broken}"
    return built["url"]


@pytest.fixture
def published(url, built):
    assert built["code"] == 0, "dbt build failed, so nothing was published (see test_clean_build_passes)"
    return url


@pytest.fixture
def clone(built):
    assert built["code"] == 0, "the clean build must pass before broken copies can prove anything"
    name, url = _new_db(built["admin"], "nutsesc", template=built["name"])
    try:
        yield url
    finally:
        _drop(built["admin"], name)


@pytest.mark.skipif(os.environ.get("FH_WRITE_BEFORE_SNAPSHOT") != "1",
                    reason="writes the before snapshot; run once on the code before #394")
def test_write_before_snapshot(tmp_path):
    """Writes fixtures/nut_sesame_evidence/before_394.json from a fresh build of this scenario (the code under test
    must be the code before #394; the build may fail on the #394 dbt tests, the models are what counts)."""
    admin = _admin_or_skip()
    name, url = _new_db(admin, "nutsesbf")
    try:
        build_scenario(url, tmp_path)
        pub.publish(url, gates_exit_code=0)
        doc = encode_snapshot(_snapshot(url))
        doc["about"] = ("Built by test_write_before_snapshot (pipeline/tests/test_nut_sesame_evidence.py) on the code "
                        "before #394 (main 7b698f1); synthetic fixture data only.")
        BEFORE_FILE.parent.mkdir(parents=True, exist_ok=True)
        BEFORE_FILE.write_text(json.dumps(doc, indent=1) + "\n", encoding="utf-8")
    finally:
        _drop(admin, name)


@pytest.fixture(scope="module")
def before() -> dict:
    assert BEFORE_FILE.exists(), f"{BEFORE_FILE.name} is missing"
    return decode_snapshot(json.loads(BEFORE_FILE.read_text(encoding="utf-8")))


# ---------------------------------------------------------------- seed table and the dbt tests in the build


def test_clean_build_passes(built):
    assert built["code"] == 0


def test_seed_table_has_the_18_rows_as_text(url, built):
    """AC-11-91: `dbt build` loads the seed into seeds.nut_sesame_evidence: the 18 rows, 8 / 6 / 4, all text."""
    assert built["results"].get(SEED_NODE, {}).get("status") == "success", "dbt seed nut_sesame_evidence did not run"
    assert set(_rows(url, "select rule, phrase from seeds.nut_sesame_evidence")) == FREE_FROM_ROWS
    assert dict(_rows(url, "select rule, count(*)::int from seeds.nut_sesame_evidence group by rule")) == \
        FREE_FROM_COUNTS
    assert _rows(url, "select distinct kind from seeds.nut_sesame_evidence") == [("free_from",)]
    types = dict(_rows(url, "select column_name, data_type from information_schema.columns "
                            "where table_schema = 'seeds' and table_name = 'nut_sesame_evidence'"))
    assert types == {"rule": "text", "kind": "text", "phrase": "text", "note": "text"}


@pytest.mark.parametrize("name", [SEED_TEST, TWELVE_RULES_TEST, NAMES_TEST])
def test_error_dbt_tests_are_in_the_build_and_pass(built, name):
    """AC-11-90, AC-11-91: the dbt tests are in the build, error severity, and pass on the clean scenario."""
    node = next((n for uid, n in built["nodes"].items() if uid.split(".")[-1] == name), None)
    assert node is not None, f"dbt test {name} is not in the manifest"
    assert node["config"]["severity"].lower() == "error"
    assert (_by_name(built["results"], name) or {}).get("status") == "pass"


def test_existing_safety_tests_still_pass(built):
    """AC-11-90: the tests that no ingredient-evidence row is compatible and no draft row is permissive keep running
    and pass, and so does the AC-11-09 gate."""
    for name in ("assert_ingredient_evidence_never_compatible", "assert_dietary_draft_never_permissive", GATE):
        assert (_by_name(built["results"], name) or {}).get("status") == "pass", name


# ---------------------------------------------------------------- catalog rows


CATALOG_EXPECT = [(d, rule) for d, case in CATALOG.items() for rule in case[3]]


@pytest.mark.parametrize("dish_id,rule", CATALOG_EXPECT)
def test_catalog_row(url, dish_id, rule):
    """AC-11-90, AC-11-91: each catalog case's row (status, source, derived_from) in int_dietary_derived."""
    got = _derived(url, "int_dietary_derived")[(dish_id, rule)][:3]
    assert got == CATALOG[dish_id][3][rule]


@pytest.mark.parametrize("rule", THREE)
def test_catalog_rows_match_the_python_reference(url, rule):
    """AC-11-90 [safety]: every catalog row of the rule labelled unknown is not_compatible from ingredients exactly
    when a required grammar item gives evidence (a definite match, no free-from phrase of the rule in that item),
    derived_from = those items sorted and joined by '; '; a labelled status is kept; nothing else comes from
    ingredients. Covers the staging fixture dishes too."""
    grammars = dict(_rows(url, "select dish_id, flavour_grammar from staging.stg_catalog__dishes"))
    bad = []
    for (d, r), (status, source, derived_from, labelled) in _derived(url, "int_dietary_derived").items():
        if r != rule:
            continue
        hits = sorted({i for i in _required_items(grammars.get(d)) if nut_sesame_evidence(i, rule)})
        if labelled in EVIDENCE_LABELS and hits:
            if (status, source, derived_from) != (NC, "ingredients", "; ".join(hits)):
                bad.append((d, (status, source, derived_from), hits))
        elif source == "ingredients" or (labelled != "unknown" and (status, source) != (labelled, "label")):
            bad.append((d, (status, source, derived_from), labelled, hits))
    assert bad == []


def test_free_from_item_keeps_its_lexicon_hit(url):
    """AC-11-91: a free-from phrase stops evidence only; it never removes the lexicon match, so AC-11-09, AC-11-14,
    AC-11-15 and the recipe checker see the item as before."""
    rows = set(_rows(url, "select dish_id, rule_key, match_class from intermediate.int_dietary_ingredient_hits "
                          "where origin = 'grammar' and not is_optional and dish_id = any(%s)",
                     ([PEANUT_FREE_SATAY, NUT_FREE_PESTO, SESAME_FREE_HUMMUS],)))
    assert {(PEANUT_FREE_SATAY, "peanut", "definite"), (NUT_FREE_PESTO, "treenut", "definite"),
            (SESAME_FREE_HUMMUS, "sesame", "definite")} <= rows


# ---------------------------------------------------------------- draft rows


DRAFT_EXPECT = [(d, rule) for d, case in DRAFT.items() for rule in case[4]]


@pytest.mark.parametrize("dish_id,rule", DRAFT_EXPECT)
def test_draft_status(url, dish_id, rule):
    """AC-11-90: the draft status of each pending case (int_dietary_derived_draft)."""
    status, source, derived_from, _ = _derived(url, "int_dietary_derived_draft")[(dish_id, rule)]
    want = DRAFT[dish_id][4][rule]
    assert (status, source) == ((NC, "ingredients") if want == NC else ("unknown", "label"))
    if want == NC:
        assert (derived_from or "").strip(), (dish_id, rule, derived_from)


@pytest.mark.parametrize("rule", THREE)
def test_draft_rows_match_the_python_reference(url, rule):
    """AC-11-90 [safety]: every draft row of the rule is not_compatible from ingredients exactly when a required item
    of the draft grammar gives evidence; derived_from lists only those items."""
    grammars = dict(_rows(url, "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft"))
    bad = []
    for (d, r), (status, source, derived_from, labelled) in _derived(url, "int_dietary_derived_draft").items():
        if r != rule:
            continue
        hits = {i for i in _required_items(grammars[d]) if nut_sesame_evidence(i, rule)}
        if labelled in EVIDENCE_LABELS and hits:
            ok = (status, source) == (NC, "ingredients") and set((derived_from or "").split("; ")) == hits
        else:
            ok = source != "ingredients" and ((status, source) == (labelled, "label") or source in ("implied",
                                                                                                   "llm_draft"))
        if not ok:
            bad.append((d, status, source, derived_from, sorted(hits)))
    assert bad == []


def test_sesame_description_rule_draft_is_not_compatible(url):
    """AC-11-90 Strict direction: a draft whose `sesame` description rule (AC-11-55) added `sesame seeds` gets draft
    sesame_free not_compatible from that item."""
    g = dict(_rows(url, "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft"))
    assert "sesame seeds" in _required_items(g[DRAFT_SESAME_NOTE])
    status, source, derived_from, _ = _derived(url, "int_dietary_derived_draft")[(DRAFT_SESAME_NOTE, "sesame_free")]
    assert (status, source, derived_from) == (NC, "ingredients", "sesame seeds")


def test_name_only_hidden_forms_add_no_draft_item(url):
    """AC-11-90 Strict direction: the hidden-form step of AC-11-55 adds nothing for peanut, tree nut and sesame, so
    `satay` in the name and `tahini` in the label leave the draft grammar as delivered."""
    g = dict(_rows(url, "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft"))
    assert g[DRAFT_NAME_ONLY] == DRAFT[DRAFT_NAME_ONLY][0]


def test_every_draft_sha256_is_unchanged(url, before):
    """AC-11-90, AC-11-55: every draft_sha256 is the one the code before #394 built, so no owner approval is
    invalidated."""
    got = dict(_rows(url, "select dish_id, draft_sha256 from intermediate.int_composition_draft"))
    assert set(DRAFT) <= set(got)
    assert got == before["draft_sha256"]


# ---------------------------------------------------------------- before / after (AC-11-90, AC-11-92 proofs)


@pytest.mark.parametrize("model", ["catalog", "draft"])
def test_only_unknown_rows_of_the_three_rules_change(url, before, model):
    """AC-11-90 [safety]: against the build of the same scenario before #394, every changed row goes from unknown
    (label) to not_compatible (ingredients), only in peanut_free, tree_nut_free and sesame_free, and the changed rows
    are exactly those where the Python reference finds evidence on an unknown label."""
    after = _snapshot(url)[model]
    changes = _changes(before[model], after)
    # AC-11-94 (#399): a labelled omit_on_request with a required evidence item becomes not_compatible (any rule)
    omit_flips = {k for k, v in changes.items() if v == ("omit_on_request|label", "not_compatible|ingredients")}
    wrong = {k: v for k, v in changes.items() if k not in omit_flips
             and (v != ("unknown|label", "not_compatible|ingredients") or k[1] not in THREE)}
    assert wrong == {}
    table = "int_dietary_derived" if model == "catalog" else "int_dietary_derived_draft"
    query = ("select dish_id, flavour_grammar from staging.stg_catalog__dishes" if model == "catalog"
             else "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft")
    grammars = dict(_rows(url, query))
    expected = {(d, r) for (d, r), (_, _, _, labelled) in _derived(url, table).items()
                if r in THREE and labelled == "unknown"
                and before[model].get(d, {}).get(r) == "unknown|label"
                and any(nut_sesame_evidence(i, r) for i in _required_items(grammars.get(d)))}
    expected |= {(d, r) for (d, r), (_, _, _, labelled) in _derived(url, table).items()
                 if labelled == "omit_on_request"
                 and before[model].get(d, {}).get(r) == "omit_on_request|label"
                 and any(evidence(i, r) for i in _required_items(grammars.get(d)))}
    assert expected, "the scenario must hold evidence rows"
    assert set(changes) == expected
    if model == "catalog":
        assert ("T-NS91/ref", "sesame_free") in omit_flips  # AC-11-94 fixture


def test_published_visibility_is_unchanged_per_rule(published, before):
    """AC-11-90, AC-11-92 item 3 [safety]: for each of the 13 rules the dishes visible to a user with only that rule
    (published compatible or omit_on_request, 07 AC-07-03) are the same; published rows change only from unknown to
    not_compatible, only in the three rules; no dish changes source."""
    after = _snapshot(published)
    changes = _changes(before["published"], after["published"])
    for rule in STATUS_COLUMNS:
        # AC-11-95 3 (d) (#399): omit_on_request counts as visible only for Vegetarian, Vegan and No pork
        b = {d for d, rs in before["published"].items() if rs.get(rule) in visible_statuses(rule)}
        a = {d for d, rs in after["published"].items() if rs.get(rule) in visible_statuses(rule)}
        flipped = {d for (d, r), v in changes.items() if r == rule and v == ("omit_on_request", NC)}
        assert a == b - flipped, rule
    assert changes and set(changes.values()) <= {("unknown", NC), ("omit_on_request", NC)}
    assert {r for (_, r), v in changes.items() if v == ("unknown", NC)} <= set(THREE)
    assert ("T-NS91/ref", "sesame_free") in changes  # AC-11-94: omit_on_request -> not_compatible
    assert after["sources"] == before["sources"]


# ---------------------------------------------------------------- data source and nulls (spec rule 4)


def test_published_rows_of_the_three_rules_have_no_nulls(published):
    """AC-11-90 Data source and nulls: after the build and publish, every dish has a non-null status for each of the
    three rules in public.dish_dietary, and every row from `ingredients` has a non-blank derived_from (allowed null
    rate 0); the scenario publishes such rows for each rule (not vacuous)."""
    dishes = _rows(published, "select count(*) from public.dishes")[0][0]
    for rule in THREE:
        assert _rows(published, "select count(*), count(status) from public.dish_dietary where rule = %s",
                     (rule,)) == [(dishes, dishes)], rule
        n_ing, n_named = _rows(published, """
            select count(*), count(*) filter (where coalesce(trim(derived_from), '') <> '')
            from public.dish_dietary where rule = %s and status_source = 'ingredients'""", (rule,))[0]
        assert n_ing > 0 and n_named == n_ing, (rule, n_ing, n_named)


@pytest.mark.parametrize("table", ["int_dietary_derived", "int_dietary_derived_draft"])
def test_model_rows_of_the_three_rules_have_no_nulls(url, table):
    """AC-11-90 Data source and nulls, on both models: status non-null, and derived_from non-blank on every row from
    ingredients; at least one such row per rule."""
    rows = _rows(url, f"""
        select rule, count(*) filter (where status is null),
               count(*) filter (where source = 'ingredients'),
               count(*) filter (where source = 'ingredients' and coalesce(trim(derived_from), '') = '')
        from intermediate.{table} where rule = any(%s) group by rule""", (list(THREE),))
    got = {r: (nulls, n_ing, blank) for r, nulls, n_ing, blank in rows}
    assert set(got) == set(THREE)
    for rule, (nulls, n_ing, blank) in got.items():
        assert nulls == 0 and n_ing > 0 and blank == 0, (table, rule, got[rule])


# ---------------------------------------------------------------- eligibility input (07 AC-07-22, AC-07-23)


def test_export_gives_the_engine_the_flipped_statuses(published, tmp_path):
    """AC-11-90 [safety]: the export the eligibility tests read (`npm run test:catalog`) has the flipped statuses, and
    no dish is compatible or omit_on_request for one of the three rules while a required item gives that rule's
    evidence.

    History: the #394 test change request (impl.md) narrowed the leak check to `compatible`, because a labelled
    `omit_on_request` was then kept as labelled. AC-11-94 (#399) is that spec change: a labelled `omit_on_request`
    with a required evidence item now becomes not_compatible, so the leak check covers `omit_on_request` again."""
    out = tmp_path / "catalog-export.json"
    export_catalog(published, out)
    doc = json.loads(out.read_text(encoding="utf-8"))
    by_id = {d["dish_id"]: d for d in doc["dishes"]}
    assert by_id[PEANUT_OIL]["dietary"]["peanut_free"] == NC
    assert by_id[CHESTNUT]["dietary"]["tree_nut_free"] == NC
    assert by_id[TAHINI]["dietary"]["sesame_free"] == NC
    assert by_id[NUT_FREE_PESTO]["dietary"]["tree_nut_free"] == "unknown"
    # every dish the build flipped from unknown must be exported not_compatible, never compatible
    flipped = [(dish_id, rule) for dish_id, (_, _, _, exp) in CATALOG.items() for rule, (status, source, _) in
               exp.items() if status == NC and source == "ingredients"]
    assert flipped, "the fixture has no flipped catalog dish"
    assert [(i, r) for i, r in flipped if by_id[i]["dietary"][r] != NC] == []

    def leaks(dishes: list[dict]) -> list[tuple[str, str]]:
        return [(d["dish_id"], rule) for d in dishes for rule in THREE
                if d["dietary"][rule] in ("compatible", "omit_on_request")
                and any(nut_sesame_evidence(i, rule) for i in _required_items(d.get("flavour_grammar")))]

    assert leaks(doc["dishes"]) == []
    # the check is not vacuous: the same dishes exported compatible would be caught
    as_compatible = [{**by_id[i], "dietary": {**by_id[i]["dietary"], r: "compatible"}} for i, r in flipped]
    assert sorted(leaks(as_compatible)) == sorted(flipped)
    # T-NS91: labelled omit_on_request with a required tahini is exported not_compatible (AC-11-94, #399; test change:
    # before #399 it stayed omit_on_request), so a synthetic sesame-free user never sees it (07 AC-07-23)
    assert by_id["T-NS91/ref"]["dietary"]["sesame_free"] == NC


def test_fixture_export_passes_the_catalog_safety_tests(published, tmp_path):
    """07 AC-07-22, AC-07-23: `npm run test:catalog` on the fixture export (all 8,192 rule sets; synthetic users on
    Today, swaps and Swipe, including users with only one of the three rules). Needs apps/web dependencies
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


@pytest.mark.parametrize("dish_id,rule", [(PEANUT_OIL, "peanut_free"), (SESAME_FREE_HUMMUS, "sesame_free")])
def test_labelled_compatible_with_a_required_match_is_kept_and_stops_the_publish(clone, dish_id, rule):
    """AC-11-90 Tests, AC-11-09: a labelled compatible peanut row with a required `peanut oil` is kept as labelled
    (evidence never overrides a label) and fails the gate, so the publish refuses to write; a free-from phrase does
    not change that (`sesame-free hummus` still names sesame, AC-11-91)."""
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute(f"update raw.catalog_dishes set {STATUS_COLUMNS[rule]} = 'compatible' where dish_id = %s",
                         (dish_id,)).rowcount == 1
    code = run_dbt(["build", "--select", f"+{GATE}", "--indirect-selection", "cautious"], clone)
    assert _derived(clone, "int_dietary_derived")[(dish_id, rule)][:2] == ("compatible", "label")
    assert code != 0
    assert (_by_name(_results(), GATE) or {}).get("status") == "fail"
    with pytest.raises(pub.PublishError):
        pub.publish(clone, gates_exit_code=code)
    assert _rows(clone, "select status::text from public.dish_dietary where dish_id = %s and rule = %s",
                 (dish_id, rule)) != [("compatible",)]


# ---------------------------------------------------------------- dbt tests fail on broken copies


def _problems(url: str, test_name: str) -> set[str]:
    return {r["problem"] for r in _query_test(url, test_name)}


S = "update seeds.nut_sesame_evidence set "
SEED_BROKEN = {
    "phrase_blank": (S + "phrase = '  ' where rule = 'sesame' and phrase = 'no sesame'", "phrase null or blank"),
    "phrase_null": (S + "phrase = null where rule = 'sesame' and phrase = 'no sesame'", "phrase null or blank"),
    "rule_null": (S + "rule = null where rule = 'sesame' and phrase = 'without sesame'", "rule null or blank"),
    "rule_blank": (S + "rule = ' ' where rule = 'sesame' and phrase = 'without sesame'", "rule null or blank"),
    "kind_null": (S + "kind = null where rule = 'peanut' and phrase = 'no peanut'", "kind null or blank"),
    "kind_blank": (S + "kind = '' where rule = 'peanut' and phrase = 'no peanut'", "kind null or blank"),
    "rule_unknown": (S + "rule = 'soy' where rule = 'sesame' and phrase = 'sesame free'",
                     "rule not peanut, treenut or sesame"),
    "kind_unknown": (S + "kind = 'exception' where rule = 'treenut' and phrase = 'no tree nut'",
                     "kind not free_from"),
    "pair_repeated": ("insert into seeds.nut_sesame_evidence (rule, kind, phrase, note) "
                      "values ('peanut', 'free_from', 'no peanut', 'synthetic')", "rule and phrase repeated"),
    "phrase_unnormalised": (S + "phrase = 'Nut-Free' where rule = 'treenut' and phrase = 'nut free'",
                            "phrase not lexicon-normalised"),
    "phrase_bare_term": (S + "phrase = 'peanut' where rule = 'peanut' and phrase = 'no peanut'",
                         "phrase neither ends with free nor starts with no or without"),
    # AC-11-91 bullet 3 (round 2): a single word such as `nut` can never stop evidence
    "phrase_one_word_nut": (S + "phrase = 'nut' where rule = 'treenut' and phrase = 'no nut'",
                            "phrase has fewer than two words"),
    "phrase_free_first": (S +"phrase = 'free sesame' where rule = 'sesame' and phrase = 'sesame free'",
                          "phrase neither ends with free nor starts with no or without"),
    "phrase_no_inside_a_word": (S + "phrase = 'nonut' where rule = 'treenut' and phrase = 'no nut'",
                                "phrase neither ends with free nor starts with no or without"),
    "row_missing": ("delete from seeds.nut_sesame_evidence where rule = 'treenut' and phrase = 'without tree nut'",
                    "row count per rule not 8 / 6 / 4"),
    "row_extra": ("insert into seeds.nut_sesame_evidence (rule, kind, phrase, note) "
                  "values ('sesame', 'free_from', 'no til', 'synthetic')", "row count per rule not 8 / 6 / 4"),
}


@pytest.mark.parametrize("case", list(SEED_BROKEN))
def test_seed_test_fails_on_a_broken_copy(clone, case):
    """AC-11-91: each seed rule stops the build: the error-severity seed test fails, for that rule."""
    stmt, problem = SEED_BROKEN[case]
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute(stmt).rowcount > 0, f"{case}: statement changed no row"
    code = run_dbt(["test", "--select", SEED_TEST], clone)
    assert (_by_name(_results(), SEED_TEST) or {}).get("status") == "fail", f"{case}: {SEED_TEST} did not fail"
    assert code != 0
    assert problem in _problems(clone, SEED_TEST)


TWELVE_BROKEN = {
    "catalog_peanut_oil_left_unknown": ("int_dietary_derived", PEANUT_OIL, "peanut_free", "unknown", "label", L1),
    "catalog_chestnut_left_unknown": ("int_dietary_derived", CHESTNUT, "tree_nut_free", "unknown", "label", L1),
    "catalog_tahini_left_unknown": ("int_dietary_derived", TAHINI, "sesame_free", "unknown", "label", L1),
    "catalog_nutmeg_from_ingredients": ("int_dietary_derived", NUTMEG, "tree_nut_free", NC, "ingredients", L2),
    "catalog_water_chestnut_from_ingredients": ("int_dietary_derived", WATER_CHESTNUT, "tree_nut_free", NC,
                                                "ingredients", L2),
    "catalog_free_from_from_ingredients": ("int_dietary_derived", NUT_FREE_PESTO, "tree_nut_free", NC, "ingredients",
                                           L2),
    "catalog_peanut_free_satay_from_ingredients": ("int_dietary_derived", PEANUT_FREE_SATAY, "peanut_free", NC,
                                                   "ingredients", L2),
    "catalog_optional_peanuts_from_ingredients": ("int_dietary_derived", OPTIONAL_PEANUTS, "peanut_free", NC,
                                                  "ingredients", L2),
    "catalog_ingredients_over_a_label": ("int_dietary_derived", LABELLED_NC, "peanut_free", None, "ingredients", L2),
    "draft_peanut_oil_left_unknown": ("int_dietary_derived_draft", DRAFT_PEANUT_OIL, "peanut_free", "unknown", "label",
                                      L1),
    "draft_tahini_left_unknown": ("int_dietary_derived_draft", DRAFT_TAHINI, "sesame_free", "unknown", "label", L1),
    "draft_free_from_from_ingredients": ("int_dietary_derived_draft", DRAFT_NUT_FREE_PESTO, "tree_nut_free", NC,
                                         "ingredients", L2),
}


@pytest.mark.parametrize("case", list(TWELVE_BROKEN))
def test_twelve_rule_test_fails_on_a_broken_copy(clone, case):
    """AC-11-90 Tests: the AC-11-87 test, now on twelve rules, fails both ways on the catalog and the draft model for
    peanut, tree nut and sesame; an item with a free-from phrase is not a required match."""
    table, dish_id, rule, status, source, problem = TWELVE_BROKEN[case]
    _break(clone, table, dish_id, rule, status, source)
    code = run_dbt(["test", "--select", TWELVE_RULES_TEST], clone)
    assert (_by_name(_results(), TWELVE_RULES_TEST) or {}).get("status") == "fail", case
    assert code != 0
    assert problem in _problems(clone, TWELVE_RULES_TEST)


N1 = "row from ingredients without derived_from"
NAMES_BROKEN = {
    "catalog_peanut_null": ("int_dietary_derived", PEANUT_OIL, "peanut_free", None),
    "catalog_sesame_blank": ("int_dietary_derived", TAHINI, "sesame_free", " "),
    "draft_peanut_null": ("int_dietary_derived_draft", DRAFT_PEANUT_OIL, "peanut_free", None),
    "draft_tree_nut_blank": ("int_dietary_derived_draft", "T-NSD3/ref", "tree_nut_free", ""),
    "draft_shellfish_null": ("int_dietary_derived_draft", sc.SHRIMP_PASTE, "shellfish_free", None),
}


@pytest.mark.parametrize("case", list(NAMES_BROKEN))
def test_derived_from_test_fails_on_a_broken_copy(clone, case):
    """AC-11-90 Data source and nulls: a row from ingredients whose derived_from is null or blank fails the
    error-severity test, on the catalog and the draft model (the draft model had no derived_from test before)."""
    table, dish_id, rule, value = NAMES_BROKEN[case]
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute(f"update intermediate.{table} set derived_from = %s "
                         "where dish_id = %s and rule = %s and source = 'ingredients'",
                         (value, dish_id, rule)).rowcount == 1, case
    code = run_dbt(["test", "--select", NAMES_TEST], clone)
    assert (_by_name(_results(), NAMES_TEST) or {}).get("status") == "fail", case
    assert code != 0
    assert N1 in _problems(clone, NAMES_TEST)
