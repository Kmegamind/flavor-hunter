"""#431: Claude dietary labels for the relabel-era dishes: inputs, combined status and application
(AC-11-107, AC-11-109; AC-11-108 Table and AC-11-110 Block as the derivation reads them) [safety].

Contract these tests assume (named by the spec or proposed by the test writer, see .agent-handoff/431/tests.md):

- module `flavor_pipeline.label.claude` (the Claude path: no HTTP client import, no API key read) with the word lists
  of AC-11-109 as `SUBJECT_WORDS` (rule -> tuple), `ABSENCE_WORDS`, `SOURCE_WORDS`, `DOUBT_WORDS`, and `RULES` (13);
  `flavor_pipeline.label.dietary.RULE_DEFINITIONS` holds one definition per rule (13);
- command `python -m flavor_pipeline.label claude-inputs --external-dir <dir> --database-url <url>` writes
  `<dir>/claude_dietary_labels/inputs.json`, a JSON array with one object per row of
  `intermediate.int_dietary_label_inputs` plus `flavour_grammar`, `removed_by_rule` and `input_sha256`, which
  `claude-inputs` reads or computes itself (AC-11-107 Inputs and Input hash, rewritten 2026-12-31: the model carries
  no grammar and no hash); the hash is `flavor_pipeline.label.claude.input_sha256(grammar, note)`;
- dbt models `intermediate.int_dietary_label_inputs` and `intermediate.int_dietary_claude_labels`; the gated-label
  step of `int_dietary_derived` writes `source = claude_label`, `derived_from` = the `label_version`; publish copies
  them to `public.dish_dietary` (`status_source = claude_label`);
- raw tables `raw.dietary_claude_labels`, `raw.dietary_label_batch_approvals`, `raw.dietary_label_reviews` with the
  columns of AC-11-108 and AC-11-110 (rows written straight into them here, as the loader and gate would);
- error-severity dbt tests `assert_claude_label_input_current`, `assert_claude_label_batch_approved`,
  `assert_claude_label_prerequisites` (AC-11-107 Tests).

Throwaway `fh_test_*` databases and the synthetic scenario of claude_label_scenario.py (invented data only).
"""

from __future__ import annotations

import ast
import json
import re
import subprocess
import sys
from pathlib import Path

import claude_label_scenario as cs
import psycopg
import pytest

from flavor_pipeline.dbt import run_dbt

# one xdist worker per module (`--dist loadgroup`), so its module-scoped databases are built once
pytestmark = pytest.mark.xdist_group("claude_labels")
REPO = Path(__file__).resolve().parents[2]
LABEL_PKG = REPO / "pipeline" / "src" / "flavor_pipeline" / "label"
# AC-11-107 Inputs (rewritten 2026-12-31): the model's columns, and the fields claude-inputs adds to inputs.json
MODEL_COLUMNS = ("dish_id", "canonical_name", "variant_label", "version_note", "country_code", "region", "meal_role",
                 "hidden_ingredient_risks", "rules_to_label")
MODEL_NOT_NULL = ("dish_id", "canonical_name", "region", "meal_role", "rules_to_label")
NOT_IN_MODEL = ("flavour_grammar", "input_sha256")  # the grammar stays out of the model (AC-11-55 guard tests)
INPUT_FILE_KEYS = {*MODEL_COLUMNS, "flavour_grammar", "removed_by_rule", "input_sha256"}
DBT_TESTS = ("assert_claude_label_input_current", "assert_claude_label_batch_approved",
             "assert_claude_label_prerequisites")

# AC-11-109 Evidence check, written out from the criterion
SUBJECT_WORDS = {
    "vegetarian": {"meat", "fish", "seafood"},
    "vegan": {"animal", "meat", "dairy", "egg", "honey"},
    "halal": {"pork", "lard", "alcohol"},
    "pork_free": {"pork", "lard", "ham", "bacon"},
    "dairy_free": {"dairy", "milk", "butter", "cheese", "cream", "ghee"},
    "egg_free": {"egg"},
    "fish_free": {"fish", "seafood"},
    "shellfish_free": {"shellfish", "shrimp", "prawn", "crab", "seafood"},
    "tree_nut_free": {"nut", "tree nut"},
    "peanut_free": {"peanut"},
    "gluten_free": {"gluten", "wheat"},
    "soy_free": {"soy", "soya", "soybean"},
    "sesame_free": {"sesame"},
}
ABSENCE_WORDS = {"no", "without", "free of", "none", "not"}
SOURCE_WORDS = {"ingredient", "ingredient list", "preparation", "recipe", "sauce"}
DOUBT_WORDS = {"probably", "likely", "maybe", "may", "might", "possibly", "perhaps", "unclear", "unsure", "uncertain",
               "assume", "guess", "usually", "typically", "often", "sometimes", "depends", "varies", "could", "model",
               "ai", "llm", "confidence", "probability"}
SPEC_EXAMPLE = "ingredients list has no nut; no nut-based sauce in this dish's standard preparation"

C, NC, U = "compatible", "not_compatible", "unknown"

# ----------------------------------------------------------------------------- the label rows of the `labelled` db
A, B, PEND, E, F, G, H, VG, L, M, N, H2 = ("T-P010/ref", "T-P011/ref", cs.PENDING_PLAIN, "T-P012/ref", "T-P013/ref",
                                          "T-P014/ref", "T-P015/ref", "T-P016/ref", "T-P017/ref", "T-P018/ref",
                                          "T-P019/ref", "T-P001/ref")
APPROVED_V1 = ("tree_nut_free", "shellfish_free", "fish_free", "vegetarian", "pork_free", "halal", "vegan",
               "dairy_free", "egg_free")  # not approved: peanut_free, gluten_free, soy_free, sesame_free
STALE = "0" * 64

