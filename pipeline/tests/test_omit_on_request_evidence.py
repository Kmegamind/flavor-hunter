"""#399 [safety]: `wheaten` is gluten evidence (AC-11-93) and a required evidence item turns a labelled
`omit_on_request` into `not_compatible` (AC-11-94), on all 13 rules; strict direction (AC-11-94, AC-11-95 3 (a),
(b), (d), (e)); the two-way dbt tests of AC-11-81, AC-11-87 and AC-11-90 as rewritten; the AC-11-09 gates.

One throwaway database (`fh_test_*`): the staging fixtures, invented catalog dishes (CATALOG, inserted into
`raw.catalog_dishes` from the template T-9/ref, every rule labelled `unknown` unless the case says otherwise) and the
synthetic relabel delivery of draft_scenario.py plus invented pending dishes (DRAFT), then one `dbt build` and the
publish. Two throwaway clones of it break things on purpose: one breaks derived rows and runs the dbt tests once, one
adds a fish term to the lexicon table and labels two dishes `compatible`, then rebuilds the gates once.

A snapshot of the same scenario built by the code before #399 (fixtures/omit_on_request_evidence/before_399.json,
written on 2026-12-29 by `test_write_before_snapshot` below from 7f18f6c, the spec commit, whose code is main's, with
FH_WRITE_BEFORE_SNAPSHOT=1) is the "backup": after #399 the only changed rows are (a) gluten `unknown` ->
`not_compatible` where only `wheaten` gives the evidence and (b) labelled `omit_on_request` -> `not_compatible` where
a required item gives that rule's evidence, no row moves toward `compatible`, and no draft_sha256 changes.

The reference matcher is the Python one of test_wheat_evidence.py (`evidence`, `gluten_evidence`), with `wheaten`
added to the gluten terms as AC-11-93 says, so this file tests the SQL against the spec while the seed file still
lacks the row. Synthetic data only (T-O*, T-WN*, T-WND* ids).
"""

from __future__ import annotations

import json
import os
from functools import cache
from pathlib import Path

import draft_scenario as sc
import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from test_relabel_catalog_safety import _relabel
from test_wheat_evidence import (
    GATE,
    NINE_RULES_TEST,
    NOTE_RULES,
    RULE_ORDER,
    STATUS_COLUMNS,
    TWO_WAY_TEST,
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
    decode_snapshot,
    encode_snapshot,
    evidence,
    evidence_lists,
    gluten_evidence,
    visible_statuses,
)

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.export_catalog import export_catalog
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate
from flavor_pipeline.normalize import norm

HERE = Path(__file__).parent
BEFORE_FILE = HERE / "fixtures" / "omit_on_request_evidence" / "before_399.json"
CATALOG_TEMPLATE = "T-9/ref"
NC = "not_compatible"
OMIT = "omit_on_request"
DERIVED_ONLY_TEST = "assert_derived_only_fills_unknown"
NAMES_TEST = "assert_ingredient_evidence_names_its_items"
PREREQ_GATE = "assert_dietary_no_stronger_than_prerequisites"
STRENGTH = {"not_compatible": 1, "variant_only": 2, "unknown": 3, "omit_on_request": 4, "compatible": 5}  # AC-11-09

# ------------------------------------------------------------------------------- catalog cases
# dish_id -> (grammar, label overrides {rule: status}, hidden_ingredient_risks, expected {rule: (status, source,
# derived_from)}). Rules not named in `expected` are checked by the reference tests below.
CATALOG: dict[str, tuple[dict, dict, str | None, dict]] = {}


def _flip(derived_from: str) -> tuple[str, str, str]:
    return (NC, "ingredients", derived_from)


def _kept(rule: str, status: str = "unknown") -> tuple[str, str, str]:
    return (status, "label", STATUS_COLUMNS[rule])


def _case(dish_id: str, grammar: dict, expected: dict, labels: dict | None = None, risks: str | None = None) -> None:
    assert dish_id not in CATALOG
    CATALOG[dish_id] = (grammar, labels or {}, risks, expected)


def _omit(*rules: str) -> dict[str, str]:
    return {r: OMIT for r in rules}


# --- AC-11-94 fixtures (each labelled omit_on_request before; the rules not named are labelled so that the
# prerequisite gate passes before the change)
_case("T-O01/ref", _g(["tahini", "peanut oil"]),  # modelled on T-NS91
      {"sesame_free": _flip("tahini"), "peanut_free": _flip("peanut oil")}, labels=_omit("sesame_free"))
_case("T-O02/ref", _g(["sesame-free hummus"]), {"sesame_free": _kept("sesame_free", OMIT)},
      labels=_omit("sesame_free"))  # free-from phrase
_case("T-O03/ref", _g(["burger bun"]), {"sesame_free": _kept("sesame_free", OMIT)},
      labels=_omit("sesame_free"))  # may_contain only
_case("T-O04/ref", _g(["rice"], [_item("peanuts (to garnish)", optional=True)]),
      {"peanut_free": _kept("peanut_free", OMIT)}, labels=_omit("peanut_free"))  # optional
