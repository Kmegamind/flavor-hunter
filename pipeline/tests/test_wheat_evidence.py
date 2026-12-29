"""#327 [safety]: a named wheat ingredient makes `gluten_free` `not_compatible` (AC-11-13 rewritten, AC-11-80..81).

Three parts:

- The seed file `data/seed/dietary/wheat_evidence.csv` (dbt seed `wheat_evidence`, schema `seeds`): its 7 rows, its
  data-source rules (no null or blank, valid kind, normalised and unique phrases, the term is a gluten lexicon term,
  each exception holds exactly one term occurrence), `seed-paths`, all columns text, the lexicon file unchanged and
  no SQL, Python or TypeScript naming a wheat exception.
- One throwaway database (`fh_test_*`): the staging fixtures, invented catalog dishes (CATALOG, inserted into
  `raw.catalog_dishes`, every rule labelled `unknown` unless the case says otherwise) and the synthetic relabel
  delivery of draft_scenario.py plus invented pending dishes (DRAFT), then one `dbt build` and the publish. Checks the
  catalog and draft gluten rows, `derived_from`, the seed table, both dbt tests of #327 (clean and on broken copies),
  the AC-11-09 gate on a labelled `compatible` with required wheat, and the export the eligibility tests read.
- A snapshot of the same database built by the code before #327 (fixtures/wheat_evidence/before_327.json, written
  once on 2026-12-29 by `_snapshot` below from commit 25c31ce): every catalog and draft dietary row, every draft_sha256
  and every published gluten status. After #327 the only changes allowed are `gluten_free` rows going from
  `unknown` (label) to `not_compatible` (ingredients), exactly on the dishes with a required wheat match, and no
  draft_sha256 changes.

The reference wheat matcher here is the Python lexicon matcher (flavor_pipeline.lexicon, matching rules 1-3) over the
seed file's own rows. Synthetic data only (T-W* ids).
"""

from __future__ import annotations

import csv
import hashlib
import json
import os
import re
import subprocess
import uuid
from pathlib import Path

import draft_scenario as sc
import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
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
# sha256 of data/seed/ingredient_lexicon.json on main before #327 (commit 1631884): AC-11-80 leaves it unchanged
LEXICON_SHA256 = "f4b8ca167f7c6bd6ce1cda74397609185ad7adee5ad057ca2d5c0d6bfce4941a"
BEFORE_FILE = HERE / "fixtures" / "wheat_evidence" / "before_327.json"
SEED_NODE = "seed.flavor_hunter.wheat_evidence"
SEED_TEST = "assert_wheat_evidence_seed_valid"
TWO_WAY_TEST = "assert_gluten_wheat_evidence_two_way"
GATE = "assert_no_compatible_with_required_lexicon_hit"

# AC-11-80: the whole list
SPEC_ROWS = {
    ("term", "wheat"),
    ("exception", "gluten free wheat"),
    ("exception", "wheat free"),
    ("exception", "without wheat"),
    ("exception", "no wheat"),
    ("exception", "non wheat"),
    ("exception", "saracen wheat"),
}
STATUS_COLUMNS = {
    "vegetarian": "veg_status", "vegan": "vegan_status", "gluten_free": "gluten_status", "dairy_free": "dairy_status",
    "peanut_free": "peanut_status", "tree_nut_free": "treenut_status", "sesame_free": "sesame_status",
    "fish_free": "fish_status", "pork_free": "pork_status", "halal": "halal_status",
    "shellfish_free": "shellfish_status", "egg_free": "egg_status", "soy_free": "soy_status",
}
CATALOG_TEMPLATE = "T-9/ref"  # a China main with a country code


def _item(ingredient: str, optional: bool = False) -> dict:
    out: dict = {"ingredient": ingredient, "prominence": 0.6, "drives": ["umami"]}
    if optional:
        out["optional"] = True
    return out


def _g(body: list[str], accent: list[dict] | None = None) -> dict:
    return {"base": [_item("salt")], "body": [_item(i) for i in body], "accent": accent or []}