# (dish, rule, status_a, status_b, reason_a, reason_b) -> (combined_status, combined_why); AC-11-109
COMBINED: dict[tuple[str, str], tuple[str, str, str | None, str | None, str, str]] = {
    ("T-P020/ref", "gluten_free"): (C, C, None, None, C, "agreed"),
    ("T-P021/ref", "gluten_free"): (NC, NC, None, None, NC, "agreed"),
    ("T-P022/ref", "gluten_free"): (U, U, None, None, U, "doubt"),
    ("T-P023/ref", "gluten_free"): (U, C, None, None, U, "doubt"),
    ("T-P024/ref", "gluten_free"): (C, U, None, None, U, "doubt"),
    ("T-P025/ref", "gluten_free"): (U, NC, None, None, U, "doubt"),
    ("T-P026/ref", "gluten_free"): (NC, U, None, None, U, "doubt"),
    ("T-P027/ref", "gluten_free"): (C, NC, None, None, U, "disagree"),
    ("T-P028/ref", "gluten_free"): (NC, C, None, None, U, "disagree"),
    # evidence check (1) to (4) failing on one reason of a both-compatible row
    ("T-P029/ref", "gluten_free"): (C, C, "ingredient list has no grain in the standard preparation", None,
                                    U, "evidence_missing"),  # (1) no subject word
    ("T-P030/ref", "gluten_free"): (C, C, None, "the recipe and sauce use rice flour in place of wheat",
                                    U, "evidence_missing"),  # (2) no absence word
    ("T-P061/ref", "gluten_free"): (C, C, "there is no wheat and no gluten in this dish", None,
                                    U, "evidence_missing"),  # (3) no source word
    ("T-P062/ref", "gluten_free"): (C, C, None, "ingredient list has no wheat; the sauce is usually without gluten",
                                    U, "evidence_missing"),  # (4) doubt word
    ("T-P063/ref", "gluten_free"): (C, C, "ingredient list has no wheat, per an AI reading of the recipe", None,
                                    U, "evidence_missing"),  # (4) model word, upper case
    ("T-P064/ref", "gluten_free"): (C, C, "ingredient list has no wheat but the sauce may hold gluten", None,
                                    U, "evidence_missing"),  # (4) may
    # matching on whole words with plural s / es (lexicon matching rules 1 and 2)
    ("T-P065/ref", "soy_free"): (C, C, "ingredients list has no soybeans; no soy sauce in the recipe", None,
                                 C, "agreed"),
    ("T-P066/ref", "soy_free"): (C, C, "free of soy per the ingredient list and the recipe", None, C, "agreed"),
    ("T-P067/ref", "soy_free"): (C, C, "ingredient list has no soy and no mayonnaise in the preparation", None,
                                 C, "agreed"),  # "may" only inside a word
    ("T-P068/ref", "soy_free"): (C, C, "ingredient list has no soymilk in the preparation", None,
                                 U, "evidence_missing"),  # "soy" only inside a word
    ("T-P070/ref", "tree_nut_free"): (C, C, "ingredient list has no nutmeg in the preparation", None,
                                      U, "evidence_missing"),  # "nut" only inside a word
    ("T-P069/ref", "tree_nut_free"): (C, C, SPEC_EXAMPLE, SPEC_EXAMPLE, C, "agreed"),  # the criterion's example
}

# (dish, rule, status_a, status_b, version, stale input hash)
APPLICATION = [
    (A, "tree_nut_free", C, C, cs.V1, False),
    (A, "peanut_free", NC, NC, cs.V1, False),
    (A, "sesame_free", C, C, cs.V1, False),  # (d) batch not approved
    (A, "shellfish_free", C, C, cs.V1, False),
    (A, "fish_free", C, C, cs.V1, False),
    (A, "dairy_free", C, NC, cs.V1, False),  # passes disagree
    (B, "tree_nut_free", C, C, cs.V1, True),  # (b) stale input hash
    (PEND, "tree_nut_free", C, C, cs.V1, False),  # (a) pending dish
    (PEND, "peanut_free", NC, NC, cs.V1, False),  # (a) pending dish
    (cs.WALNUT, "tree_nut_free", C, C, cs.V1, False),  # (d) lexicon hit (optional walnut)
    (E, "fish_free", C, C, cs.V1, False),  # (e) fish without compatible shellfish
    (F, "vegetarian", C, C, cs.V1, False),  # (e) vegetarian without pork
    (F, "fish_free", C, C, cs.V1, False),
    (F, "shellfish_free", C, C, cs.V1, False),
    (G, "vegetarian", C, C, cs.V1, False),  # (e) holds: shellfish -> fish -> vegetarian, pork
    (G, "fish_free", C, C, cs.V1, False),
    (G, "pork_free", C, C, cs.V1, False),
    (G, "shellfish_free", C, C, cs.V1, False),
    (H, "halal", C, C, cs.V1, False),  # (e) halal with pork not_compatible
    (H, "pork_free", NC, NC, cs.V1, False),
    (H2, "halal", C, C, cs.V1, False),  # (e) holds: pork before halal
    (H2, "pork_free", C, C, cs.V1, False),
    (VG, "vegan", C, C, cs.V1, False),  # (e) vegan without egg
    (VG, "vegetarian", C, C, cs.V1, False),
    (VG, "dairy_free", C, C, cs.V1, False),
    (VG, "fish_free", C, C, cs.V1, False),
    (VG, "pork_free", C, C, cs.V1, False),
    (VG, "shellfish_free", C, C, cs.V1, False),
    (cs.FISH_BALLS, "fish_free", C, C, cs.V1, False),  # (c) already not_compatible from ingredient evidence
    (L, "egg_free", C, C, cs.V1, False),  # AC-11-110 Block: a recorded `wrong` on the egg_free batch
    (M, "egg_free", NC, NC, cs.V1, False),  # Block: its not_compatible rows still apply
    (N, "tree_nut_free", C, C, cs.V2, False),  # another label_version, approved on its own
]
EXPECTED_COMPATIBLE = {
    (A, "tree_nut_free"), (A, "shellfish_free"), (A, "fish_free"),
    (F, "fish_free"), (F, "shellfish_free"),
    (G, "vegetarian"), (G, "fish_free"), (G, "pork_free"), (G, "shellfish_free"),
    (H2, "halal"), (H2, "pork_free"),
    (VG, "vegetarian"), (VG, "dairy_free"), (VG, "fish_free"), (VG, "pork_free"), (VG, "shellfish_free"),
    (N, "tree_nut_free"), ("T-P069/ref", "tree_nut_free"),
}
EXPECTED_NOT_COMPATIBLE = {(A, "peanut_free"), (H, "pork_free"), (M, "egg_free"), ("T-P021/ref", "gluten_free")}
VERSION_OF = {(d, r): v for d, r, _, _, v, _ in APPLICATION}


