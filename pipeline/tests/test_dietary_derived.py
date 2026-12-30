"""Derived dietary statuses (#16, AC-11-13, AC-11-14, AC-07-08, AC-07-09) on the real seed catalog.

The dbt models `int_dietary_ingredient_hits` and `int_dietary_derived` re-implement the lexicon's matching rules in
SQL. This test builds them on the published seed catalog in a throwaway database and compares every row with an
independent derivation written here on top of the Python matcher (`flavor_pipeline.lexicon`), which is the
reference implementation of the lexicon's `matching` field. Any difference fails, so the SQL can neither miss an
ingredient (unsafe) nor drift from the documented rules.

Small hand-made cases (shrimp paste, vegan -> egg/dairy/shellfish, legacy fish -> shellfish, exceptions) are dbt
unit tests in pipeline/dbt/models/intermediate/_int_dietary.yml; invariants are dbt tests in
pipeline/dbt/tests/dietary/.
"""

import uuid
from functools import cache
from pathlib import Path

import pytest
from nut_sesame_reference import NUT_SESAME_RULES, free_from_stops

from flavor_pipeline import cli
from flavor_pipeline import lexicon as lx
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.normalize import norm

FIXTURES = Path(__file__).parent / "fixtures"

# AC-11-13, AC-11-87 (#391), AC-11-90 (#394): the twelve rules whose ingredient evidence is a definite lexicon match
# (for peanut, tree nut and sesame only in an item without a free-from phrase of the rule, AC-11-91)
NEW_RULES = {"shellfish_free": "shellfish", "egg_free": "egg", "soy_free": "soy", "pork_free": "pork", "halal": "halal",
             "fish_free": "fish", "dairy_free": "dairy", "vegetarian": "veg", "vegan": "vegan", **NUT_SESAME_RULES}
# target rule -> rules whose `compatible` implies it (Q26)
IMPLIED_BY = {
    "dairy_free": ("vegan",),
    "egg_free": ("vegan",),
    "shellfish_free": ("fish_free", "vegan", "vegetarian"),
}
MODELS = "+int_dietary_derived +int_dietary_contradictions +int_dietary_derived_report"


@pytest.fixture(scope="module")
def seed_db(tmp_path_factory):
    """A throwaway database with the seed catalog loaded and the dietary models built."""
    import os

    import psycopg
    from psycopg import sql

    from flavor_pipeline.database import resolve_database_url, with_dbname

    admin = os.environ.get("FH_TEST_DATABASE_URL")
    if not admin:
        try:
            admin = resolve_database_url()
        except LookupError:
            admin = None
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    name = f"fh_test_{uuid.uuid4().hex[:8]}"
    try:
        with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if required:
            raise
        pytest.skip(f"database server not reachable: {e}")
    url = with_dbname(admin, name)
    staging = tmp_path_factory.mktemp("seed-staging")
    try:
        # the published seed catalog (config default); external sources from raw fixtures, as in CI
        assert cli.main(["stage", "--external-dir", str(FIXTURES), "--staging-dir", str(staging)]) == 0
        assert cli.main(["migrate", "--database-url", url]) == 0
        assert cli.main(["load", "--database-url", url, "--staging-dir", str(staging)]) == 0
        # `dbt run` builds no seed; the dietary models read the seed wheat_evidence (#327, AC-11-80)
        assert run_dbt(["seed"], url) == 0
        assert run_dbt(["run", "--select", *MODELS.split()], url) == 0
        yield url
    finally:
        with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _query(url: str, q: str) -> list[tuple]:
    import psycopg

    with psycopg.connect(url) as c:
        return c.execute(q).fetchall()


# ---------------------------------------------------------------- reference derivation (Python matcher)

LEX = lx.load_lexicon()


@cache
def _definite(text: str) -> frozenset[str]:
    return frozenset(lx.match_rules(text, LEX))


@cache
def _possible(text: str) -> frozenset[str]:
    return frozenset(lx.may_contain_rules(text, LEX))


