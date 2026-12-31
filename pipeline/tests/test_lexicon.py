"""Ingredient lexicon (data/seed/ingredient_lexicon.json): schema, content rules, matching, raw load."""

import copy
import json
import re

import psycopg
import pytest
from jsonschema import Draft202012Validator

from flavor_pipeline import lexicon as lx
from flavor_pipeline import load as ld
from flavor_pipeline.migrate import migrate
from flavor_pipeline.normalize import norm
from flavor_pipeline.staging import catalog as st_catalog

LISTS = ("terms", "hidden_forms", "may_contain")


@pytest.fixture(scope="module")
def lex() -> dict:
    return lx.load_lexicon()


def _raw() -> dict:
    return json.loads(lx.LEXICON_PATH.read_text(encoding="utf-8"))


# ---------------------------------------------------------------- file and schema

def test_lexicon_file_is_valid_against_its_json_schema():
    schema = json.loads(lx.SCHEMA_PATH.read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    errors = sorted(Draft202012Validator(schema).iter_errors(_raw()), key=str)
    assert errors == [], [e.message for e in errors]


def test_lexicon_has_a_semantic_version(lex):
    assert re.fullmatch(r"\d+\.\d+\.\d+", lex["version"])
    assert lex["source"]


def test_lexicon_version_bumped_for_seafood_change(lex):
    """1.0.0 had "seafood" as fish may-contain only; 1.1.0 makes it (and synonyms) definite for fish (#128)."""
    assert tuple(int(p) for p in lex["version"].split(".")) >= (1, 1, 0)


def test_rules_are_exactly_the_13_catalog_status_columns(lex):
    catalog_rules = [c.removesuffix("_status") for c in st_catalog.EXISTING_STATUSES + st_catalog.NEW_STATUSES]
    assert list(lx.RULES) == catalog_rules
    assert set(lex["rules"]) == set(catalog_rules)
    for rule, entry in lex["rules"].items():
        assert entry["status_column"] == f"{rule}_status"


def test_every_rule_has_terms(lex):
    for rule, entry in lex["rules"].items():
        assert entry["terms"], rule


@pytest.mark.parametrize(("hidden", "rule"), [
    ("fish sauce", "fish"), ("shrimp paste", "shellfish"), ("lard", "pork"), ("ghee", "dairy"),
    ("whey", "dairy"), ("casein", "dairy"), ("tahini", "sesame"), ("miso", "soy"), ("tamari", "soy"),
    ("seitan", "gluten"), ("peanut oil", "peanut"),
])
def test_required_hidden_forms_are_listed_and_match(lex, hidden, rule):
    assert hidden in lex["rules"][rule]["hidden_forms"]
    assert rule in lx.match_rules(hidden, lex)


def test_terms_are_lower_case_normalised_and_unique(lex):
    def check(items, where):
        for t in items:
            assert t == norm(t), f"{where}: {t!r} is not normalised (expected {norm(t)!r})"
        dup = sorted({t for t in items if items.count(t) > 1})
        assert not dup, f"{where}: duplicate terms {dup}"

    for rule, entry in lex["rules"].items():
        for key in (*LISTS, "exceptions"):
            check(entry.get(key, []), f"{rule}.{key}")
        check([t for key in LISTS for t in entry.get(key, [])], f"{rule} (a term sits in two lists)")
    check(lex["numbing_terms"], "numbing_terms")
    check([t for k, syns in lex["skip_synonyms"].items() for t in [k, *syns]],
          "skip_synonyms (a term sits in two groups)")


@pytest.mark.parametrize(("wider", "narrower"), [
    ("vegan", "veg"), ("vegan", "dairy"), ("vegan", "egg"),
    ("veg", "fish"), ("veg", "shellfish"), ("veg", "pork"),
    ("halal", "pork"),
])
def test_wider_rules_cover_every_term_of_the_rules_they_imply(lex, wider, narrower):
    """Definitions (AC-11-09): vegan excludes everything vegetarian, dairy and egg exclude; etc."""
    w, n = lex["rules"][wider], lex["rules"][narrower]
    w_definite = set(w["terms"]) | set(w["hidden_forms"])
    missing = (set(n["terms"]) | set(n["hidden_forms"])) - w_definite
    assert not missing, f"{wider} lacks definite terms of {narrower}: {sorted(missing)}"
    missing = set(n.get("may_contain", [])) - w_definite - set(w.get("may_contain", []))
    assert not missing, f"{wider} lacks may-contain terms of {narrower}: {sorted(missing)}"


def test_each_exception_hides_exactly_one_term_of_its_rule(lex):
    """`oyster mushroom` may switch off `oyster`; an exception that swallows two terms
    (`goat cheese` under vegan) would hide a real match, so it is not allowed."""
    for rule, entry in lex["rules"].items():
        for exc in entry.get("exceptions", []):
            hits = lx.term_hits(exc, [t for key in LISTS for t in entry.get(key, [])])
            assert len(hits) == 1, f"{rule}: exception {exc!r} contains {len(hits)} terms {hits}"


# ---------------------------------------------------------------- matching

@pytest.mark.parametrize(("ingredient", "must", "must_not"), [
    ("Fish sauce", {"fish", "veg", "vegan"}, {"shellfish"}),
    ("anchovies", {"fish"}, set()),
    ("Crème fraîche", {"dairy", "vegan"}, set()),
    ("peanut butter", {"peanut"}, {"dairy", "vegan"}),
    ("coconut milk", set(), {"dairy", "vegan", "treenut"}),
    ("butter and peanut butter", {"dairy", "peanut"}, set()),
    ("oyster mushroom", set(), {"shellfish", "veg"}),
    ("oyster sauce", {"shellfish", "veg"}, set()),
    ("red kidney beans", set(), {"veg"}),
    ("glutinous rice mochi", set(), {"gluten"}),
    ("grated nutmeg", set(), {"treenut", "peanut"}),
    ("eggplant", set(), {"egg"}),
    ("egg noodles", {"egg"}, set()),
    ("water chestnut", set(), {"treenut"}),
    ("roasted chestnuts", {"treenut"}, set()),
    ("pork belly", {"pork", "halal", "veg", "vegan"}, set()),
    ("bacon lardons", {"pork"}, set()),
    ("tofu", {"soy"}, {"veg", "vegan"}),
    ("light soy sauce", {"soy", "gluten"}, set()),
    ("toasted sesame oil", {"sesame"}, set()),
    ("Shaoxing rice wine", {"halal"}, {"veg"}),
    ("red wine vinegar", set(), {"halal"}),
    ("chicken stock", {"veg", "vegan"}, {"pork"}),
    ("honey", {"vegan"}, {"veg"}),
    ("prawns", {"shellfish", "veg"}, {"fish"}),
    # false positives found by running the lexicon over the seed catalog's grammar ingredients
    ("wood-oven roasted milk-fed lamb", {"veg"}, {"dairy"}),
    ("goat trotters", {"veg"}, {"pork", "halal"}),
    ("pressed fried guinea pig", {"veg"}, {"pork", "halal"}),
    ("thin rice-flour crepe", set(), {"gluten"}),
    ("mashed beans thickened with manioc flour", set(), {"gluten"}),
    ("vegetarian oyster sauce", set(), {"shellfish", "veg", "vegan"}),
    ("silky steamed egg custard", {"egg"}, {"dairy"}),
    ("chilled soybean milk broth", set(), {"dairy", "vegan"}),
])
def test_match_rules(lex, ingredient, must, must_not):
    got = lx.match_rules(ingredient, lex)
    assert must <= got, f"{ingredient!r}: expected {sorted(must)} in {sorted(got)}"
    assert not (must_not & got), f"{ingredient!r}: unexpected {sorted(must_not & got)}"


@pytest.mark.parametrize("ingredient", [
    "seafood", "mixed seafood", "chicken or seafood", "diner-chosen meats, seafood and vegetables",
    "frutti di mare", "spaghetti ai frutti di mare", "fruits de mer", "assiette de fruits de mer",
])
def test_seafood_is_definite_for_fish_and_shellfish(lex, ingredient):
    """#128: "seafood" (and its clear synonyms) usually means fish and shellfish, so it is definite evidence for
    both rules. As a fish `may_contain` term it could not show that a dish labelled fish-free contradicts its own
    ingredients (Doria, Mala xiang guo, Moo kratha)."""
    got = lx.match_rules(ingredient, lex)
    assert {"fish", "shellfish", "veg", "vegan"} <= got, f"{ingredient!r}: got {sorted(got)}"


def test_seafood_terms_are_not_may_contain_for_fish(lex):
    for term in ("seafood", "frutti di mare", "fruits de mer"):
        for rule in ("fish", "shellfish"):
            assert term in lex["rules"][rule]["terms"], (rule, term)
            assert term not in lex["rules"][rule]["may_contain"], (rule, term)


def test_may_contain_is_reported_separately_from_definite_matches(lex):
    assert "pork" not in lx.match_rules("beef sausage", lex)
    assert "pork" in lx.may_contain_rules("beef sausage", lex)
    assert "pork" not in lx.may_contain_rules("pork sausage", lex)  # already definite
    assert lx.may_contain_rules("plain rice", lex) == set()


@pytest.mark.parametrize(("ingredient", "skip", "expected"), [
    ("fresh coriander leaves", "cilantro", True),
    ("cilantro", "Coriander leaf", True),
    ("chopped cilantro", "cilantro", True),
    ("ground coriander seed", "cilantro", False),
    ("durian paste", "durian", True),
    ("aubergine", "eggplant", True),
    ("spring onions", "scallion", True),
    ("onion", "scallion", False),
])
def test_matches_skip_uses_synonyms(lex, ingredient, skip, expected):
    assert lx.matches_skip(ingredient, skip, lex) is expected


@pytest.mark.parametrize(("ingredient", "expected"), [
    ("Sichuan peppercorns", True), ("ground szechuan pepper", True), ("timur", True), ("sansho", True),
    ("huajiao oil", True), ("black pepper", False), ("white peppercorns", False),
])
def test_is_numbing(lex, ingredient, expected):
    assert lx.is_numbing(ingredient, lex) is expected


# ---------------------------------------------------------------- validation of a broken file

@pytest.mark.parametrize(("mutate", "message"), [
    (lambda d: d["rules"].pop("soy"), "soy"),
    (lambda d: d["rules"]["fish"]["terms"].append("Tuna Steak"), "normalised"),
    (lambda d: d["rules"]["fish"]["terms"].append("tuna"), "duplicate"),
    (lambda d: d["rules"]["egg"].update(terms=[]), "no terms"),
    (lambda d: d["skip_synonyms"].update(coriander=["cilantro"]), "two skip groups"),
    (lambda d: d.pop("version"), "version"),
])
def test_validate_rejects_broken_lexicons(mutate, message):
    data = copy.deepcopy(_raw())
    mutate(data)
    errors = lx.validate(data)
    assert any(message in e for e in errors), errors


def test_load_lexicon_raises_on_an_invalid_file(tmp_path):
    p = tmp_path / "lex.json"
    p.write_text(json.dumps({"version": "1.0.0"}), encoding="utf-8")
    with pytest.raises(lx.LexiconError):
        lx.load_lexicon(p)


# ---------------------------------------------------------------- rows for raw.ingredient_lexicon

def test_rows_flatten_every_list(lex):
    rows = lx.rows(lex)
    expected = (sum(len(e.get(k, [])) for e in lex["rules"].values() for k in (*LISTS, "exceptions"))
                + sum(1 + len(s) for s in lex["skip_synonyms"].values()) + len(lex["numbing_terms"]))
    assert len(rows) == expected
    assert {r.kind for r in rows} == set(lx.ROW_KINDS)
    assert {r.version for r in rows} == {lex["version"]}
    assert len({(r.kind, r.key, r.term) for r in rows}) == len(rows)
    assert lx.Row(lex["version"], "hidden_form", "fish", "fish sauce", lex["source"]) in rows


def test_load_rejects_an_invalid_lexicon_before_touching_the_database(tmp_path, staging_fixtures):
    p = tmp_path / "lex.json"
    p.write_text("{}", encoding="utf-8")
    with pytest.raises(ld.LoadError, match="lexicon"):
        ld.load("postgresql://nobody@invalid.invalid:1/none", staging_fixtures, lexicon_path=p)


def test_load_fills_raw_ingredient_lexicon(test_db, staging_fixtures, lex):
    migrate(test_db)
    counts = ld.load(test_db, staging_fixtures)
    n = len(lx.rows(lex))
    assert counts["raw.ingredient_lexicon"] == n
    with psycopg.connect(test_db) as c:
        assert c.execute("select count(*), min(lexicon_version), max(lexicon_version) "
                         "from raw.ingredient_lexicon").fetchone() == (n, lex["version"], lex["version"])
        assert c.execute("select kind from raw.ingredient_lexicon where key = 'dairy' and term = 'ghee'"
                         ).fetchone() == ("hidden_form",)
    assert ld.load(test_db, staging_fixtures) == counts  # reload replaces, never appends


def test_raw_ingredient_lexicon_rejects_unknown_kind(test_db):
    migrate(test_db)
    with psycopg.connect(test_db) as c, pytest.raises(psycopg.errors.CheckViolation):
        c.execute("insert into raw.ingredient_lexicon (lexicon_version, kind, key, term, source) "
                  "values ('1.0.0', 'maybe', 'fish', 'tuna', 'test')")


# ---------------------------------------------------------------- AC-11-84 (#387, rewritten 2026-12-29)
#
# A gluten lexicon exception that contains a gluten evidence term must also be a seed exception. Lexicon matching
# rule 3 ignores a gluten term inside a gluten `exception`, and the gluten evidence of AC-11-80 also reads the
# lexicon's gluten exceptions, so an unlisted exception with an evidence term would hide a required gluten ingredient
# from AC-11-09 and AC-11-81. This file test reads the lexicon file and the `term`, `sauce_term` (#399) and
# `exception` rows of the seed file data/seed/dietary/wheat_evidence.csv (the file, not the table), before any
# database step; the dbt test
# `assert_gluten_lexicon_exception_no_wheat` does the same on the tables.

AC84_SEED = lx.REPO_ROOT / "data" / "seed" / "dietary" / "wheat_evidence.csv"


def _ac84_seed(path=AC84_SEED) -> dict[str, list[str]]:
    """The `term`, `sauce_term` and `exception` phrases of a wheat evidence seed file (`sauce_term` added for #399,
    AC-11-84 rewritten)."""
    import csv

    with open(path, newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    return {k: [r["phrase"] for r in rows if r["kind"] == k] for k in ("term", "sauce_term", "exception")}


def _ac84_offending(data: dict, seed: dict[str, list[str]] | None = None) -> list[str]:
    """The gluten exceptions of a lexicon (parsed JSON) that contain a seed `term` or `sauce_term` as whole words with
    the plural endings (matching rules 1 and 2) and are not, as the same exact text, a seed `exception` row."""
    seed = seed if seed is not None else _ac84_seed()
    listed = set(seed["exception"])
    words = list(seed["term"]) + list(seed.get("sauce_term", []))
    return sorted(exc for exc in data["rules"]["gluten"].get("exceptions", [])
                  if lx._found(norm(exc), words, []) and exc not in listed)


def _ac84_seed_copy(tmp_path, drop: tuple[str, str] | None = None, add: tuple[str, str] | None = None):
    """A copy of the seed file with one (kind, phrase) row removed and/or one added; returns its path."""
    import csv

    with AC84_SEED.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        header, rows = reader.fieldnames, list(reader)
    if drop:
        kept = [r for r in rows if (r["kind"], r["phrase"]) != drop]
        assert len(kept) == len(rows) - 1, f"{drop} is not a row of the seed file"
        rows = kept
    if add:
        rows.append({"kind": add[0], "phrase": add[1], "note": "synthetic"})
    out = tmp_path / "wheat_evidence.csv"
    with out.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=header)
        w.writeheader()
        w.writerows(rows)
    return out


def test_ac84_every_gluten_exception_with_an_evidence_term_is_a_seed_exception():
    """AC-11-84 [safety]: today's lexicon and seed pass: every gluten exception that contains an evidence term (the
    21 flour and couscous ones) is a seed `exception` row."""
    data = _raw()
    assert data["rules"]["gluten"].get("exceptions"), "the gluten rule has exceptions to check"
    assert _ac84_offending(data) == []


@pytest.mark.parametrize(("exception", "refused"), [
    ("wheat starch noodle", True),
    ("wheat free noodle", True),  # `wheat free` is a seed exception, but only the exact text counts
    ("puffed wheats", True),  # plural ending (matching rule 2)
    ("Wheat-Free Noodle", True),  # normalised before matching (rule 1)
    ("barley noodle", True),  # every seed term counts, not only `wheat`
    ("wheatgrass", False),  # `wheat` inside a longer word is not the word
    ("taro noodle", False),  # no evidence term
    # #399 (AC-11-84 rewritten): sauce terms count too; before #399 `soy noodle` was allowed
    ("soy noodle", True),
    ("soy glaze", True),
    ("soya sauce", True),
    ("Soy Glaze", True),  # normalised before matching (rule 1)
    ("soybean paste", False),  # the one word `soybean` is not the sauce term `soy`
    ("wheaten starch", True),  # AC-11-93: `wheaten` is a seed `term`, covered like every other term
])
def test_ac84_file_check_refuses_an_unlisted_evidence_exception_on_a_copy(exception, refused):
    """AC-11-84 Tests: on a copy of the lexicon file with one added gluten exception, the check refuses
    `wheat starch noodle` and `wheat free noodle` (not seed rows), `soy glaze`, `soya sauce` and `wheaten starch`
    (#399), and allows exceptions with no evidence term or sauce term (`soybean paste`)."""
    data = copy.deepcopy(_raw())
    excs = data["rules"]["gluten"].setdefault("exceptions", [])
    if exception not in excs:
        excs.append(exception)
    assert (_ac84_offending(data) == [exception]) is refused, _ac84_offending(data)


def test_ac84_file_check_allows_an_exception_listed_in_the_seed_copy(tmp_path):
    """AC-11-84: `wheat starch noodle` passes once it is a seed `exception` row of the same exact text."""
    data = copy.deepcopy(_raw())
    data["rules"]["gluten"]["exceptions"].append("wheat starch noodle")
    seed = _ac84_seed(_ac84_seed_copy(tmp_path, add=("exception", "wheat starch noodle")))
    assert _ac84_offending(data, seed) == []


def test_ac84_file_check_refuses_buckwheat_flour_removed_from_a_seed_copy(tmp_path):
    """AC-11-84 Tests [safety]: removing `buckwheat flour` from a copy of the seed file makes the check refuse
    exactly `buckwheat flour` (it contains the term `flour` and is a lexicon gluten exception)."""
    seed = _ac84_seed(_ac84_seed_copy(tmp_path, drop=("exception", "buckwheat flour")))
    assert _ac84_offending(_raw(), seed) == ["buckwheat flour"]


def test_ac84_file_check_refuses_soy_flour_removed_from_a_seed_copy(tmp_path):
    """AC-11-84 Tests (#399) [safety]: removing `soy flour` from a copy of the seed file makes the check refuse
    exactly `soy flour` (it then shields the sauce term `soy` without a seed row)."""
    seed = _ac84_seed(_ac84_seed_copy(tmp_path, drop=("exception", "soy flour")))
    assert _ac84_offending(_raw(), seed) == ["soy flour"]
    # the sauce term alone is enough: with `flour` taken out of the word list `soy flour` is still refused
    assert _ac84_offending(_raw(), {**seed, "term": [t for t in seed["term"] if t != "flour"]}) == ["soy flour"]


def test_ac84_word_list_includes_the_sauce_terms_of_the_seed():
    """AC-11-84 (#399): the check reads the seed's `sauce_term` rows (today `soy`, `soya`), not a fixed word."""
    seed = _ac84_seed()
    assert sorted(seed["sauce_term"]) == ["soy", "soya"]
    data = copy.deepcopy(_raw())
    data["rules"]["gluten"]["exceptions"].append("soy glaze")
    assert _ac84_offending(data) == ["soy glaze"]
    assert _ac84_offending(data, {**seed, "sauce_term": []}) == []


# ---------------------------------------------------------------- AC-11-93 (#399): `wheaten`


def test_wheaten_is_a_gluten_lexicon_term_and_version_is_1_3_0(lex):
    """AC-11-93: `wheaten` is a `terms` entry of the lexicon's `gluten` rule; AC-11-105 Where it applies 4 (#412):
    the version is 1.3.0 (was 1.2.0)."""
    assert "wheaten" in lex["rules"]["gluten"]["terms"]
    assert lex["version"] == "1.3.0"


@pytest.mark.parametrize("ingredient", ["wheaten corn flour", "wheaten cornflour", "Wheaten Corn Flour",
                                        "wheaten bread"])
def test_wheaten_items_match_gluten(lex, ingredient):
    """AC-11-93: the shared lexicon (AC-11-09 gate, AC-11-14, AC-11-15, recipe checker) sees `wheaten`, although
    `corn flour` is a gluten exception that hides `flour`."""
    assert "gluten" in lx.match_rules(ingredient, lex)


def test_corn_flour_alone_is_still_no_gluten_match(lex):
    """AC-11-93 Non-matches: `corn flour` alone stays inside its gluten exception."""
    assert "gluten" not in lx.match_rules("corn flour", lex)


def test_ac84_word_list_equals_the_wheat_seed_terms(tmp_path):
    """AC-11-84: the file check's word list is read from the seed file, not written in the test: it is the `term`
    rows of data/seed/dietary/wheat_evidence.csv (AC-11-80, including `flour` and `couscous`), and a term added to a
    seed copy is checked with no change to the test (an invented term `zorbgrain`)."""
    import csv

    with AC84_SEED.open(newline="", encoding="utf-8") as f:
        terms = sorted(r["phrase"] for r in csv.DictReader(f) if r["kind"] == "term")
    assert sorted(_ac84_seed()["term"]) == terms
    assert {"wheat", "flour", "couscous"} <= set(terms)
    data = copy.deepcopy(_raw())
    data["rules"]["gluten"]["exceptions"].append("zorbgrain free noodle")
    assert "zorbgrain free noodle" not in _ac84_offending(data)
    seed = _ac84_seed(_ac84_seed_copy(tmp_path, add=("term", "zorbgrain")))
    assert "zorbgrain free noodle" in _ac84_offending(data, seed)