def _claude():
    try:
        from flavor_pipeline.label import claude
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.label.claude (the #431 Claude label path) does not exist yet: {e}")
    return claude


def _label_rows(sha: dict[str, str]) -> list[dict]:
    out = []
    for (dish, rule), (a, b, ra, rb, _, _) in COMBINED.items():
        out.append(cs.label(dish, rule, a, b, sha=sha, reason_a=ra, reason_b=rb))
    for dish, rule, a, b, version, stale in APPLICATION:
        out.append(cs.label(dish, rule, a, b, sha=sha, version=version, input_sha256=STALE if stale else None))
    return out


# ------------------------------------------------------------------------------------------------ fixtures


@pytest.fixture(scope="module")
def base(tmp_path_factory):
    admin = cs.admin_or_skip()
    name, url, info = cs.build_base(admin, tmp_path_factory.mktemp("cl_base"), "clbase", snapshot_inputs=True)
    try:
        yield {"admin": admin, "name": name, "url": url, **info}
    finally:
        cs.drop_db(admin, name)


def _clone(base, suffix):
    return cs.new_db(base["admin"], suffix, template=base["name"])


@pytest.fixture(scope="module")
def labelled(base):
    """A copy of the base with every label row above, the V1 and V2 batch approvals and one `wrong` verdict on the V1
    egg_free batch, rebuilt and published."""
    for t in ("raw.dietary_claude_labels", "raw.dietary_label_batch_approvals", "raw.dietary_label_reviews"):
        assert cs.table_exists(base["url"], t), f"{t} (AC-11-108 Migration) does not exist yet"
    name, url = _clone(base, "cllab")
    try:
        sha = cs.expected_input_sha(url)
        labels = _label_rows(sha)
        cs.insert_labels(url, labels)
        # each approval with the `ok` review rows behind it (an approval with no review rows approves nothing)
        cs.insert_approvals(url, cs.V1, APPROVED_V1, labels=labels)
        cs.insert_approvals(url, cs.V2, ("tree_nut_free",), review_id="d" * 64, labels=labels)
        egg_l = next(r for r in labels if (r["dish_id"], r["rule"]) == (L, "egg_free"))
        cs.insert_review(url, egg_l, "wrong")
        cs.rebuild_and_publish(url)
        yield {"name": name, "url": url, "labels": labels, "derived": cs.derived(url),
               "published": cs.published(url)}
    finally:
        cs.drop_db(base["admin"], name)


def _inputs_model(url: str) -> dict[str, dict]:
    assert cs.table_exists(url, "intermediate.int_dietary_label_inputs"), \
        "intermediate.int_dietary_label_inputs (AC-11-107 Inputs) does not exist yet"
    with psycopg.connect(url) as c:
        cur = c.execute("select * from intermediate.int_dietary_label_inputs")
        cols = [d.name for d in cur.description]
        out = [dict(zip(cols, x, strict=True)) for x in cur.fetchall()]
    return {r["dish_id"]: r for r in out}


def label_cli(*args: str) -> subprocess.CompletedProcess:
    """`python -m flavor_pipeline.label <args>` in this interpreter's environment."""
    return subprocess.run([sys.executable, "-m", "flavor_pipeline.label", *args], cwd=REPO, capture_output=True,
                          text=True, check=False)


def _write_inputs(url: str, ext: Path) -> list[dict]:
    claude = _claude()
    r = label_cli("claude-inputs", "--external-dir", str(ext), "--database-url", url)
    assert r.returncode == 0, f"claude-inputs exited {r.returncode}: {r.stderr[-2000:]}"
    path = ext / claude.LABEL_DIR / "inputs.json"
    assert path.exists(), f"claude-inputs wrote no {path}"
    doc = json.loads(path.read_text(encoding="utf-8"))
    assert isinstance(doc, list), "inputs.json is a JSON array of dish objects"
    return doc


@pytest.fixture(scope="module")
def inputs_file(base, tmp_path_factory):
    return _write_inputs(base["url"], tmp_path_factory.mktemp("cl_ext") / "external")


# ------------------------------------------------------------------------------------------------ no database


def test_label_dir_and_file_names():
    """AC-11-107 Inputs, AC-11-108 Files: the delivery folder is `claude_dietary_labels`."""
    claude = _claude()
    assert claude.LABEL_DIR == "claude_dietary_labels"
    assert claude.SOURCE == "claude_label"
    assert tuple(claude.RULES) == cs.RULES


def test_inputs_and_delivery_folder_is_git_ignored():
    """AC-11-107 Inputs: inputs.json is written to the git-ignored data/external/claude_dietary_labels/, never into
    git."""
    for name in ("inputs.json", "labels.csv", "manifest.json", "spot_check_claude_labels.csv"):
        r = subprocess.run(["git", "check-ignore", "-q", f"data/external/claude_dietary_labels/{name}"], cwd=REPO,
                           check=False)
        assert r.returncode == 0, f"data/external/claude_dietary_labels/{name} is not git-ignored"


def test_rule_definitions_cover_all_13_rules():
    """AC-11-107 Who labels: one written definition per rule in RULE_DEFINITIONS; the fish rule keeps its legacy
    meaning (no fish and no shellfish, 07 AC-07-09); halal per Open question 10 (no meat or poultry at all, no pork,
    lard or alcohol)."""
    from flavor_pipeline.label import dietary

    defs = dietary.RULE_DEFINITIONS
    assert set(defs) == set(cs.RULES)
    assert all(isinstance(v, str) and len(v.strip()) > 20 for v in defs.values())
    fish = defs["fish_free"].lower()
    assert "fish" in fish and "shellfish" in fish
    halal = defs["halal"].lower()
    for word in ("meat", "poultry", "pork", "lard", "alcohol"):
        assert word in halal, f"halal definition does not name {word!r} (Open question 10)"


def test_word_lists_equal_the_criterion():
    """AC-11-109 Evidence check: the word lists live once in the label module and equal the criterion."""
    claude = _claude()
    assert {k: set(v) for k, v in claude.SUBJECT_WORDS.items()} == SUBJECT_WORDS
    assert set(claude.ABSENCE_WORDS) == ABSENCE_WORDS
    assert set(claude.SOURCE_WORDS) == SOURCE_WORDS
    assert set(claude.DOUBT_WORDS) == DOUBT_WORDS


def _claude_modules() -> list[Path]:
    files = sorted(p for p in LABEL_PKG.rglob("*.py") if "claude" in p.relative_to(LABEL_PKG).as_posix())
    assert files, "no module of the Claude path under flavor_pipeline/label/"
    return files


HTTP_MODULES = ("requests", "httpx", "urllib", "http", "aiohttp", "openai", "anthropic", "flavor_pipeline.fetch.http",
                "flavor_pipeline.native_draft")


def test_claude_path_imports_no_http_client_and_reads_no_api_key():
    """AC-11-107 Who labels / Tests: no module of the Claude path imports an HTTP client or reads DEEPSEEK_API_KEY or
    ANTHROPIC_API_KEY (no model API call, no spend)."""
    for path in _claude_modules():
        text = path.read_text(encoding="utf-8")
        assert "DEEPSEEK_API_KEY" not in text and "ANTHROPIC_API_KEY" not in text and "API_KEY_VAR" not in text, path
        for node in ast.walk(ast.parse(text)):
            names = []
            if isinstance(node, ast.Import):
                names = [a.name for a in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module:
                names = [node.module] + [f"{node.module}.{a.name}" for a in node.names]
            for n in names:
                assert not any(n == m or n.startswith(m + ".") for m in HTTP_MODULES), f"{path.name} imports {n}"
                assert not n.endswith(".deepseek"), f"{path.name} imports {n}"


def test_importing_the_claude_path_loads_no_model_client():
    """AC-11-107: importing the Claude label module loads no model SDK or third-party HTTP client."""
    code = ("import sys, flavor_pipeline.label.claude; "
            "bad = [m for m in ('openai', 'anthropic', 'requests', 'httpx', 'aiohttp') if m in sys.modules]; "
            "print(bad); sys.exit(1 if bad else 0)")
    r = subprocess.run([sys.executable, "-c", code], cwd=REPO, capture_output=True, text=True, check=False)
    assert r.returncode == 0, r.stdout + r.stderr


# ------------------------------------------------------------------------------------------------ inputs


def test_scenario_guards(base):
    """The scenario holds what the tests below need: plain switched dishes with all 13 statuses unknown and no
    lexicon hit, the walnut dish with a tree-nut hit, the fish-ball dish not_compatible for fish_free."""
    d = cs.derived(base["url"])
    hits = {(x, r) for x, r in cs.rows(base["url"], "select dish_id, rule from intermediate.int_dietary_derived "
                                                    "where has_any_lexicon_hit")}
    for dish in (A, B, E, F, G, H, VG, L, M, N, H2):
        assert all(d[(dish, r)][0] == U for r in cs.RULES), dish
        assert not any((dish, r) in hits for r in cs.RULES), dish
    assert (cs.WALNUT, "tree_nut_free") in hits and d[(cs.WALNUT, "tree_nut_free")][0] == U
    assert d[(cs.FISH_BALLS, "fish_free")][:2] == (NC, "ingredients")
    src = dict(cs.rows(base["url"], "select dish_id, source from public.dishes"))
    assert src[PEND] == "relabel_pending" and src[cs.GLASS] == "relabel_pending" and src[A] == "catalog"


def test_inputs_model_has_one_row_per_dish_in_scope(base):
    """AC-11-107 Scope, Inputs: one row per relabel-era dish (pending or switched) with a pair still `unknown`, none
    for a legacy catalog dish."""
    model = _inputs_model(base["url"])
    expected = cs.unknown_rules(base["url"])
    assert set(model) == set(expected)
    legacy = {r[0] for r in cs.rows(base["url"], "select dish_id from raw.catalog_dishes")}
    assert not set(model) & legacy
    assert PEND in model and A in model and cs.GLASS in model
    n = cs.rows(base["url"], "select count(*), count(distinct dish_id) from intermediate.int_dietary_label_inputs")[0]
    assert n[0] == n[1], "one row per dish"


def test_inputs_model_columns_and_non_null(base):
    """AC-11-107 Inputs (rewritten 2026-12-31, spec rule 4): the model has the named columns and no grammar or hash
    column; allowed null rate 0 for dish_id, canonical_name, region, meal_role and rules_to_label (non-empty)."""
    model = _inputs_model(base["url"])
    cols = set(next(iter(model.values())))
    assert set(MODEL_COLUMNS) <= cols, f"missing columns: {set(MODEL_COLUMNS) - cols}"
    assert not cols & set(NOT_IN_MODEL), f"the model carries {sorted(cols & set(NOT_IN_MODEL))}"
    for d, r in model.items():
        for col in MODEL_NOT_NULL:
            assert r[col] is not None and r[col] != "", (d, col)
        assert len(r["rules_to_label"]) > 0, d


def test_inputs_file_grammar_and_hash_are_never_null(inputs_file):
    """AC-11-107 Inputs (rewritten 2026-12-31): allowed null rate 0 for flavour_grammar and input_sha256 in
    inputs.json."""
    for r in inputs_file:
        assert isinstance(r["flavour_grammar"], dict) and r["flavour_grammar"], r["dish_id"]
        assert isinstance(r["input_sha256"], str) and re.fullmatch(r"[0-9a-f]{64}", r["input_sha256"]), r["dish_id"]


def test_inputs_rules_to_label_equal_the_unknown_rules(base):
    """AC-11-107 Scope: rules_to_label = the rule ids of the dish's pairs still `unknown` in this build, sorted."""
    model = _inputs_model(base["url"])
    expected = cs.unknown_rules(base["url"])
    for d, r in model.items():
        assert list(r["rules_to_label"]) == expected[d], d
    assert "fish_free" not in model[cs.FISH_BALLS]["rules_to_label"]


def test_inputs_grammar_is_the_one_the_derivation_reads(base, inputs_file):
    """AC-11-107 Inputs (rewritten 2026-12-31): inputs.json's flavour_grammar is int_composition_draft's
    flavour_grammar_draft for a pending dish and dim_dish.flavour_grammar for a switched dish, never the delivered
    relabel grammar (flavour_grammar_relabel) where the two differ."""
    drafts = dict(cs.rows(base["url"], "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft"))
    dims = {d: (src, g, rl) for d, src, g, rl in cs.rows(
        base["url"], "select dish_id, source, flavour_grammar, flavour_grammar_relabel from public.dishes")}
    catalog = dict(cs.rows(base["url"], "select dish_id, flavour_grammar from marts.dim_dish"))
    differs = 0
    for r in inputs_file:
        d = r["dish_id"]
        src, _, relabel = dims[d]
        expected = drafts[d] if src == "relabel_pending" else catalog[d]
        assert r["flavour_grammar"] == expected, d
        if relabel is not None and relabel != expected:
            differs += 1
            assert r["flavour_grammar"] != relabel, d
    assert {r["dish_id"] for r in inputs_file} >= {PEND, A}
    assert differs > 0, "the scenario needs a dish whose draft differs from its delivered relabel grammar"


def test_input_sha256_follows_the_formula(base, inputs_file):
    """AC-11-107 Input hash: sha256 of jsonb_build_object('flavour_grammar', grammar, 'hidden_ingredient_risks',
    coalesce(note, ''))::text, on the grammar and note written to inputs.json."""
    expected = cs.expected_input_sha(base["url"])
    assert {r["dish_id"]: r["input_sha256"] for r in inputs_file} == {r["dish_id"]: expected[r["dish_id"]]
                                                                      for r in inputs_file}


def test_python_input_sha256_agrees_with_the_sql_formula(base, inputs_file):
    """AC-11-107 Input hash (rewritten 2026-12-31): one Python function, `claude.input_sha256(grammar, note)`, computed
    from exactly the grammar and note written to inputs.json, equals the SQL formula on every in-scope dish."""
    claude = _claude()
    expected = cs.expected_input_sha(base["url"])
    assert inputs_file
    for r in inputs_file:
        got = claude.input_sha256(r["flavour_grammar"], r["hidden_ingredient_risks"])
        assert got == expected[r["dish_id"]] == r["input_sha256"], r["dish_id"]
    assert claude.input_sha256({"base": []}, None) == claude.input_sha256({"base": []}, "")


def test_input_sha256_is_unchanged_by_the_switch(base, inputs_file):
    """AC-11-107 Input hash: a dish switched with an unchanged draft and note keeps the same input_sha256 (inputs.json
    written before and after the switch)."""
    assert base["pre_inputs"] is not None, "claude-inputs failed before the switch"
    post = {r["dish_id"]: r["input_sha256"] for r in inputs_file}
    for d in cs.SWITCHED:
        if d in post and d in base["pre_inputs"]:
            assert post[d] == base["pre_inputs"][d], d
    assert A in base["pre_inputs"] and A in post


def _rebuild_drafts(url: str) -> None:
    """A full build and publish: rebuilding stg_catalog__dishes drops its dependent views, which only a full build
    restores for the marts downstream."""
    cs.rebuild_and_publish(url)


def _edit_relabel_grammar(url: str, dish_id: str) -> None:
    g = cs.rows(url, "select flavour_grammar from raw.relabel_dishes where dish_id = %s", (dish_id,))[0][0]
    g["accent"] = [*g.get("accent", []), {"ingredient": "pickled radish", "prominence": 0.2, "drives": ["sour"]}]
    cs.execute(url, "update raw.relabel_dishes set flavour_grammar = %s::jsonb where dish_id = %s",
               (json.dumps(g), dish_id))


def test_input_sha256_changes_when_the_grammar_changes(base, inputs_file, tmp_path):
    """AC-11-107 Input hash, (b): a changed draft grammar changes input_sha256 (pending dish, raw grammar edited)."""
    before = {r["dish_id"]: r["input_sha256"] for r in inputs_file}[PEND]
    name, url = _clone(base, "clgram")
    try:
        _edit_relabel_grammar(url, PEND)
        _rebuild_drafts(url)
        after = {r["dish_id"]: r["input_sha256"] for r in _write_inputs(url, tmp_path / "external")}[PEND]
        assert after != before
        assert after == cs.expected_input_sha(url)[PEND]
    finally:
        cs.drop_db(base["admin"], name)


def test_inputs_file_holds_the_model_rows_and_dish_facts_only(base, inputs_file):
    """AC-11-107 Inputs, Who labels: inputs.json has one object per model row with exactly the named fields (dish
    facts only: no user id, email, name or typed text)."""
    model = _inputs_model(base["url"])
    by_id = {r["dish_id"]: r for r in inputs_file}
    assert len(by_id) == len(inputs_file)
    assert set(by_id) == set(model)
    for d, r in by_id.items():
        assert set(r) == INPUT_FILE_KEYS, f"{d}: keys {sorted(r)}"
        assert list(r["rules_to_label"]) == list(model[d]["rules_to_label"])
        for col in ("canonical_name", "region", "meal_role"):
            assert r[col] == model[d][col], (d, col)


def test_inputs_file_removed_by_rule(base, inputs_file):
    """AC-11-107 Inputs (added 2026-12-30): removed_by_rule holds the composition sheet's removed_by_rule text
    (AC-11-56, AC-11-76) and is null when nothing was removed; it is not part of input_sha256."""
    from flavor_pipeline import composition_draft as cd

    by_id = {r["dish_id"]: r for r in inputs_file}
    with psycopg.connect(base["url"]) as c:
        removed = cd.state_from_connection(c).removed
    assert by_id[cs.GLASS]["removed_by_rule"] == cs.GLASS_REMOVED == removed[cs.GLASS]
    assert by_id[PEND]["removed_by_rule"] is None
    assert by_id[A]["removed_by_rule"] is None
    assert by_id[cs.GLASS]["input_sha256"] == cs.expected_input_sha(base["url"])[cs.GLASS]


def test_inputs_file_removed_by_rule_of_a_switched_dish(base, inputs_file):
    """AC-11-107 Inputs (correctness review round 1, finding 5): removed_by_rule is the removal text for every dish in
    scope, switched ones included, so the labeller never brings a removed item back as evidence: the switched
    kelp-noodle dish carries `wheat (exception "kelp noodle" of item rule "noodle")`."""
    by_id = {r["dish_id"]: r for r in inputs_file}
    src = dict(cs.rows(base["url"], "select dish_id, source from public.dishes"))
    assert src[cs.KELP] == "catalog"
    assert cs.KELP in by_id
    assert by_id[cs.KELP]["removed_by_rule"] == cs.KELP_REMOVED


@pytest.mark.parametrize("relation", ["intermediate.int_composition_draft",
                                      "intermediate.int_composition_draft_delivered"])
def test_claude_inputs_fails_when_a_composition_model_is_missing(base, tmp_path, relation):
    """AC-11-107 Inputs, spec rule 4 (correctness review round 1, finding 5): removed_by_rule comes from the
    composition models; when one is missing, claude-inputs stops with a clear error (non-zero exit, the missing
    relation or removed_by_rule named) and writes no inputs.json, instead of writing null removals."""
    claude = _claude()
    name, url = _clone(base, "clnocomp")
    try:
        kind = cs.rows(url, "select relkind from pg_class where oid = to_regclass(%s)", (relation,))[0][0]
        cs.execute(url, f"drop {'view' if kind == 'v' else 'table'} {relation} cascade")
        assert cs.table_exists(url, "intermediate.int_dietary_label_inputs"), "the inputs model itself must stay"
        ext = tmp_path / "external"
        r = label_cli("claude-inputs", "--external-dir", str(ext), "--database-url", url)
        assert r.returncode != 0, f"claude-inputs exited 0 without {relation}"
        assert re.search(rf"{re.escape(relation.split('.')[1])}|removed_by_rule", r.stderr + r.stdout), r.stderr[-800:]
        assert "Traceback" not in r.stderr, "a clear error, not a traceback"
        assert not (ext / claude.LABEL_DIR / "inputs.json").exists()
    finally:
        cs.drop_db(base["admin"], name)


def test_inputs_are_unchanged_by_applied_labels(base, labelled, inputs_file, tmp_path):
    """AC-11-107 Scope: the pairs in scope are those `unknown` after the catalog label, ingredient evidence and
    definitions, so an applied label does not take its pair out of rules_to_label (a later re-delivery still
    covers it), and the input hashes stay the same."""
    pre = _inputs_model(base["url"])
    post = _inputs_model(labelled["url"])
    assert {d: list(r["rules_to_label"]) for d, r in post.items()} == \
        {d: list(r["rules_to_label"]) for d, r in pre.items()}
    again = _write_inputs(labelled["url"], tmp_path / "external")
    assert {r["dish_id"]: (r["rules_to_label"], r["input_sha256"]) for r in again} == \
        {r["dish_id"]: (r["rules_to_label"], r["input_sha256"]) for r in inputs_file}


def _delivery(dest: Path, inputs_path: Path, dish_ids, version: str = cs.V1) -> tuple[Path, Path, Path]:
    """A delivery for `dish_ids` only: their entries of the inputs.json at `inputs_path` written as the delivery's own
    inputs.json, and labels.csv + manifest.json with every pair of their rules_to_label (both passes compatible,
    reasons that pass the evidence check). Returns (labels, manifest, inputs)."""
    import csv
    import hashlib

    doc = [r for r in json.loads(inputs_path.read_text(encoding="utf-8")) if r["dish_id"] in dish_ids]
    assert {r["dish_id"] for r in doc} == set(dish_ids)
    cols = ["dish_id", "rule", "status_a", "reason_a", "status_b", "reason_b", "input_sha256", "label_version"]
    rows = []
    for x in doc:
        for rule in x["rules_to_label"]:
            r = cs.label(x["dish_id"], rule, sha={x["dish_id"]: x["input_sha256"]}, version=version)
            rows.append({c: r[c] for c in cols})
    dest.mkdir(parents=True, exist_ok=True)
    lab, man, inp = dest / "labels.csv", dest / "manifest.json", dest / "inputs.json"
    inp.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    with lab.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols, lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
    sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()  # noqa: E731
    man.write_text(json.dumps({"label_version": version, "labels_sha256": sha(lab), "row_count": len(rows),
                               "inputs_sha256": sha(inp), "pass_a": "session-a", "pass_b": "session-b"}),
                   encoding="utf-8")
    return lab, man, inp


def _load_cli(url: str, lab: Path, man: Path, inp: Path) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-m", "flavor_pipeline.cli", "load-claude-labels", "--labels", str(lab),
                           "--manifest", str(man), "--inputs", str(inp), "--database-url", url], cwd=REPO,
                          capture_output=True, text=True, check=False)