_case("T-O05/ref", _g(["rice"]), {"tree_nut_free": _kept("tree_nut_free", OMIT)}, labels=_omit("tree_nut_free"),
      risks="May contain cashews.")  # the hidden-ingredient note only
_case("T-O06/ref", _g(["coconut milk"]), {"dairy_free": _kept("dairy_free", OMIT)},
      labels=_omit("dairy_free"))  # inside an exception
_case("T-O07/ref", _g(["wheat noodles"]), {"gluten_free": _flip("wheat noodles")}, labels=_omit("gluten_free"))
_case("T-O08/ref", _g(["soy glaze"]), {"gluten_free": _flip("soy glaze")},
      labels=_omit("gluten_free"))  # soy-sauce match (AC-11-85)
_case("T-O09/ref", _g(["rice flour"]), {"gluten_free": _kept("gluten_free", OMIT)}, labels=_omit("gluten_free"))
THAI_SUKI_ITEM = "mixed meats, seafood, glass noodles and napa cabbage"  # modelled on SEA-TH-038/ref
_case("T-O10/ref", _g([THAI_SUKI_ITEM]), {"fish_free": _flip(THAI_SUKI_ITEM)}, labels=_omit("fish_free"))
_case("T-O11/ref", _g(["chicken"]), {"vegetarian": _flip("chicken"), "vegan": _flip("chicken")},
      labels={**_omit("vegetarian", "vegan"), "fish_free": "compatible", "pork_free": "compatible",
              "dairy_free": "compatible"})
_case("T-O12/ref", _g(["bacon"]), {"pork_free": _flip("bacon"), "halal": _flip("bacon")},
      labels=_omit("pork_free", "halal"))
_case("T-O13/ref", _g(["fish sauce"]),
      {"fish_free": _flip("fish sauce"), "vegetarian": _flip("fish sauce"), "vegan": _flip("fish sauce")},
      labels={**_omit("fish_free", "vegetarian", "vegan"), "pork_free": "compatible", "dairy_free": "compatible"})
_case("T-O14/ref", _g(["wheat noodles"]), {"gluten_free": _kept("gluten_free", "variant_only")},
      labels={"gluten_free": "variant_only"})
# labelled compatible sesame with a required tahini: unknown here (so the clean build passes); the gate clone below
# labels it compatible (AC-11-09: the publish stops; unchanged by AC-11-94)
_case("T-O15/ref", _g(["tahini"]), {"sesame_free": _flip("tahini")})
# the remaining rules, so every rule a catalog row can label omit_on_request has a flip case. Shellfish, egg and soy
# cannot: `assert_new_allergens_unknown` stops the build on any catalog label other than unknown for them (they are
# labelled only through the gated LLM step, AC-11-15), so their AC-11-94 path is covered by the reference tests only.
_case("T-O19/ref", _g(["peanut oil"]), {"peanut_free": _flip("peanut oil")}, labels=_omit("peanut_free"))
_case("T-O20/ref", _g(["cashews"]), {"tree_nut_free": _flip("cashews")}, labels=_omit("tree_nut_free"))
_case("T-O21/ref", _g(["ghee"]), {"dairy_free": _flip("ghee")}, labels=_omit("dairy_free"))
# prerequisite fixture: `zorbfish` matches no rule here; the gate clone adds it as a fish (not vegetarian, not vegan)
# lexicon term, so fish_free flips while vegetarian and vegan stay omit_on_request (AC-11-94 Prerequisites)
PREREQ_ITEM = "zorbfish"
_case("T-O22/ref", _g([PREREQ_ITEM]),
      {r: _kept(r, OMIT) for r in ("fish_free", "vegetarian", "vegan")},
      labels={**_omit("fish_free", "vegetarian", "vegan"), "pork_free": "compatible", "dairy_free": "compatible"})

# --- AC-11-93 `wheaten` (gluten unknown unless the case says otherwise)
WHEATEN_MATCHES = ("wheaten corn flour", "wheaten cornflour", "Wheaten Corn Flour", "wheaten bread")
WHEATEN_IDS = {t: f"T-WN{i:02d}/ref" for i, t in enumerate(WHEATEN_MATCHES, 1)}
for _text, _id in WHEATEN_IDS.items():
    _case(_id, _g([_text]), {"gluten_free": _flip(_text)})
_case("T-WN05/ref", _g(["rice"], [_item("wheaten corn flour (optional)", optional=True)]),
      {"gluten_free": _kept("gluten_free")})
_case("T-WN06/ref", _g(["rice"]), {"gluten_free": _kept("gluten_free")}, risks="May contain wheaten corn flour.")
_case("T-WN07/ref", _g(["corn flour"]), {"gluten_free": _kept("gluten_free")})
_case("T-WN08/ref", _g(["wheaten corn flour"]), {"gluten_free": _flip("wheaten corn flour")},
      labels=_omit("gluten_free"))