@cache
def _wheat(text: str) -> bool:
    """AC-11-80 (#327, #376, #379): a gluten evidence match (a seed term or a soy-sauce match) over the dbt seed
    data/seed/dietary/wheat_evidence.csv and the lexicon's gluten exceptions."""
    from test_wheat_evidence import gluten_evidence

    return gluten_evidence(text)


def _ingredients(grammar: dict | None) -> list[tuple[str, bool]] | None:
    """(ingredient, optional) pairs; None when the structure is not fully known."""
    if not isinstance(grammar, dict):
        return None
    out: list[tuple[str, bool]] = []
    for part in grammar.values():
        if not isinstance(part, list):
            return None
        for item in part:
            text = item.get("ingredient") if isinstance(item, dict) else None
            if not isinstance(text, str) or not norm(text):
                return None
            out.append((text, item.get("optional") is True))
    return out or None


def _reference(url: str) -> dict[tuple[str, str], tuple[str, str]]:
    """(dish_id, rule) -> (status, source) derived with the Python matcher."""
    dishes = {d: (g, risks) for d, g, risks in _query(
        url, "select dish_id, flavour_grammar, hidden_ingredient_risks from staging.stg_catalog__dishes")}
    labels: dict[str, dict[str, tuple[str, str]]] = {}
    for d, rule, status, col in _query(
            url, "select dish_id, rule, status::text, source_column from staging.stg_catalog__dietary"):
        labels.setdefault(d, {})[rule] = (status, col.removesuffix("_status"))

    out: dict[tuple[str, str], tuple[str, str]] = {}
    for d, rules in labels.items():
        grammar, risks = dishes[d]
        ings = _ingredients(grammar)
        for rule, (status, key) in rules.items():
            # AC-11-13, AC-11-94 (#399): ingredient evidence acts on a labelled `unknown` and on a labelled
            # `omit_on_request`; every other labelled status is kept
            if status not in ("unknown", "omit_on_request"):
                out[d, rule] = (status, "label")
                continue
            definite = [i for i, opt in ings or [] if not opt and key in _definite(i)
                        and not (rule in NUT_SESAME_RULES and free_from_stops(i, key))]
            if rule in NEW_RULES and definite:
                out[d, rule] = ("not_compatible", "ingredients")
                continue
            # AC-11-13, AC-11-80, AC-11-81: gluten's ingredient evidence is a gluten evidence match only
            if rule == "gluten_free" and any(not opt and _wheat(i) for i, opt in ings or []):
                out[d, rule] = ("not_compatible", "ingredients")
                continue
            if status != "unknown":  # a labelled omit_on_request without evidence is kept
                out[d, rule] = (status, "label")
                continue
            texts = [i for i, _ in ings or []] + ([risks] if risks else [])
            any_hit = any(key in _definite(t) | _possible(t) for t in texts)
            implied = [s for s in IMPLIED_BY.get(rule, ()) if rules[s][0] == "compatible"]
            if implied and ings is not None and not any_hit:
                out[d, rule] = ("compatible", "implied")
            else:
                out[d, rule] = ("unknown", "label")
    return out


# ---------------------------------------------------------------- tests

def test_every_row_matches_the_python_reference(seed_db):
    got = {(d, r): (s, src) for d, r, s, src in _query(
        seed_db, "select dish_id, rule, status::text, source from intermediate.int_dietary_derived")}
    want = _reference(seed_db)
    assert len(got) == len(want) == 13 * len({d for d, _ in want})
    diff = sorted((k, got.get(k), v) for k, v in want.items() if got.get(k) != v)
    assert not diff, f"{len(diff)} rows differ from the Python reference, e.g. {diff[:10]}"