def test_a_grammar_changed_after_inputs_json_voids_the_label(base, tmp_path):
    """AC-11-107 Input hash (rewritten 2026-12-31) [safety]: inputs.json is written, labels for switched dish A and a
    second dish are loaded, A's batch approved and applied; then A's grammar changes in the database. Loading the
    same delivery again refuses A's rows (the loader recomputes the hash with the current grammar), and the next
    build applies no label for A, while the unchanged dish keeps its label."""
    other = cs.CHINA[-1]
    name, url = _clone(base, "clvoid")
    try:
        ext = tmp_path / "external"
        _write_inputs(url, ext)
        lab, man, inp = _delivery(tmp_path / "delivery", ext / "claude_dietary_labels" / "inputs.json", (A, other))
        r = _load_cli(url, lab, man, inp)
        assert r.returncode == 0, r.stderr[-1500:]
        stored = [dict(zip(("dish_id", "rule", "status_a", "status_b", "label_version", "label_sha256"), x,
                           strict=True)) for x in cs.rows(
            url, "select dish_id, rule, status_a, status_b, label_version, label_sha256 "
                 "from raw.dietary_claude_labels")]
        cs.insert_approvals(url, cs.V1, ("tree_nut_free",), labels=stored)
        cs.rebuild_and_publish(url)
        assert cs.derived(url)[(A, "tree_nut_free")][:2] == (C, "claude_label"), "setup: A's label applies"
        # A's draft changes after inputs.json was written
        _edit_relabel_grammar(url, A)
        _rebuild_drafts(url)
        r = _load_cli(url, lab, man, inp)
        if r.returncode == 0:  # the loader may drop the void rows and load the rest
            assert re.search(r"void|input_sha256|changed", r.stdout + r.stderr, re.I), r.stdout[-1500:]
        else:
            assert re.search(rf"{re.escape(A)}|input_sha256", r.stderr, re.I), r.stderr[-1500:]
        cs.rebuild_and_publish(url)
        d = cs.derived(url)
        assert not any(k[0] == A and v[1] == "claude_label" for k, v in d.items())
        assert not any(k[0] == A and v[0] in cs.SHOWN for k, v in cs.published(url).items())
        assert d[(other, "tree_nut_free")][:2] == (C, "claude_label")
    finally:
        cs.drop_db(base["admin"], name)