_case("T-WN09/ref", _g(["wheaten corn flour"]), {"gluten_free": _kept("gluten_free", NC)},
      labels={"gluten_free": NC})
_case("T-WN10/ref", _g(["wheaten corn flour"]), {"gluten_free": _kept("gluten_free", "variant_only")},
      labels={"gluten_free": "variant_only"})

WHEATEN_DISH = WHEATEN_IDS["wheaten corn flour"]
TAHINI_DISH = "T-O15/ref"
CHICKEN_DISH = "T-O11/ref"
PREREQ_DISH = "T-O22/ref"
# catalog labels stay unknown for these (assert_new_allergens_unknown)
UNLABELLED_RULES = ("shellfish_free", "egg_free", "soy_free")
ALL_13_OMIT_FLIPS = {  # AC-11-94 Rules: one omit_on_request -> not_compatible case per labellable rule (10 of 13)
    "pork_free": "T-O12/ref", "halal": "T-O12/ref", "fish_free": "T-O10/ref", "dairy_free": "T-O21/ref",
    "vegetarian": "T-O11/ref", "vegan": "T-O11/ref", "peanut_free": "T-O19/ref", "tree_nut_free": "T-O20/ref",
    "sesame_free": "T-O01/ref", "gluten_free": "T-O07/ref",
}
assert set(ALL_13_OMIT_FLIPS) == set(STATUS_COLUMNS) - set(UNLABELLED_RULES)

# ------------------------------------------------------------------------------- draft cases (AC-11-93 Draft)
# dish_id -> (body items, canonical name, expected gluten_free status)
DRAFT: dict[str, tuple[list[str], str, str]] = {
    "T-WND1/ref": (["wheaten corn flour"], "Fixture draft WN1", NC),
    "T-WND2/ref": (["corn flour"], "Fixture draft WN2", "unknown"),
}