def test_ingredient_hits_match_the_python_matcher(seed_db):
    """Every definite / may-contain hit the Python matcher finds in the grammar, and nothing else."""
    got = {(d, k, i, kind) for d, k, i, kind in _query(seed_db, """
        select distinct dish_id, rule_key, ingredient, match_class
        from intermediate.int_dietary_ingredient_hits where origin = 'grammar'""")}
    want = set()
    for d, g in _query(seed_db, "select dish_id, flavour_grammar from staging.stg_catalog__dishes"):
        for ing, _ in _ingredients(g) or []:
            want |= {(d, k, ing, "definite") for k in _definite(ing)}
            want |= {(d, k, ing, "may_contain") for k in _possible(ing)}
    assert got == want, f"missing in SQL: {sorted(want - got)[:10]}; extra in SQL: {sorted(got - want)[:10]}"


def test_shrimp_paste_dishes_are_not_shellfish_free(seed_db):
    rows = _query(seed_db, """
        select d.status::text, d.source from intermediate.int_dietary_derived d
        join intermediate.int_dietary_ingredient_hits h using (dish_id)
        where h.rule_key = 'shellfish' and h.ingredient ilike '%shrimp paste%' and not h.is_optional
          and h.origin = 'grammar' and d.rule = 'shellfish_free'""")
    assert rows, "seed catalog should contain at least one dish with shrimp paste"
    assert set(rows) == {("not_compatible", "ingredients")}


def test_fish_rule_is_the_legacy_fish_status(seed_db):
    """AC-07-09: the fish rule is the legacy fish status, except a legacy `unknown` (AC-11-87) or `omit_on_request`
    (AC-11-94, #399) that fish evidence makes `not_compatible`."""
    rows = _query(seed_db, """
        select count(*) filter (where not ((d.status = l.status and d.source = 'label')
                                           or (l.status in ('unknown', 'omit_on_request')
                                               and d.status = 'not_compatible'
                                               and d.source = 'ingredients'))), count(*)
        from intermediate.int_dietary_derived d
        join staging.stg_catalog__dietary l using (dish_id, rule) where rule = 'fish_free'""")
    bad, n = rows[0]
    assert n > 0 and bad == 0


def test_seed_catalog_omit_on_request_with_required_evidence_is_not_compatible(seed_db):
    """AC-11-94 (#399) [safety], on the seed catalog: every labelled `omit_on_request` row whose dish has a required
    item giving that rule's evidence (Python reference) is `not_compatible` from `ingredients` with a non-blank
    derived_from; every other labelled `omit_on_request` row is kept from its label. The spec writer's estimate is
    at least one such row (SEA-TH-038/ref Thai suki, fish_free, a required `seafood` item), so the check is not
    vacuous; no row moves toward compatible."""
    got = {(d, r): (s, src, df) for d, r, s, src, df in _query(seed_db, """
        select d.dish_id, d.rule, d.status::text, d.source, d.derived_from
        from intermediate.int_dietary_derived d
        join staging.stg_catalog__dietary l using (dish_id, rule)
        where l.status = 'omit_on_request'""")}
    want = _reference(seed_db)
    flips = sorted(k for k in got if want[k] == ("not_compatible", "ingredients"))
    assert flips, "the seed catalog should hold at least one omit_on_request row with required evidence"
    assert ("SEA-TH-038/ref", "fish_free") in flips
    bad = [(k, got[k]) for k in flips if got[k][:2] != ("not_compatible", "ingredients")
           or not (got[k][2] or "").strip()]
    bad += [(k, got[k]) for k in got if k not in flips and got[k][:2] != ("omit_on_request", "label")]
    assert bad == []


def test_report_lists_implied_counts_per_rule(seed_db):
    rows = _query(seed_db, """
        select rule, n_implied from intermediate.int_dietary_derived_report
        where rule in ('dairy_free', 'egg_free', 'shellfish_free')""")
    want = _reference(seed_db)
    counts = {r: sum(1 for (_, rr), v in want.items() if rr == r and v[1] == "implied")
              for r in ("dairy_free", "egg_free", "shellfish_free")}
    assert dict(rows) == counts