@pytest.mark.parametrize("which", ["pending", "switched"])
def test_claude_inputs_fails_when_a_dish_in_scope_has_no_grammar(base, tmp_path, which):
    """AC-11-107 Inputs (rewritten 2026-12-31): flavour_grammar has an allowed null rate of 0: when a dish in scope
    has no grammar (no draft row for a pending dish, a null catalog grammar for a switched dish), claude-inputs exits
    non-zero, names the dish or flavour_grammar, and writes no inputs.json."""
    claude = _claude()
    name, url = _clone(base, "clnogram")
    try:
        if which == "pending":
            dish = PEND
            cs.execute(url, "delete from intermediate.int_composition_draft where dish_id = %s", (dish,))
        else:
            dish = A
            for rel in ("marts.dim_dish", "public.dishes"):
                cs.execute(url, f"alter table {rel} alter column flavour_grammar drop not null")
                cs.execute(url, f"update {rel} set flavour_grammar = null where dish_id = %s", (dish,))
        assert dish in _inputs_model(url), "the dish stays in scope"
        ext = tmp_path / "external"
        r = label_cli("claude-inputs", "--external-dir", str(ext), "--database-url", url)
        assert r.returncode != 0, f"claude-inputs exited 0 with no grammar for {dish}"
        assert re.search(rf"{re.escape(dish)}|flavour_grammar|grammar", r.stderr + r.stdout), r.stderr[-800:]
        assert "Traceback" not in r.stderr, "a clear error, not a traceback"
        assert not (ext / claude.LABEL_DIR / "inputs.json").exists()
    finally:
        cs.drop_db(base["admin"], name)