# ------------------------------------------------------------------------------- catalog cases (AC-11-80, AC-11-81)
# dish_id -> (grammar, gluten label, hidden_ingredient_risks, expected gluten (status, source, derived_from))
# derived_from of a `label` row is the catalog column it came from (macro dietary_derived).
NC = "not_compatible"
KEPT_UNKNOWN = ("unknown", "label", "gluten_status")


def _flip(derived_from: str) -> tuple[str, str, str]:
    return (NC, "ingredients", derived_from)


CATALOG: dict[str, tuple[dict, str, str | None, tuple[str, str, str]]] = {
    # matches (AC-11-80 bullet 4)
    "T-W01/ref": (_g(["wheat noodles"]), "unknown", None, _flip("wheat noodles")),
    "T-W02/ref": (_g(["wheat-starch noodles"]), "unknown", None, _flip("wheat-starch noodles")),
    "T-W03/ref": (_g(["whole wheat bigoli"]), "unknown", None, _flip("whole wheat bigoli")),
    "T-W04/ref": (_g(["buckwheat wheat pasta ribbons"]), "unknown", None, _flip("buckwheat wheat pasta ribbons")),
    "T-W05/ref": (_g(["green wheat freekeh"]), "unknown", None, _flip("green wheat freekeh")),
    # two wheat items and a non-wheat gluten term: derived_from lists only the wheat items, sorted, joined by "; "
    "T-W06/ref": (_g(["whole wheat bread", "udon", "wheat noodles"]), "unknown", None,
                  _flip("wheat noodles; whole wheat bread")),
    # non-matches: one word, not the word `wheat`
    "T-W10/ref": (_g(["buckwheat"]), "unknown", None, KEPT_UNKNOWN),
    "T-W11/ref": (_g(["buckwheat soba noodles"]), "unknown", None, KEPT_UNKNOWN),
    "T-W12/ref": (_g(["wheatgrass"]), "unknown", None, KEPT_UNKNOWN),
    # non-matches: inside each of the six exceptions
    "T-W13/ref": (_g(["gluten-free wheat starch"]), "unknown", None, KEPT_UNKNOWN),
    "T-W14/ref": (_g(["wheat-free tamari"]), "unknown", None, KEPT_UNKNOWN),
    "T-W15/ref": (_g(["tamari (without wheat)"]), "unknown", None, KEPT_UNKNOWN),
    "T-W16/ref": (_g(["tamari, no wheat"]), "unknown", None, KEPT_UNKNOWN),
    "T-W17/ref": (_g(["non-wheat crackers"]), "unknown", None, KEPT_UNKNOWN),
    "T-W18/ref": (_g(["saracen wheat porridge"]), "unknown", None, KEPT_UNKNOWN),
    # optional wheat, and wheat only in the hidden-ingredient note: no evidence
    "T-W20/ref": (_g(["rice"], [_item("wheat flour (in some)", optional=True)]), "unknown", None, KEPT_UNKNOWN),
    "T-W21/ref": (_g(["rice"]), "unknown", "May contain wheat.", KEPT_UNKNOWN),
    # only other gluten words: no evidence (AC-11-80 bullet 5)
    "T-W22/ref": (_g(["udon"]), "unknown", None, KEPT_UNKNOWN),
    "T-W23/ref": (_g(["barley"]), "unknown", None, KEPT_UNKNOWN),
    "T-W24/ref": (_g(["flour"]), "unknown", None, KEPT_UNKNOWN),
    # labelled statuses other than unknown are kept (AC-11-13)
    "T-W30/ref": (_g(["wheat noodles"]), "variant_only", None, ("variant_only", "label", "gluten_status")),
    "T-W31/ref": (_g(["wheat noodles"]), "not_compatible", None, (NC, "label", "gluten_status")),
    # wheat next to shellfish, egg and soy evidence: those three stay as before (AC-11-13)
    "T-W40/ref": (_g(["wheat noodles", "shrimp", "egg", "soy"]), "unknown", None, _flip("wheat noodles")),
}
WHEAT_DISH = "T-W01/ref"
NO_WHEAT_DISH = "T-W11/ref"
OPTIONAL_DISH = "T-W20/ref"
LABELLED_NC = "T-W31/ref"
OTHER_EVIDENCE = "T-W40/ref"