def test_seed_catalog_has_no_label_contradicting_its_ingredients(seed_db):
    """#128: on the published catalog the build gate (assert_no_dietary_label_contradictions) finds nothing.
    Before the fix it listed 12 rows: 9 label_vs_ingredient and 3 implied_vs_ingredient (legacy fish-free dishes
    whose required "seafood" broke the shellfish compatibility they implied)."""
    rows = _query(seed_db, """
        select dish_id, rule, kind, detail from intermediate.int_dietary_contradictions
        where kind <> 'implied_blocked' order by 1, 2""")
    assert rows == []
    assert run_dbt(["test", "--select", "assert_no_dietary_label_contradictions"], seed_db) == 0


def test_confirmed_soy_sauce_correction_loads_as_not_compatible(seed_db):
    """AC-11-85 Labelled rows (D6, coordinator confirmation 2026-12-29): after the load the corrected seed row
    SEA-PH-026/ref (Crispy pata) is gluten_free not_compatible from its label (label_version v2.0.4-draft), so the
    warn test of AC-11-85 no longer lists it."""
    rows = _query(seed_db, """
        select d.status::text, d.source, l.status::text from intermediate.int_dietary_derived d
        join staging.stg_catalog__dietary l using (dish_id, rule)
        where d.dish_id = 'SEA-PH-026/ref' and d.rule = 'gluten_free'""")
    assert rows == [("not_compatible", "label", "not_compatible")]
    assert _query(seed_db, "select label_version from staging.stg_catalog__dishes "
                           "where dish_id = 'SEA-PH-026/ref'") == [("v2.0.4-draft",)]


# #394 performance rule (owner, 2026-12-29, after the live timeout): every new or changed dbt node runs in under 10 s
# on the seed catalog with statement_timeout = '2min'. int_dietary_ingredient_hits is not listed: #394 should not need
# to change it (it already finds every definite match; free-from is applied downstream), and it alone takes 5.6 s on the
# seed catalog (14.3 s under `pytest -n 6` load, 2026-12-29), so add it here if the implementation does change it.
TIMED_394 = ("nut_sesame_evidence", "int_dietary_derived", "int_dietary_derived_draft",
             "assert_new_rules_unknown_unless_evidence", "assert_nut_sesame_evidence_seed_valid",
             "assert_ingredient_evidence_names_its_items")


def test_issue_394_dbt_nodes_run_under_10_s_on_the_seed_catalog(seed_db, monkeypatch):
    """AC-11-90, AC-11-91 (owner performance rule): the seed nut_sesame_evidence, the changed dietary models
    (int_dietary_derived, int_dietary_derived_draft) and the new or changed dbt tests
    (the twelve-rule test, the seed test, the derived_from test, and any other test on the seed) each finish in
    under 10 s on the seed catalog, with statement_timeout = '2min' on every dbt connection."""
    import json

    from flavor_pipeline.dbt import target_dir

    monkeypatch.setenv("PGOPTIONS", "-c statement_timeout=120000")

    def results() -> dict[str, dict]:
        doc = json.loads((target_dir() / "run_results.json").read_text(encoding="utf-8"))
        return {r["unique_id"]: r for r in doc["results"]}

    timed: dict[str, dict] = {}
    run_dbt(["seed", "--select", "nut_sesame_evidence"], seed_db)
    timed |= results()
    run_dbt(["run", "--select", "+int_dietary_derived_draft", "+int_dietary_derived"], seed_db)
    timed |= results()
    run_dbt(["test", "--select", "nut_sesame_evidence", "assert_new_rules_unknown_unless_evidence",
             "assert_ingredient_evidence_names_its_items"], seed_db)
    timed |= results()
    by_name = {uid.split(".")[-1]: r for uid, r in timed.items()}
    missing = [n for n in TIMED_394 if n not in by_name]
    assert missing == [], f"dbt nodes did not run: {missing}"
    on_seed = [r for uid, r in timed.items() if uid.startswith("test.") and "nut_sesame_evidence" in uid]
    checked = [by_name[n] for n in TIMED_394] + on_seed
    failed = [(r["unique_id"], r["status"]) for r in checked if r["status"] not in ("success", "pass")]
    assert failed == []
    slow = [(r["unique_id"], round(r["execution_time"], 2)) for r in checked if r["execution_time"] >= 10]
    assert slow == []