# ------------------------------------------------------------------------------------------------ combined status


def _combined(url: str) -> dict[tuple[str, str], tuple[str, str]]:
    assert cs.table_exists(url, "intermediate.int_dietary_claude_labels"), \
        "intermediate.int_dietary_claude_labels (AC-11-109) does not exist yet"
    return {(d, r): (s, w) for d, r, s, w in cs.rows(
        url, "select dish_id, rule, combined_status::text, combined_why from intermediate.int_dietary_claude_labels")}


def test_combined_status_for_every_status_pair(labelled):
    """AC-11-109 Combined status: both compatible + both reasons pass -> compatible (agreed); both not_compatible ->
    not_compatible (agreed); either unknown -> unknown (doubt); otherwise differing -> unknown (disagree)."""
    got = _combined(labelled["url"])
    for key, (*_, status, why) in COMBINED.items():
        if why in ("agreed", "doubt", "disagree"):
            assert got[key] == (status, why), key


def test_evidence_check_failures_give_evidence_missing(labelled):
    """AC-11-109 Evidence check: a both-compatible row whose reason misses (1) a subject word, (2) an absence word or
    (3) a source word, or holds a doubt or model word (4), becomes unknown (evidence_missing); whole words with plural
    s / es only; the criterion's example passes."""
    got = _combined(labelled["url"])
    for key, (*_, status, why) in COMBINED.items():
        assert got[key] == (status, why), (key, COMBINED[key][2] or COMBINED[key][3])