# ------------------------------------------------------------------------------- draft cases (AC-11-81)
# dish_id -> (body item, expected draft gluten status)
DRAFT: dict[str, tuple[str, str]] = {
    "T-WD1/ref": ("wheat noodles", NC),            # names wheat (and the `wheat noodles` rule adds `wheat`)
    "T-WD2/ref": ("buckwheat groats", "unknown"),  # no expansion trigger, no wheat
    "T-WD3/ref": ("gluten-free wheat starch", "unknown"),
    "T-WD4/ref": ("soba", NC),                     # the `soba` rule adds `wheat` (AC-11-55, AC-11-81)
    "T-WD5/ref": ("green wheat freekeh", NC),
}
DRAFT_WHEAT = "T-WD1/ref"
DRAFT_NO_WHEAT = "T-WD2/ref"


def _edit_dishes(header, rows):
    header, rows = sc.edit_dishes(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for n, (dish_id, (body, _)) in enumerate(DRAFT.items(), start=1):
        r = dict(template)
        r.update(dish_id=dish_id, concept_id=dish_id.split("/")[0], canonical_name=f"Fixture draft W{n}",
                 region="China", subregion="", variant_label="", version_note="Invented wheat fixture row.",
                 is_common_version="True", flavour_grammar=json.dumps(_g([body])), rubric_version="v2.4")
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


# ------------------------------------------------------------------------------- reference matcher


def _seed_rows() -> list[dict[str, str]]:
    assert SEED_FILE.exists(), f"{SEED_FILE.relative_to(REPO)} does not exist yet (AC-11-80)"
    with SEED_FILE.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def wheat_lists() -> tuple[list[str], list[str]]:
    """(terms, exceptions) from the seed file."""
    rows = _seed_rows()
    return ([r["phrase"] for r in rows if r["kind"] == "term"],
            [r["phrase"] for r in rows if r["kind"] == "exception"])


def wheat_match(text: str, terms: list[str], exceptions: list[str]) -> bool:
    """AC-11-80 matching rules 1-3: a term occurs in the normalised text outside every exception occurrence."""
    return bool(lx._found(norm(text), terms, exceptions))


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


def test_seed_file_has_the_seven_rows_of_the_spec():
    """AC-11-80: columns kind, phrase, note; 1 term `wheat` and the 6 exceptions, nothing else."""
    rows = _seed_rows()
    with SEED_FILE.open(newline="", encoding="utf-8") as f:
        header = csv.DictReader(f).fieldnames
    assert header == ["kind", "phrase", "note"]
    assert len(rows) == 7
    assert {(r["kind"], r["phrase"]) for r in rows} == SPEC_ROWS


def test_seed_file_has_no_null_or_blank_kind_or_phrase_and_valid_kinds():
    """AC-11-80: allowed null rate 0 for kind and phrase; kind is `term` or `exception`."""
    rows = _seed_rows()
    assert rows
    for r in rows:
        assert (r.get("kind") or "").strip(), r
        assert (r.get("phrase") or "").strip(), r
        assert r["kind"] in ("term", "exception"), r


def test_seed_phrases_are_lexicon_normalised_and_unique():
    """AC-11-80: every phrase equals its own lexicon normalisation; no phrase repeats."""
    phrases = [r["phrase"] for r in _seed_rows()]
    assert [p for p in phrases if norm(p) != p] == []
    assert len(phrases) == len(set(phrases))


def test_seed_term_is_a_gluten_lexicon_term():
    """AC-11-80: at least one term, and every term is a `term` of the lexicon's gluten rule."""
    terms, _ = wheat_lists()
    assert terms
    gluten_terms = set(lx.load_lexicon()["rules"]["gluten"]["terms"])
    assert [t for t in terms if t not in gluten_terms] == []


def test_each_exception_contains_exactly_one_term_occurrence():
    """AC-11-80 (matching rule 2): an exception shields exactly one occurrence of a term."""
    terms, exceptions = wheat_lists()
    assert exceptions
    for e in exceptions:
        assert len(lx._spans(norm(e), terms)) == 1, e


def test_dbt_project_reads_the_seed_folder_with_text_columns():
    """AC-11-80: data/seed/dietary is in `seed-paths`; the seed `wheat_evidence` has kind, phrase, note as text."""
    import yaml

    project = yaml.safe_load((DBT_DIR / "dbt_project.yml").read_text(encoding="utf-8"))
    assert "../../data/seed/dietary" in project["seed-paths"]
    assert "../../data/seed/places" in project["seed-paths"]
    types = project["seeds"]["flavor_hunter"]["wheat_evidence"]["+column_types"]
    assert types == {"kind": "text", "phrase": "text", "note": "text"}


def test_ingredient_lexicon_file_is_unchanged():
    """AC-11-80: the ingredient lexicon (AC-11-17) does not change."""
    assert hashlib.sha256(LEXICON_FILE.read_bytes()).hexdigest() == LEXICON_SHA256


def test_no_code_names_a_wheat_exception():
    """AC-11-80: the list lives only in the seed file; no SQL, Python or TypeScript outside tests names an exception
    phrase, and no dbt model or macro names the word `wheat` as a literal."""
    pattern = re.compile(r"gluten.free wheat|wheat.free|without wheat|no wheat|non.wheat|saracen wheat", re.I)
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
            if p.suffix == ".sql" and "dbt" in p.parts and re.search(r"'wheat'", text):
                hits.append(f"{p.relative_to(REPO)} ('wheat' literal)")
    assert hits == []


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
        for n, (dish_id, (grammar, gluten, risks, _)) in enumerate(CATALOG.items(), start=1):
            name = f"Fixture wheat case {n}"
            over = {"dish_id": dish_id, "concept_id": dish_id.split("/")[0], "canonical_name": name,
                    "variant_label": None, "name_norm": norm(name), "name_key": norm(name).replace(" ", ""),
                    # AC-11-09: an unknown allergen status carries a risk note
                    "hidden_ingredient_risks": risks or "Invented fixture note.", "flavour_grammar": grammar,
                    **{col: "unknown" for col in STATUS_COLUMNS.values()}, "gluten_status": gluten}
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
        name, url = _new_db(admin, "wheat327")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        code = build_scenario(url, tmp_path_factory.mktemp("wheat327"))
        results = _results()
        nodes = json.loads((target_dir() / "manifest.json").read_text(encoding="utf-8"))["nodes"]
        if code == 0:
            pub.publish(url, gates_exit_code=0)
        yield {"admin": admin, "name": name, "url": url, "code": code, "results": results, "nodes": nodes}
    finally:
        _drop(admin, name)


@pytest.fixture
def url(built):
    assert built["code"] == 0, "dbt build failed on the #327 fixture scenario"
    return built["url"]


@pytest.fixture
def clone(built):
    assert built["code"] == 0, "the clean build must pass before broken copies can prove anything"
    name, url = _new_db(built["admin"], "wheat327c", template=built["name"])
    try:
        yield url
    finally:
        _drop(built["admin"], name)


def _derived(url: str, table: str) -> dict[tuple[str, str], tuple[str, str, str | None, str]]:
    """(dish_id, rule) -> (status, source, derived_from, labelled_status)."""
    return {(d, r): (s, src, df, ls) for d, r, s, src, df, ls in _rows(
        url, sql.SQL("select dish_id, rule, status::text, source, derived_from, labelled_status::text "
                     "from intermediate.{}").format(sql.Identifier(table)))}


def _snapshot(url: str) -> dict:
    """The before/after picture: catalog and draft dietary rows as "status|source", draft_sha256, published gluten."""
    def rows(table: str) -> dict[str, dict[str, str]]:
        out: dict[str, dict[str, str]] = {}
        for (d, r), (s, src, _, _) in _derived(url, table).items():
            out.setdefault(d, {})[r] = f"{s}|{src}"
        return out

    return {
        "catalog": rows("int_dietary_derived"),
        "draft": rows("int_dietary_derived_draft"),
        "draft_sha256": dict(_rows(url, "select dish_id, draft_sha256 from intermediate.int_composition_draft")),
        "published_gluten": dict(_rows(url, "select dish_id, status::text from public.dish_dietary "
                                            "where rule = 'gluten_free'")),
    }


RULE_ORDER = sorted(STATUS_COLUMNS)


def encode_snapshot(snap: dict) -> dict:
    """The compact file form of `_snapshot`: per dish one string of 13 one-letter codes (rules in RULE_ORDER), one
    code per published gluten status, and the legend."""
    values = sorted({v for m in ("catalog", "draft") for r in snap[m].values() for v in r.values()}
                    | set(snap["published_gluten"].values()))
    letters = "abcdefghijklmnopqrstuvwxyz"
    assert len(values) <= len(letters)
    code = {v: letters[i] for i, v in enumerate(values)}
    return {
        "legend": {c: v for v, c in code.items()},
        "rule_order": RULE_ORDER,
        "catalog": {d: "".join(code[r[x]] for x in RULE_ORDER) for d, r in sorted(snap["catalog"].items())},
        "draft": {d: "".join(code[r[x]] for x in RULE_ORDER) for d, r in sorted(snap["draft"].items())},
        "draft_sha256": dict(sorted(snap["draft_sha256"].items())),
        "published_gluten": "".join(f"{d}={code[s]};" for d, s in sorted(snap["published_gluten"].items())),
    }


def decode_snapshot(doc: dict) -> dict:
    legend, order = doc["legend"], doc["rule_order"]
    return {
        "catalog": {d: {r: legend[c] for r, c in zip(order, s, strict=True)} for d, s in doc["catalog"].items()},
        "draft": {d: {r: legend[c] for r, c in zip(order, s, strict=True)} for d, s in doc["draft"].items()},
        "draft_sha256": doc["draft_sha256"],
        "published_gluten": {d: legend[c] for d, c in (x.split("=") for x in doc["published_gluten"].split(";") if x)},
    }


@pytest.fixture(scope="module")
def before() -> dict:
    return decode_snapshot(json.loads(BEFORE_FILE.read_text(encoding="utf-8")))


# ---------------------------------------------------------------- seed table and the dbt tests in the build


def test_clean_build_passes(built):
    assert built["code"] == 0


def test_seed_table_has_the_seven_rows_as_text(url, built):
    """AC-11-80: `dbt build` loads the seed into seeds.wheat_evidence: 7 rows, 1 term and 6 exceptions, all text."""
    assert built["results"].get(SEED_NODE, {}).get("status") == "success", "dbt seed wheat_evidence did not run"
    got = set(_rows(url, "select kind, phrase from seeds.wheat_evidence"))
    assert got == SPEC_ROWS
    assert _rows(url, "select count(*) from seeds.wheat_evidence") == [(7,)]
    types = dict(_rows(url, "select column_name, data_type from information_schema.columns "
                            "where table_schema = 'seeds' and table_name = 'wheat_evidence'"))
    assert types == {"kind": "text", "phrase": "text", "note": "text"}


@pytest.mark.parametrize("name", [SEED_TEST, TWO_WAY_TEST])
def test_wheat_dbt_tests_are_error_severity_and_pass_on_the_clean_build(built, name):
    """AC-11-80, AC-11-81: both dbt tests are in the build, error severity, and pass on the clean scenario."""
    node = next((n for uid, n in built["nodes"].items() if uid.split(".")[-1] == name), None)
    assert node is not None, f"dbt test {name} is not in the manifest (its seed or models are missing)"
    assert node["config"]["severity"].lower() == "error"
    assert (_by_name(built["results"], name) or {}).get("status") == "pass"


def test_existing_evidence_tests_still_run(built):
    """AC-11-81: the tests that no ingredient-evidence row is compatible and no draft row is permissive keep running."""
    for name in ("assert_ingredient_evidence_never_compatible", "assert_dietary_draft_never_permissive", GATE):
        assert (_by_name(built["results"], name) or {}).get("status") == "pass", name


# ---------------------------------------------------------------- catalog rows (AC-11-81)


@pytest.mark.parametrize("dish_id", list(CATALOG))
def test_catalog_gluten_row(url, dish_id):
    """AC-11-81: each catalog case's gluten_free row (status, source, derived_from) in int_dietary_derived."""
    got = _derived(url, "int_dietary_derived")[(dish_id, "gluten_free")][:3]
    assert got == CATALOG[dish_id][3]


def test_catalog_rows_match_the_python_reference(url):
    """AC-11-80, AC-11-81: every gluten_free catalog row labelled unknown is not_compatible from ingredients exactly
    when a required grammar item has a wheat match (Python matcher on the seed list), derived_from = those items."""
    terms, exceptions = wheat_lists()
    grammars = dict(_rows(url, "select dish_id, flavour_grammar from staging.stg_catalog__dishes"))
    derived = _derived(url, "int_dietary_derived")
    bad = []
    for (d, rule), (status, source, derived_from, labelled) in derived.items():
        if rule != "gluten_free":
            continue
        hits = sorted({i for i in _required_items(grammars.get(d)) if wheat_match(i, terms, exceptions)})
        if labelled == "unknown" and hits:
            want = (NC, "ingredients", "; ".join(hits))
        else:
            want = (labelled, "label", "gluten_status")
        if (status, source, derived_from) != want:
            bad.append((d, (status, source, derived_from), want))
    assert bad == []


def test_other_rules_of_a_wheat_dish_keep_their_evidence(url, before):
    """AC-11-13: shellfish, egg and soy evidence is unchanged next to wheat (each `not_compatible` from its own
    item), and no other rule of the dish changes."""
    derived = _derived(url, "int_dietary_derived")
    for rule, item in (("shellfish_free", "shrimp"), ("egg_free", "egg"), ("soy_free", "soy")):
        assert derived[(OTHER_EVIDENCE, rule)][:3] == (NC, "ingredients", item)
    for rule in STATUS_COLUMNS:
        if rule != "gluten_free":
            s, src, _, _ = derived[(OTHER_EVIDENCE, rule)]
            assert f"{s}|{src}" == before["catalog"][OTHER_EVIDENCE][rule], rule


# ---------------------------------------------------------------- draft rows (AC-11-81)


@pytest.mark.parametrize("dish_id", list(DRAFT))
def test_draft_gluten_status(url, dish_id):
    """AC-11-81: the draft gluten_free status of each pending case (int_dietary_derived_draft)."""
    status, source, _, _ = _derived(url, "int_dietary_derived_draft")[(dish_id, "gluten_free")]
    want = DRAFT[dish_id][1]
    assert (status, source) == ((NC, "ingredients") if want == NC else ("unknown", "label"))


def test_draft_rows_match_the_python_reference(url):
    """AC-11-81: every draft gluten_free row is not_compatible from ingredients exactly when a required item of the
    draft grammar has a wheat match; derived_from lists only those items."""
    terms, exceptions = wheat_lists()
    grammars = dict(_rows(url, "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft"))
    bad = []
    for (d, rule), (status, source, derived_from, labelled) in _derived(url, "int_dietary_derived_draft").items():
        if rule != "gluten_free":
            continue
        hits = {i for i in _required_items(grammars[d]) if wheat_match(i, terms, exceptions)}
        if labelled == "unknown" and hits:
            ok = (status, source) == (NC, "ingredients") and set((derived_from or "").split("; ")) == hits
        else:
            ok = (status, source) == (labelled, "label")
        if not ok:
            bad.append((d, status, source, derived_from, sorted(hits)))
    assert bad == []


def test_every_draft_sha256_is_unchanged(url, before):
    """AC-11-81: the draft grammar and every draft_sha256 are unchanged, so no owner approval is invalidated."""
    got = dict(_rows(url, "select dish_id, draft_sha256 from intermediate.int_composition_draft"))
    assert set(DRAFT) <= set(got)
    assert got == before["draft_sha256"]


# ---------------------------------------------------------------- before / after (AC-11-13, AC-11-81)


def _changes(before_rows: dict, after_rows: dict) -> dict[tuple[str, str], tuple[str | None, str | None]]:
    keys = {(d, r) for d, rules in before_rows.items() for r in rules} | {
        (d, r) for d, rules in after_rows.items() for r in rules}
    return {(d, r): (before_rows.get(d, {}).get(r), after_rows.get(d, {}).get(r)) for d, r in keys
            if before_rows.get(d, {}).get(r) != after_rows.get(d, {}).get(r)}


@pytest.mark.parametrize("model", ["catalog", "draft"])
def test_only_unknown_gluten_rows_with_wheat_change_and_only_to_not_compatible(url, before, model):
    """AC-11-13, AC-11-81 [safety]: against the pre-#327 build of the same scenario, every changed row is a
    gluten_free row going from unknown (label) to not_compatible (ingredients): none moves toward compatible, none
    outside gluten_free; and the changed dishes are exactly the expected flips."""
    after = _snapshot(url)[model]
    changes = _changes(before[model], after)
    wrong = {k: v for k, v in changes.items()
             if k[1] != "gluten_free" or v != ("unknown|label", "not_compatible|ingredients")}
    assert wrong == {}
    flipped = {d for d, _ in changes}
    if model == "catalog":
        assert flipped == {d for d, case in CATALOG.items() if case[3][1] == "ingredients"}
    else:
        assert {d for d in DRAFT if DRAFT[d][1] == NC} <= flipped
        assert not ({d for d in DRAFT if DRAFT[d][1] != NC} & flipped)


def test_published_gluten_visibility_is_unchanged(url, before):
    """AC-11-81: the dishes visible to a user with only the gluten rule (published gluten_free compatible or
    omit_on_request, 07 AC-07-03) are the same; only published unknown -> not_compatible changes."""
    after = _snapshot(url)["published_gluten"]
    visible = ("compatible", "omit_on_request")
    assert {d for d, s in after.items() if s in visible} == {d for d, s in before["published_gluten"].items()
                                                             if s in visible}
    changes = {d: (before["published_gluten"].get(d), s) for d, s in after.items()
               if before["published_gluten"].get(d) != s}
    assert changes and set(changes.values()) == {("unknown", NC)}


# ---------------------------------------------------------------- eligibility input (07 AC-07-22, AC-07-23)


def test_export_gives_the_engine_the_flipped_status(url, tmp_path):
    """AC-11-81: the export the eligibility tests read (`npm run test:catalog`) has gluten_free not_compatible for
    the fixture wheat dish, and no dish with a required wheat match and gluten_free compatible."""
    out = tmp_path / "catalog-export.json"
    export_catalog(url, out)
    doc = json.loads(out.read_text(encoding="utf-8"))
    by_id = {d["dish_id"]: d for d in doc["dishes"]}
    assert by_id[WHEAT_DISH]["dietary"]["gluten_free"] == NC
    terms, exceptions = wheat_lists()
    leaks = [d["dish_id"] for d in doc["dishes"] if d["dietary"]["gluten_free"] == "compatible"
             and any(wheat_match(i, terms, exceptions) for i in _required_items(d.get("flavour_grammar")))]
    assert leaks == []


def test_fixture_export_passes_the_catalog_safety_tests(url, tmp_path):
    """07 AC-07-22, AC-07-23: `npm run test:catalog` on the fixture export (all 8,192 rule sets; synthetic users on
    Today, swaps and Swipe). Needs apps/web dependencies (`npm ci`); skipped where they are not installed (the CI
    pipeline-tests job), where the seed catalog job runs the same tests on the seed export."""
    web = REPO / "apps" / "web"
    if not (web / "node_modules" / ".bin" / "vitest").exists():
        pytest.skip("apps/web dependencies are not installed (npm ci)")
    out = tmp_path / "catalog-export.json"
    export_catalog(url, out)
    run = subprocess.run(["npm", "run", "-s", "test:catalog", "--", str(out)], cwd=web, capture_output=True,
                         text=True, timeout=600, check=False)
    assert run.returncode == 0, run.stdout[-3000:] + run.stderr[-3000:]


# ---------------------------------------------------------------- the AC-11-09 gate (compatible + required wheat)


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
    """Run the compiled SQL of a singular dbt test and return its `problem` values."""
    compiled = next((target_dir() / "compiled").rglob(f"{test_name}.sql"), None)
    assert compiled is not None, f"no compiled SQL for {test_name}"
    with psycopg.connect(url) as c:
        cur = c.execute(compiled.read_text(encoding="utf-8"))
        cols = [d.name for d in cur.description]
        return {r[cols.index("problem")] for r in cur.fetchall()}


SEED_BROKEN = {
    "phrase_blank": ("update seeds.wheat_evidence set phrase = '  ' where phrase = 'non wheat'",
                     "phrase null or blank"),
    "phrase_null": ("update seeds.wheat_evidence set phrase = null where phrase = 'non wheat'",
                    "phrase null or blank"),
    "kind_null": ("update seeds.wheat_evidence set kind = null where phrase = 'no wheat'", "kind null or blank"),
    "kind_blank": ("update seeds.wheat_evidence set kind = '' where phrase = 'no wheat'", "kind null or blank"),
    "kind_unknown": ("update seeds.wheat_evidence set kind = 'hidden_form' where phrase = 'no wheat'",
                     "kind not term or exception"),
    "phrase_repeated": ("insert into seeds.wheat_evidence (kind, phrase, note) "
                        "values ('exception', 'no wheat', 'synthetic')", "phrase repeated"),
    "phrase_unnormalised": ("update seeds.wheat_evidence set phrase = 'Wheat-Free' where phrase = 'wheat free'",
                            "phrase not lexicon-normalised"),
    "no_term_row": ("delete from seeds.wheat_evidence where kind = 'term'", "no term row"),
    "term_not_gluten_lexicon": ("insert into seeds.wheat_evidence (kind, phrase, note) "
                                "values ('term', 'wheatgrass', 'synthetic')", "term not a gluten lexicon term"),
    "exception_zero_terms": ("insert into seeds.wheat_evidence (kind, phrase, note) "
                             "values ('exception', 'gluten free oats', 'synthetic')",
                             "exception without exactly one term occurrence"),
    "exception_two_terms": ("insert into seeds.wheat_evidence (kind, phrase, note) "
                            "values ('exception', 'wheat no wheat', 'synthetic')",
                            "exception without exactly one term occurrence"),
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


TWO_WAY_BROKEN = {
    "catalog_wheat_left_unknown": (
        "update intermediate.int_dietary_derived set status = 'unknown', source = 'label' "
        f"where dish_id = '{WHEAT_DISH}' and rule = 'gluten_free'",
        "unknown gluten label with a required wheat match is not not_compatible from ingredients"),
    "catalog_ingredients_without_wheat": (
        "update intermediate.int_dietary_derived set status = 'not_compatible', source = 'ingredients' "
        f"where dish_id = '{NO_WHEAT_DISH}' and rule = 'gluten_free'",
        "gluten status from ingredients without a required wheat match on an unknown label"),
    "catalog_ingredients_from_optional_wheat": (
        "update intermediate.int_dietary_derived set status = 'not_compatible', source = 'ingredients' "
        f"where dish_id = '{OPTIONAL_DISH}' and rule = 'gluten_free'",
        "gluten status from ingredients without a required wheat match on an unknown label"),
    "catalog_ingredients_over_a_label": (
        "update intermediate.int_dietary_derived set source = 'ingredients' "
        f"where dish_id = '{LABELLED_NC}' and rule = 'gluten_free'",
        "gluten status from ingredients without a required wheat match on an unknown label"),
    "draft_wheat_left_unknown": (
        "update intermediate.int_dietary_derived_draft set status = 'unknown', source = 'label' "
        f"where dish_id = '{DRAFT_WHEAT}' and rule = 'gluten_free'",
        "unknown gluten label with a required wheat match is not not_compatible from ingredients"),
    "draft_ingredients_without_wheat": (
        "update intermediate.int_dietary_derived_draft set status = 'not_compatible', source = 'ingredients' "
        f"where dish_id = '{DRAFT_NO_WHEAT}' and rule = 'gluten_free'",
        "gluten status from ingredients without a required wheat match on an unknown label"),
}


@pytest.mark.parametrize("case", list(TWO_WAY_BROKEN))
def test_two_way_test_fails_on_a_broken_copy(clone, case):
    """AC-11-81: the two-way test fails on the catalog and on the draft model, each way."""
    stmt, problem = TWO_WAY_BROKEN[case]
    with psycopg.connect(clone, autocommit=True) as c:
        assert c.execute(stmt).rowcount == 1, f"{case}: statement changed no row"
    code = run_dbt(["test", "--select", TWO_WAY_TEST], clone)
    assert (_by_name(_results(), TWO_WAY_TEST) or {}).get("status") == "fail", f"{case}: {TWO_WAY_TEST} did not fail"
    assert code != 0
    assert problem in _problems(clone, TWO_WAY_TEST)