def _edit_dishes(header, rows):
    header, rows = sc.edit_dishes(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id, (body, name, _) in DRAFT.items():
        r = dict(template)
        r.update(dish_id=dish_id, concept_id=dish_id.split("/")[0], canonical_name=name,
                 region="China", subregion="", variant_label="", version_note="Invented evidence fixture row.",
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


# ------------------------------------------------------------------------------- reference (Python)


@cache
def _spec_gluten_lists() -> dict[str, list[str]]:
    """The gluten evidence lists of AC-11-80 with the `wheaten` term of AC-11-93 (read from the seed file, plus
    `wheaten` while the seed file still lacks it)."""
    lists = evidence_lists()
    return {**lists, "term": sorted(set(lists["term"]) | {"wheaten"})}


def spec_evidence(text: str, rule: str) -> bool:
    """AC-11-13 after #399: the rule's ingredient evidence, gluten with `wheaten`."""
    if rule == "gluten_free":
        return gluten_evidence(text, _spec_gluten_lists())
    return evidence(text, rule)


def _without_wheaten() -> dict[str, list[str]]:
    lists = _spec_gluten_lists()
    return {**lists, "term": [t for t in lists["term"] if t != "wheaten"]}


def wheaten_only(text: str) -> bool:
    """A gluten evidence match that exists only because of `wheaten` (cause (a) of AC-11-95)."""
    return gluten_evidence(text, _spec_gluten_lists()) and not gluten_evidence(text, _without_wheaten())


def test_reference_matcher_on_the_wheaten_cases():
    """AC-11-93: the Python reference agrees with the listed matches and non-matches."""
    for text in WHEATEN_MATCHES:
        assert spec_evidence(text, "gluten_free") and wheaten_only(text), text
    assert not spec_evidence("corn flour", "gluten_free")
    assert not spec_evidence("cornflour", "gluten_free")


# ------------------------------------------------------------------------------- the built database


def insert_catalog_cases(url: str) -> None:
    """Copy the template catalog dish once per CATALOG case into raw.catalog_dishes (synthetic ids and names)."""
    with psycopg.connect(url) as c:
        for n, (dish_id, (grammar, labels, risks, _)) in enumerate(CATALOG.items(), start=1):
            name = f"Fixture omit case {n}"
            over = {"dish_id": dish_id, "concept_id": dish_id.split("/")[0], "canonical_name": name,
                    "variant_label": None, "name_norm": norm(name), "name_key": norm(name).replace(" ", ""),
                    "hidden_ingredient_risks": risks or "Invented fixture note.", "flavour_grammar": grammar,
                    **{col: "unknown" for col in STATUS_COLUMNS.values()},
                    **{STATUS_COLUMNS[r]: s for r, s in labels.items()}}
            cur = c.execute(
                "insert into raw.catalog_dishes select (jsonb_populate_record(null::raw.catalog_dishes, "
                "to_jsonb(t) || %s::jsonb)).* from raw.catalog_dishes as t where t.dish_id = %s",
                (json.dumps(over), CATALOG_TEMPLATE))
            assert cur.rowcount == 1, dish_id


def build_scenario(url: str, tmp: Path) -> int:
    migrate(url)
    load(url, STAGING_FIXTURES)
    insert_catalog_cases(url)
    _relabel().load_relabel(url, *make_relabel_delivery(tmp, edit_dishes=_edit_dishes, edit_sources=_edit_sources))
    return run_dbt(["build"], url)


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "omit")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        code = build_scenario(url, tmp_path_factory.mktemp("omit"))
        results = _results()
        if code == 0:
            pub.publish(url, gates_exit_code=0)
        yield {"admin": admin, "name": name, "url": url, "code": code, "results": results}
    finally:
        _drop(admin, name)


@pytest.fixture
def url(built):
    broken = sorted(uid for uid, r in built["results"].items()
                    if not uid.startswith("test.") and r.get("status") not in ("success", "pass", "skipped"))
    assert broken == [], f"dbt models or seeds failed on the omit fixture scenario: {broken}"
    return built["url"]


@pytest.fixture
def published(url, built):
    assert built["code"] == 0, "dbt build failed, so nothing was published (see test_clean_build_passes)"
    return url


@pytest.mark.skipif(os.environ.get("FH_WRITE_BEFORE_SNAPSHOT") != "1",
                    reason="writes the before snapshot; run once on the code before #399")
def test_write_before_snapshot(tmp_path):
    """Writes fixtures/omit_on_request_evidence/before_399.json from a fresh build of this scenario on the code before
    #399 (the build may fail on the #399 dbt tests; the models are what counts)."""
    admin = _admin_or_skip()
    name, url = _new_db(admin, "omitbf")
    try:
        build_scenario(url, tmp_path)
        pub.publish(url, gates_exit_code=0)
        BEFORE_FILE.parent.mkdir(parents=True, exist_ok=True)
        doc = encode_snapshot(_snapshot(url))
        doc["about"] = ("Built by test_write_before_snapshot (pipeline/tests/test_omit_on_request_evidence.py) on the "
                        "code before #399; synthetic fixture data only.")
        BEFORE_FILE.write_text(json.dumps(doc, indent=1) + "\n", encoding="utf-8")
    finally:
        _drop(admin, name)


@pytest.fixture(scope="module")
def before() -> dict:
    assert BEFORE_FILE.exists(), f"{BEFORE_FILE.name} is missing"
    return decode_snapshot(json.loads(BEFORE_FILE.read_text(encoding="utf-8")))


def test_clean_build_passes(built):
    """AC-11-94: the scenario (labelled omit_on_request rows with required evidence in all 13 rules) builds cleanly:
    the rewritten two-way tests, the AC-11-09 gates and the prerequisite gate pass."""
    assert built["code"] == 0, sorted(uid for uid, r in built["results"].items()
                                      if r.get("status") in ("fail", "error"))


@pytest.mark.parametrize("name", [TWO_WAY_TEST, NINE_RULES_TEST, DERIVED_ONLY_TEST, NAMES_TEST, GATE, PREREQ_GATE,
                                  "assert_ingredient_evidence_never_compatible",
                                  "assert_dietary_draft_never_permissive"])
def test_dietary_tests_pass_on_the_clean_scenario(built, name):
    """AC-11-94 Tests: the two-way tests, the only-fills-unknown test, the derived_from test, the AC-11-09 gates and
    the tests that no evidence row is compatible and no draft row is permissive run and pass."""
    assert (_by_name(built["results"], name) or {}).get("status") == "pass", name


# ---------------------------------------------------------------- catalog and draft rows


CATALOG_EXPECT = [(d, rule) for d, case in CATALOG.items() for rule in case[3]]


@pytest.mark.parametrize("dish_id,rule", CATALOG_EXPECT)
def test_catalog_row(url, dish_id, rule):
    """AC-11-93, AC-11-94: each catalog case's row (status, source, derived_from) in int_dietary_derived."""
    got = _derived(url, "int_dietary_derived")[(dish_id, rule)][:3]
    assert got == CATALOG[dish_id][3][rule]


@pytest.mark.parametrize("rule", list(ALL_13_OMIT_FLIPS))
def test_omit_on_request_with_required_evidence_flips_in_every_rule(url, rule):
    """AC-11-94 Rules: in each of the 13 rules a labelled omit_on_request with a required evidence item is
    not_compatible from ingredients, derived_from naming the item(s)."""
    dish_id = ALL_13_OMIT_FLIPS[rule]
    status, source, derived_from, labelled = _derived(url, "int_dietary_derived")[(dish_id, rule)]
    assert labelled == OMIT
    assert (status, source) == (NC, "ingredients")
    hits = sorted({i for i in _required_items(CATALOG[dish_id][0]) if spec_evidence(i, rule)})
    assert hits and derived_from == "; ".join(hits)


@pytest.mark.parametrize("table", ["int_dietary_derived", "int_dietary_derived_draft"])
def test_rows_match_the_python_reference(url, table):
    """AC-11-13, AC-11-93, AC-11-94 [safety], every rule, catalog and draft model: a row labelled unknown or
    omit_on_request is not_compatible from ingredients exactly when a required item gives that rule's evidence
    (gluten with `wheaten`), derived_from = those items sorted and joined by '; '; no other row comes from
    ingredients; every other labelled status is kept."""
    query = ("select dish_id, flavour_grammar from staging.stg_catalog__dishes" if table == "int_dietary_derived"
             else "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft")
    grammars = dict(_rows(url, query))
    bad = []
    for (d, r), (status, source, derived_from, labelled) in _derived(url, table).items():
        hits = sorted({i for i in _required_items(grammars.get(d)) if spec_evidence(i, r)})
        if labelled in ("unknown", OMIT) and hits:
            if (status, source, derived_from) != (NC, "ingredients", "; ".join(hits)):
                bad.append((d, r, (status, source, derived_from), labelled, hits))
        elif source == "ingredients":
            bad.append((d, r, (status, source, derived_from), labelled, hits))
        elif labelled != "unknown" and (status, source) != (labelled, "label"):
            bad.append((d, r, (status, source), labelled))
    assert bad == []


@pytest.mark.parametrize("dish_id", list(DRAFT))
def test_draft_gluten_status(url, dish_id):
    """AC-11-93 Draft: a pending dish whose grammar names `wheaten corn flour` gets draft gluten not_compatible."""
    status, source, derived_from, _ = _derived(url, "int_dietary_derived_draft")[(dish_id, "gluten_free")]
    if DRAFT[dish_id][2] == NC:
        assert (status, source, derived_from) == (NC, "ingredients", "wheaten corn flour")
    else:
        assert (status, source) == ("unknown", "label")


@pytest.mark.parametrize("table", ["int_dietary_derived", "int_dietary_derived_draft"])
def test_no_null_status_or_derived_from(url, table):
    """AC-11-94 Data source and nulls (spec rule 4): status is never null and derived_from is never blank on a row
    from ingredients, for every rule, on both models; the scenario has such rows."""
    rows = _rows(url, f"""
        select count(*) filter (where status is null),
               count(*) filter (where source = 'ingredients'),
               count(*) filter (where source = 'ingredients' and coalesce(trim(derived_from), '') = '')
        from intermediate.{table}""")
    nulls, n_ing, blank = rows[0]
    assert nulls == 0 and n_ing > 0 and blank == 0, (table, rows)


def test_published_rows_have_no_nulls(published):
    """AC-11-94 Data source and nulls: public.dish_dietary has 13 non-null statuses per dish and a non-blank
    derived_from on every row from ingredients, including the flipped omit_on_request rows."""
    dishes = _rows(published, "select count(*) from public.dishes")[0][0]
    assert _rows(published, "select count(*), count(status) from public.dish_dietary") == [(13 * dishes,
                                                                                            13 * dishes)]
    assert _rows(published, "select count(*) from public.dish_dietary where status_source = 'ingredients' "
                            "and coalesce(trim(derived_from), '') = ''") == [(0,)]
    assert _rows(published, "select status::text, status_source from public.dish_dietary "
                            "where dish_id = %s and rule = 'sesame_free'", ("T-O01/ref",)) == [(NC, "ingredients")]


# ---------------------------------------------------------------- strict direction against the before snapshot


def _expected_changes(url: str, model: str, before: dict) -> dict[tuple[str, str], str]:
    """(dish_id, rule) -> cause ("a" wheaten, "b" omit_on_request) of every row #399 may change."""
    query = ("select dish_id, flavour_grammar from staging.stg_catalog__dishes" if model == "catalog"
             else "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft")
    grammars = dict(_rows(url, query))
    out: dict[tuple[str, str], str] = {}
    for d, rules in before[model].items():
        items = _required_items(grammars.get(d))
        for r, was in rules.items():
            if was == f"{OMIT}|label" and any(spec_evidence(i, r) for i in items):
                out[(d, r)] = "b"
            elif (r == "gluten_free" and was == "unknown|label" and any(wheaten_only(i) for i in items)
                  and not any(gluten_evidence(i, _without_wheaten()) for i in items)):
                out[(d, r)] = "a"
    return out


@pytest.mark.parametrize("model", ["catalog", "draft"])
def test_only_the_399_rows_change(url, before, model):
    """AC-11-94 Strict direction, AC-11-95 3 (b) [safety]: against the build before #399, the changed rows are exactly
    (a) gluten unknown -> not_compatible where only `wheaten` gives evidence and (b) labelled omit_on_request ->
    not_compatible (ingredients) where a required item gives that rule's evidence; nothing else changes."""
    after = _snapshot(url)[model]
    changes = _changes(before[model], after)
    expected = _expected_changes(url, model, before)
    want = {"a": ("unknown|label", "not_compatible|ingredients"),
            "b": (f"{OMIT}|label", "not_compatible|ingredients")}
    assert {k: v for k, v in changes.items() if k not in expected} == {}
    assert {k: changes.get(k) for k, cause in expected.items() if changes.get(k) != want[cause]} == {}
    if model == "catalog":
        assert {(d, r) for r, d in ALL_13_OMIT_FLIPS.items()} <= set(expected)
        assert (WHEATEN_DISH, "gluten_free") in expected
    else:
        assert ("T-WND1/ref", "gluten_free") in expected


@pytest.mark.parametrize("model", ["catalog", "draft", "published"])
def test_no_row_becomes_more_permissive(url, before, model):
    """AC-11-94 Strict direction, AC-11-95 3 (a) [safety]: no row's status is more permissive than before, on the
    AC-11-09 order not_compatible < variant_only < unknown < omit_on_request < compatible, and no new dish or rule
    appears; every changed status ends at not_compatible."""
    if model == "published":
        after: dict[str, dict[str, str]] = {}
        for d, r, s in _rows(url, "select dish_id, rule, status::text from public.dish_dietary"):
            after.setdefault(d, {})[r] = s
        old = before["published"]
    else:
        after = {d: {r: v.split("|")[0] for r, v in rules.items()} for d, rules in _snapshot(url)[model].items()}
        old = {d: {r: v.split("|")[0] for r, v in rules.items()} for d, rules in before[model].items()}
    assert set(after) == set(old)
    looser = [(d, r, old[d][r], s) for d, rules in after.items() for r, s in rules.items()
              if STRENGTH[s] > STRENGTH[old[d][r]]]
    assert looser == []
    changed = {(d, r): s for d, rules in after.items() for r, s in rules.items() if s != old[d][r]}
    assert changed and set(changed.values()) == {NC}


def test_every_draft_sha256_is_unchanged(url, before):
    """AC-11-93 Draft, AC-11-94, AC-11-95 3 (e): every draft_sha256 is the one the code before #399 built."""
    got = dict(_rows(url, "select dish_id, draft_sha256 from intermediate.int_composition_draft"))
    assert set(DRAFT) <= set(got)
    assert got == before["draft_sha256"]


def test_published_visibility_per_rule(published, before):
    """AC-11-95 3 (d) [safety]: for each of the 9 allergens and Halal the dishes visible to a user with only that rule
    (published compatible; omit_on_request is hidden, 07 AC-07-04) are the same as before; for Vegetarian, Vegan and
    No pork (compatible or omit_on_request) they are the ones before minus the dishes flipped from omit_on_request in
    that rule (here the chicken, bacon and fish sauce fixtures); no dish changes source."""
    after = _snapshot(published)
    changes = _changes(before["published"], after["published"])
    for rule in RULE_ORDER:
        b = {d for d, rs in before["published"].items() if rs.get(rule) in visible_statuses(rule)}
        a = {d for d, rs in after["published"].items() if rs.get(rule) in visible_statuses(rule)}
        flipped = {d for (d, r), v in changes.items() if r == rule and v == (OMIT, NC)}
        if rule in NOTE_RULES:
            assert a == b - flipped, rule
            assert flipped, f"{rule}: the scenario flips an omit_on_request dish in this rule"
        else:
            assert a == b, rule
    assert CHICKEN_DISH not in {d for d, rs in after["published"].items()
                                if rs.get("vegetarian") in visible_statuses("vegetarian")}
    assert after["sources"] == before["sources"]


# ---------------------------------------------------------------- eligibility input (07 AC-07-22, AC-07-23)


def test_export_hides_the_flipped_and_wheaten_dishes(published, tmp_path):
    """AC-11-93 Eligibility, AC-11-94 [safety]: in the export the eligibility tests read, a gluten-free user never sees
    a wheaten dish, a vegetarian user never sees the chicken fixture, a sesame-free user never sees the tahini
    (T-NS91-style) fixture, and no dish is visible for a rule while a required item gives that rule's evidence."""
    out = tmp_path / "catalog-export.json"
    export_catalog(published, out)
    doc = json.loads(out.read_text(encoding="utf-8"))
    by_id = {d["dish_id"]: d for d in doc["dishes"]}
    for dish_id in WHEATEN_IDS.values():
        assert by_id[dish_id]["dietary"]["gluten_free"] not in visible_statuses("gluten_free"), dish_id
    assert by_id[CHICKEN_DISH]["dietary"]["vegetarian"] not in visible_statuses("vegetarian")
    assert by_id["T-O01/ref"]["dietary"]["sesame_free"] not in visible_statuses("sesame_free")
    leaks = [(d["dish_id"], rule) for d in doc["dishes"] for rule in STATUS_COLUMNS
             if d["dietary"][rule] in ("compatible", OMIT)
             and any(spec_evidence(i, rule) for i in _required_items(d.get("flavour_grammar")))]
    assert leaks == []


def test_fixture_export_passes_the_catalog_safety_tests(published, tmp_path):
    """07 AC-07-22, AC-07-23: `npm run test:catalog` on the fixture export. Needs apps/web dependencies (`npm ci`);
    skipped where they are not installed (the CI pipeline-tests job), where the seed catalog job runs the same tests
    on the seed export."""
    import subprocess

    web = HERE.parents[1] / "apps" / "web"
    if not (web / "node_modules" / ".bin" / "vitest").exists():
        pytest.skip("apps/web dependencies are not installed (npm ci)")
    out = tmp_path / "catalog-export.json"
    export_catalog(published, out)
    run = subprocess.run(["npm", "run", "-s", "test:catalog", "--", str(out)], cwd=web, capture_output=True,
                         text=True, timeout=600, check=False)
    assert run.returncode == 0, run.stdout[-3000:] + run.stderr[-3000:]


# ---------------------------------------------------------------- broken copies: the dbt tests (one run)


def _clone(built, suffix: str) -> tuple[str, str]:
    assert built["code"] == 0, "the clean build must pass before broken copies can prove anything"
    return _new_db(built["admin"], suffix, template=built["name"])


# (table, dish_id, rule, status or None, source): each break is caught by the dbt test named in BROKEN_EXPECT
BREAKS = [
    ("int_dietary_derived", "T-O07/ref", "gluten_free", OMIT, "label"),  # gluten omit with evidence left as labelled
    ("int_dietary_derived", "T-WN08/ref", "gluten_free", OMIT, "label"),  # the same, wheaten
    ("int_dietary_derived", "T-O09/ref", "gluten_free", NC, "ingredients"),  # omit, no evidence, from ingredients
    ("int_dietary_derived", "T-O11/ref", "vegetarian", OMIT, "label"),  # lexicon rule, omit left as labelled
    ("int_dietary_derived", "T-O01/ref", "sesame_free", OMIT, "label"),  # nut/sesame rule, omit left as labelled
    ("int_dietary_derived", "T-O02/ref", "sesame_free", NC, "ingredients"),  # free-from item, from ingredients
    ("int_dietary_derived", "T-O14/ref", "gluten_free", NC, "ingredients"),  # variant_only changed
    ("int_dietary_derived", "T-O06/ref", "dairy_free", "compatible", "label"),  # omit moved toward compatible
]
BROKEN_EXPECT = {  # dbt test -> the (dish_id, rule) rows it must list
    TWO_WAY_TEST: {("T-O07/ref", None), ("T-WN08/ref", None), ("T-O09/ref", None), ("T-O14/ref", None)},
    NINE_RULES_TEST: {("T-O11/ref", "vegetarian"), ("T-O01/ref", "sesame_free"), ("T-O02/ref", "sesame_free")},
    DERIVED_ONLY_TEST: {("T-O14/ref", "gluten_free"), ("T-O06/ref", "dairy_free")},
}


@pytest.fixture(scope="module")
def broken_tests(built):
    """One clone with every break of BREAKS applied, then one `dbt test` of the three tests: {test: (status, rows)}."""
    name, url = _clone(built, "omitbt")
    try:
        for table, dish_id, rule, status, source in BREAKS:
            _break(url, table, dish_id, rule, status, source)
        run_dbt(["test", "--select", *BROKEN_EXPECT], url)
        results = _results()
        yield {t: ((_by_name(results, t) or {}).get("status"), _query_test(url, t)) for t in BROKEN_EXPECT}
    finally:
        _drop(built["admin"], name)


@pytest.mark.parametrize("test_name", list(BROKEN_EXPECT))
def test_dbt_tests_fail_on_a_broken_copy(broken_tests, test_name):
    """AC-11-81, AC-11-87, AC-11-90 (rewritten), AC-11-94 Tests [safety]: the two-way tests fail on a labelled
    omit_on_request row with required evidence that is not not_compatible from ingredients (gluten, a lexicon rule, a
    nut/sesame rule) and on a row from ingredients without evidence; the only-fills-unknown test still fails on any
    other change of a labelled status (variant_only to not_compatible, omit_on_request to compatible)."""
    status, rows = broken_tests[test_name]
    assert status == "fail", test_name
    listed = {(r["dish_id"], r.get("rule")) for r in rows}
    for dish_id, rule in BROKEN_EXPECT[test_name]:
        assert any(d == dish_id and (rule is None or r == rule) for d, r in listed), (test_name, dish_id, rule)


def test_derived_from_test_fails_on_a_flipped_omit_row_without_derived_from(built):
    """AC-11-94 Data source and nulls: the error-severity derived_from test fails on a flipped omit_on_request row
    whose derived_from is blank."""
    name, url = _clone(built, "omitnm")
    try:
        with psycopg.connect(url, autocommit=True) as c:
            assert c.execute("update intermediate.int_dietary_derived set derived_from = ' ' where dish_id = %s "
                             "and rule = 'halal' and source = 'ingredients'", ("T-O12/ref",)).rowcount == 1
        run_dbt(["test", "--select", NAMES_TEST], url)
        assert (_by_name(_results(), NAMES_TEST) or {}).get("status") == "fail"
        assert ("T-O12/ref", "halal") in {(r["dish_id"], r["rule"]) for r in _query_test(url, NAMES_TEST)}
    finally:
        _drop(built["admin"], name)


# ---------------------------------------------------------------- the gates (one rebuild)


@pytest.fixture(scope="module")
def broken_gates(built):
    """One clone: `zorbfish` added as a fish lexicon term (not vegetarian, not vegan), the wheaten and tahini fixtures
    labelled gluten / sesame compatible; then one build of the gates and their parents, and a publish attempt."""
    name, url = _clone(built, "omitgt")
    try:
        with psycopg.connect(url, autocommit=True) as c:
            c.execute("insert into raw.ingredient_lexicon (lexicon_version, kind, key, term, source) "
                      "select min(lexicon_version), 'term', 'fish', %s, 'synthetic test row (AC-11-94)' "
                      "from raw.ingredient_lexicon", (PREREQ_ITEM,))
            assert c.execute("update raw.catalog_dishes set gluten_status = 'compatible' where dish_id = %s",
                             (WHEATEN_DISH,)).rowcount == 1
            assert c.execute("update raw.catalog_dishes set sesame_status = 'compatible' where dish_id = %s",
                             (TAHINI_DISH,)).rowcount == 1
        code = run_dbt(["build", "--select", f"+{GATE}", f"+{PREREQ_GATE}", "--indirect-selection", "cautious"], url)
        results = _results()
        out = {"code": code, "url": url,
               "status": {t: (_by_name(results, t) or {}).get("status") for t in (GATE, PREREQ_GATE)},
               "rows": {t: _query_test(url, t) for t in (GATE, PREREQ_GATE)},
               "derived": _derived(url, "int_dietary_derived")}
        try:
            pub.publish(url, gates_exit_code=code)
            out["publish_error"] = None
        except pub.PublishError as e:
            out["publish_error"] = e
        out["published"] = {(d, r): s for d, r, s in _rows(
            url, "select dish_id, rule, status::text from public.dish_dietary where dish_id = any(%s)",
            ([WHEATEN_DISH, TAHINI_DISH, PREREQ_DISH],))}
        yield out
    finally:
        _drop(built["admin"], name)


def test_compatible_label_with_required_wheaten_stops_the_gate(broken_gates):
    """AC-11-93 Labelled rows [safety]: a labelled gluten compatible dish with a required `wheaten corn flour` is kept
    as labelled and fails the AC-11-09 gate (the lexicon now has `wheaten`)."""
    assert broken_gates["derived"][(WHEATEN_DISH, "gluten_free")][:2] == ("compatible", "label")
    assert broken_gates["status"][GATE] == "fail"
    assert (WHEATEN_DISH, "gluten_free") in {(r["dish_id"], r["rule"]) for r in broken_gates["rows"][GATE]}


def test_compatible_label_with_required_tahini_is_kept_and_stops_the_gate(broken_gates):
    """AC-11-94 Strict direction: a labelled compatible sesame_free with a required `tahini` is not changed by
    AC-11-94 (kept from its label) and fails the AC-11-09 gate."""
    assert broken_gates["derived"][(TAHINI_DISH, "sesame_free")][:2] == ("compatible", "label")
    assert (TAHINI_DISH, "sesame_free") in {(r["dish_id"], r["rule"]) for r in broken_gates["rows"][GATE]}


def test_prerequisite_gate_fails_when_fish_flips_and_vegetarian_stays_omit(broken_gates):
    """AC-11-94 Prerequisites [safety] (fail closed, no cascade): with `zorbfish` a fish term only, the labelled
    omit_on_request fish_free flips to not_compatible while vegetarian and vegan stay omit_on_request from their
    labels, and `assert_dietary_no_stronger_than_prerequisites` lists the dish, so the build stops."""
    derived = broken_gates["derived"]
    assert derived[(PREREQ_DISH, "fish_free")][:3] == (NC, "ingredients", PREREQ_ITEM)
    assert derived[(PREREQ_DISH, "vegetarian")][:2] == (OMIT, "label")
    assert derived[(PREREQ_DISH, "vegan")][:2] == (OMIT, "label")
    assert broken_gates["status"][PREREQ_GATE] == "fail"
    rows = {(r["dish_id"], r["rule"], r["prerequisite"]) for r in broken_gates["rows"][PREREQ_GATE]}
    assert (PREREQ_DISH, "vegetarian", "fish_free") in rows


def test_the_publish_refuses_after_the_failed_gates(broken_gates):
    """AC-11-93, AC-11-94 [safety]: the publish refuses to write, so no compatible wheaten or tahini row and no
    omit_on_request vegetarian row over a not_compatible fish row reaches the app tables."""
    assert broken_gates["code"] != 0
    assert isinstance(broken_gates["publish_error"], pub.PublishError)
    published = broken_gates["published"]
    assert published.get((WHEATEN_DISH, "gluten_free")) != "compatible"
    assert published.get((TAHINI_DISH, "sesame_free")) != "compatible"