def test_combined_model_has_one_row_per_stored_row_and_no_nulls(labelled):
    """AC-11-109: one row per stored row; allowed null rate 0 for combined_status and combined_why."""
    got = cs.rows(labelled["url"], "select count(*), count(combined_status), count(combined_why) "
                                   "from intermediate.int_dietary_claude_labels")[0]
    stored = cs.rows(labelled["url"], "select count(*) from raw.dietary_claude_labels")[0][0]
    assert got == (stored, stored, stored)
    assert stored == len(labelled["labels"])


# ------------------------------------------------------------------------------------------------ application


def test_a_label_applies_when_a_to_f_hold(labelled):
    """AC-11-107 Application: with (a) to (f) holding, the label applies with source claude_label and derived_from =
    its label_version."""
    d = labelled["derived"]
    for key in EXPECTED_COMPATIBLE:
        version = VERSION_OF.get(key, cs.V1)
        assert d[key] == (C, "claude_label", version), key
    for key in EXPECTED_NOT_COMPATIBLE:
        assert d[key] == (NC, "claude_label", cs.V1), key


def test_published_rows_carry_status_source_claude_label(labelled):
    """AC-11-107 Removal: public.dish_dietary holds applied rows with status_source = claude_label and derived_from =
    the label_version (the migration of AC-11-108 adds the value)."""
    p = labelled["published"]
    for key in EXPECTED_COMPATIBLE:
        assert p[key] == (C, "claude_label", VERSION_OF.get(key, cs.V1)), key
    for key in EXPECTED_NOT_COMPATIBLE:
        assert p[key] == (NC, "claude_label", cs.V1), key
    applied = {k for k, v in p.items() if v[1] == "claude_label"}
    assert applied == EXPECTED_COMPATIBLE | EXPECTED_NOT_COMPATIBLE


def test_a_pending_dish_never_gets_a_label(base, labelled):
    """AC-11-107 (a), Pending dishes: a relabel_pending dish's labels apply nowhere; its draft statuses and
    draft_sha256 are unchanged by its label rows, and it stays relabel_pending."""
    d = labelled["derived"]
    for rule in ("tree_nut_free", "peanut_free"):
        assert d[(PEND, rule)][1] != "claude_label"
        assert d[(PEND, rule)][0] == U
    q_draft = "select rule, status::text, source from intermediate.int_dietary_derived_draft where dish_id = %s"
    q_sha = "select draft_sha256 from intermediate.int_composition_draft where dish_id = %s"
    assert sorted(cs.rows(labelled["url"], q_draft, (PEND,))) == sorted(cs.rows(base["url"], q_draft, (PEND,)))
    assert cs.rows(labelled["url"], q_sha, (PEND,)) == cs.rows(base["url"], q_sha, (PEND,))
    assert dict(cs.rows(labelled["url"], "select dish_id, source from public.dishes"))[PEND] == "relabel_pending"
    assert not any(k[0] == PEND for k, v in labelled["published"].items() if v[1] == "claude_label")


def test_a_stale_input_hash_voids_the_label(labelled):
    """AC-11-107 (b): a row whose input_sha256 differs from the dish's current one does not apply."""
    assert labelled["derived"][(B, "tree_nut_free")][:2] == (U, "label")


def test_a_status_decided_before_the_label_is_kept(labelled):
    """AC-11-107 (c): a pair no longer `unknown` (fish balls: ingredient evidence) keeps its status."""
    assert labelled["derived"][(cs.FISH_BALLS, "fish_free")][:2] == (NC, "ingredients")


def test_an_unapproved_batch_or_a_lexicon_hit_keeps_compatible_out(labelled):
    """AC-11-107 (d): a compatible applies only with its rule batch approved (sesame_free is not) and no lexicon hit
    at all (the optional walnut item)."""
    d = labelled["derived"]
    assert d[(A, "sesame_free")][:2] == (U, "label")
    assert d[(cs.WALNUT, "tree_nut_free")][:2] == (U, "label")
    assert d[("T-P020/ref", "gluten_free")][:2] == (U, "label")  # combined compatible, gluten batch not approved


def test_a_disagreement_never_applies(labelled):
    """AC-11-109: passes that differ give unknown, which never applies, even with the batch approved."""
    assert labelled["derived"][(A, "dairy_free")][:2] == (U, "label")


def test_prerequisites_are_checked_in_dependency_order(labelled):
    """AC-11-107 (e), AC-11-09, 07 AC-07-09: fish needs compatible shellfish; vegetarian needs fish, pork and
    shellfish; vegan needs vegetarian, dairy, fish, pork, shellfish and egg; halal needs pork."""
    d = labelled["derived"]
    assert d[(E, "fish_free")][:2] == (U, "label")
    assert d[(F, "vegetarian")][:2] == (U, "label")
    assert d[(H, "halal")][:2] == (U, "label")
    assert d[(VG, "vegan")][:2] == (U, "label")
    assert d[(G, "vegetarian")][:2] == (C, "claude_label")
    assert d[(H2, "halal")][:2] == (C, "claude_label")


def test_no_claude_compatible_without_its_prerequisites(labelled):
    """AC-11-107 (e) [safety], over every row: a claude_label compatible always has its prerequisites compatible in
    the final statuses."""
    prereq = {"fish_free": ("shellfish_free",), "vegetarian": ("fish_free", "pork_free", "shellfish_free"),
              "vegan": ("vegetarian", "dairy_free", "fish_free", "pork_free", "shellfish_free", "egg_free"),
              "halal": ("pork_free",)}
    d = labelled["derived"]
    for (dish, rule), (status, src, _) in d.items():
        if src == "claude_label" and status == C:
            for p in prereq.get(rule, ()):
                assert d[(dish, p)][0] == C, (dish, rule, p)


def test_a_recorded_wrong_blocks_the_batch_but_not_its_not_compatible_rows(labelled):
    """AC-11-110 Block: with a recorded `wrong` for (V1, egg_free), no compatible of that batch applies even though an
    approval row exists; its not_compatible rows still apply."""
    d = labelled["derived"]
    assert d[(L, "egg_free")][:2] == (U, "label")
    assert d[(M, "egg_free")][:2] == (NC, "claude_label")


def test_ingredient_evidence_still_overrides(labelled):
    """AC-11-107 (c) with AC-11-13: no claude_label row where the derivation without labels decided the status."""
    d = labelled["derived"]
    for key, (status, src, _) in d.items():
        if src == "ingredients":
            assert status == NC, key


def test_user_with_one_rule_never_sees_an_ungated_label(labelled, tmp_path):
    """07 AC-07-03, AC-07-22, CLAUDE.md hard rule [safety]: for every stored label row that was not gated in (pending
    dish, stale hash, unapproved or blocked batch, lexicon hit, disagreement, doubt, missing evidence, prerequisite),
    a user with only that rule never sees the dish: its published status (and its status in the catalog export the
    app's eligibility test reads) is not compatible, omit_on_request or variant_only."""
    from flavor_pipeline.export_catalog import export_catalog

    out = tmp_path / "export.json"
    export_catalog(labelled["url"], out)
    doc = json.loads(out.read_text(encoding="utf-8"))
    dishes = doc["dishes"] if isinstance(doc, dict) else doc
    exported = {}
    for x in dishes:
        st = x.get("dietary") or x.get("statuses") or {}
        for rule, status in st.items():
            exported[(x["dish_id"], rule)] = status
    p = labelled["published"]
    for r in labelled["labels"]:
        key = (r["dish_id"], r["rule"])
        if key in EXPECTED_COMPATIBLE:
            continue
        if key in p:
            assert p[key][0] not in cs.SHOWN, key
        if key in exported:
            assert exported[key] not in cs.SHOWN, key
    assert (B, "tree_nut_free") in exported and (cs.WALNUT, "tree_nut_free") in exported


# ------------------------------------------------------------------------------------------------ removal


def test_deleting_one_label_version_returns_its_statuses(base, labelled):
    """AC-11-107 Removal: deleting the rows of one label_version, then dbt build and publish, returns every status they
    set to what the derivation gives without them; another version's rows stay."""
    name, url = _clone({"admin": base["admin"], "name": labelled["name"]}, "clrm")
    try:
        cs.execute(url, "delete from raw.dietary_claude_labels where label_version = %s", (cs.V1,))
        cs.rebuild_and_publish(url)
        base_d, d, p = cs.derived(base["url"]), cs.derived(url), cs.published(url)
        for r in labelled["labels"]:
            key = (r["dish_id"], r["rule"])
            if r["label_version"] == cs.V1:
                assert d[key] == base_d[key], key
                if key in p:
                    assert p[key][1] != "claude_label", key
        assert d[(N, "tree_nut_free")] == (C, "claude_label", cs.V2)
    finally:
        cs.drop_db(base["admin"], name)


def test_an_approval_row_without_review_rows_approves_nothing(base, labelled):
    """AC-11-110 Gate [safety] (safety review round 1, finding 2): a batch is approved only by the owner's checked
    rows of a review file; an approval row of raw.dietary_label_batch_approvals with no review row behind it (same
    label_version, rule and review_id) approves nothing: is_batch_approved stays false and no compatible of that
    batch applies."""
    name, url = _clone({"admin": base["admin"], "name": labelled["name"]}, "clnorev")
    try:
        cs.insert_approvals(url, cs.V1, ("sesame_free",), review_id="9" * 64, n_checked=10)
        assert not cs.rows(url, "select 1 from raw.dietary_label_reviews where review_id = %s", ("9" * 64,))
        approved = cs.rows(url, "select is_batch_approved from intermediate.int_dietary_claude_labels "
                                "where dish_id = %s and rule = 'sesame_free'", (A,))
        assert approved == [(False,)], approved
        cs.rebuild_and_publish(url)
        assert cs.derived(url)[(A, "sesame_free")][:2] == (U, "label")
        assert cs.published(url)[(A, "sesame_free")][0] not in cs.SHOWN
    finally:
        cs.drop_db(base["admin"], name)


def test_a_switched_dish_returned_to_pending_loses_its_labels(base, labelled):
    """AC-11-107 Pending dishes: a switched dish that goes back to relabel_pending (a later `wrong` voids its
    approval, AC-11-67) loses its labels in the same build."""
    name, url = _clone({"admin": base["admin"], "name": labelled["name"]}, "clpend")
    try:
        # the hash its approval was given for (int_composition_draft holds pending dishes only)
        h = cs.rows(url, "select draft_sha256 from raw.composition_draft_approvals where dish_id = %s", (A,))[0][0]
        cs.execute(url, "insert into raw.composition_owner_reviews (dish_id, draft_sha256, verdict, review_id, "
                        "review_file, recorded_at, source) values (%s, %s, 'wrong', %s, 'invented_review.csv', now(), "
                        "'composition_draft')", (A, h, "e" * 64))
        cs.rebuild_and_publish(url)
        assert dict(cs.rows(url, "select dish_id, source from public.dishes"))[A] == "relabel_pending"
        d = cs.derived(url)
        assert not any(k[0] == A and v[1] == "claude_label" for k, v in d.items())
        p = cs.published(url)
        assert not any(k[0] == A and v[0] in cs.SHOWN for k, v in p.items())
    finally:
        cs.drop_db(base["admin"], name)


# ------------------------------------------------------------------------------------------------ dbt error tests


def _dbt_test_file(name: str) -> Path:
    files = sorted((REPO / "pipeline" / "dbt" / "tests").rglob(f"{name}.sql"))
    assert len(files) == 1, f"expected one dbt test {name}.sql under pipeline/dbt/tests, found {files}"
    return files[0]


def test_dbt_error_tests_fail_on_a_tampered_copy(base, labelled):
    """AC-11-107 Tests: an error-severity dbt test fails on a copy where a claude_label row is applied with a stale
    input_sha256 (assert_claude_label_input_current), on a blocked batch (assert_claude_label_batch_approved) or
    against a prerequisite (assert_claude_label_prerequisites); each passes on the clean build."""
    for t in DBT_TESTS:
        text = _dbt_test_file(t).read_text(encoding="utf-8")
        assert "severity='warn'" not in text.replace('"', "'").replace(" ", ""), f"{t} must be error severity"
    name, url = _clone({"admin": base["admin"], "name": labelled["name"]}, "cldbt")
    try:
        for t in DBT_TESTS:
            assert run_dbt(["test", "--select", t], url) == 0, f"{t} fails on the clean build"
        # stale: the stored row's hash no longer equals the dish's current one, the applied row is still there
        cs.execute(url, "update raw.dietary_claude_labels set input_sha256 = %s where dish_id = %s and rule = %s",
                   ("1" * 64, A, "tree_nut_free"))
        assert run_dbt(["test", "--select", DBT_TESTS[0]], url) != 0
        # blocked: a `wrong` recorded on the V1 tree_nut_free batch while its compatible rows are applied
        r = next(x for x in labelled["labels"] if (x["dish_id"], x["rule"]) == ("T-P069/ref", "tree_nut_free"))
        cs.insert_review(url, r, "wrong", review_id="f" * 64)
        assert run_dbt(["test", "--select", DBT_TESTS[1]], url) != 0
        # prerequisite: G's applied vegetarian compatible while its shellfish status is no longer compatible
        for rel in ("intermediate.int_dietary_derived", "marts.dish_dietary"):
            if cs.rows(url, "select relkind from pg_class where oid = to_regclass(%s)", (rel,))[0][0] == "r":
                cs.execute(url, f"update {rel} set status = 'unknown' where dish_id = %s and rule = 'shellfish_free'",
                           (G,))
        assert run_dbt(["test", "--select", DBT_TESTS[2]], url) != 0
    finally:
        cs.drop_db(base["admin"], name)
