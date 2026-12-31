"""#431: the synthetic scenario shared by the Claude dietary label tests (AC-11-107 to AC-11-111) [safety].

Invented data only (T-* ids). It reuses the relabel scenario of draft_scenario.py (134 `relabel_pending` dishes) and
adds two pending dishes:

- `T-CW1/ref` (China): plain base and body, an optional accent item "crushed walnuts". Optional, so no tree-nut
  evidence (its tree_nut_free status stays `unknown` and the pair is in scope), but the grammar has a tree-nut
  lexicon hit, so a Claude `compatible` for tree_nut_free must never apply (AC-11-107 (d)) and is never a sheet
  candidate (AC-11-110 Candidates).
- `T-CG2/ref` (China, switched): body item "kelp noodles", a removal dish like the next one; its
  `removed_by_rule` is `wheat (exception "kelp noodle" of item rule "noodle")` after the switch too.
- `T-CG1/ref` (China): body item "glass noodles". The `noodle` expansion rule adds wheat except for "glass noodle",
  so the dish is a removal dish: its `removed_by_rule` (AC-11-76) is
  `wheat (exception "glass noodle" of item rule "noodle")` (AC-11-107 Inputs).

`build_base` builds and publishes the scenario in a throwaway database, then switches the dishes of SWITCHED to
`catalog` with one `owner_review` approval each on its current draft (the switch of AC-11-56, written straight into
raw.composition_draft_approvals as the gate would load it), and rebuilds. Nothing here reads the code under test:
the expected `input_sha256` is computed in SQL from the formula of AC-11-107 Input hash.
"""

from __future__ import annotations

import hashlib
import json
import os
import uuid
from pathlib import Path

import draft_scenario as sc
import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql

RULES = ("vegetarian", "vegan", "halal", "pork_free", "dairy_free", "egg_free", "fish_free", "shellfish_free",
         "tree_nut_free", "peanut_free", "gluten_free", "soy_free", "sesame_free")
SHOWN = ("compatible", "omit_on_request", "variant_only")  # statuses that show a dish to a user with that rule
RUN_ALONE = ("assert_composition_draft_complete", "assert_dietary_draft_never_permissive",
             "assert_catalog_dish_has_country")

WALNUT = "T-CW1/ref"
GLASS = "T-CG1/ref"
GLASS_REMOVED = 'wheat (exception "glass noodle" of item rule "noodle")'
KELP = "T-CG2/ref"  # a removal dish that is switched to catalog
KELP_REMOVED = 'wheat (exception "kelp noodle" of item rule "noodle")'
FISH_BALLS = "T-2/alt"  # pending common with "fish balls": fish_free not_compatible from ingredient evidence


def _bulk(lo: int, hi: int) -> list[str]:
    return [f"T-P{i:03d}/ref" for i in range(lo, hi + 1)]


CHINA = [d for d in _bulk(1, 30) if d != sc.OYSTER_SAUCE]  # 29 plain China dishes (T-P005 names oyster sauce)
JAPAN = _bulk(61, 72)
MALAY = _bulk(96, 100)
US = _bulk(116, 120)
SWITCHED = (*CHINA, *JAPAN, *MALAY, *US, WALNUT, FISH_BALLS, KELP)
PENDING_PLAIN = "T-P040/ref"  # a plain China dish that stays relabel_pending

EXTRA_ROWS: dict[str, tuple[str, str, str]] = {
    # dish_id -> (region, version_note, grammar)
    WALNUT: ("China", "Invented fixture row: steamed greens with an optional walnut topping.",
             sc._grammar([sc._item("garlic and ginger")], [sc._item("steamed greens", 0.8, ["richness"])],
                         [sc._item("crushed walnuts", 0.2, optional=True)])),
    GLASS: ("China", "Invented fixture row: a glass noodle stir-fry.",
            sc._grammar([sc._item("garlic and ginger")], [sc._item("glass noodles", 0.8, ["richness"])])),
    KELP: ("China", "Invented fixture row: a kelp noodle salad.",
           sc._grammar([sc._item("garlic and ginger")], [sc._item("kelp noodles", 0.8, ["richness"])])),
}


def edit_dishes(header, rows):
    header, rows = sc.edit_dishes(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id, (region, note, grammar) in EXTRA_ROWS.items():
        r = dict(template)
        r.update(dish_id=dish_id, concept_id=dish_id.split("/")[0], canonical_name=f"Fixture dish {dish_id}",
                 region=region, subregion="", variant_label="", version_note=note, is_common_version="True",
                 flavour_grammar=grammar, rubric_version="v2.4")
        rows.append(r)
    return header, rows


def edit_sources(header, rows):
    header, rows = sc.edit_sources(header, rows)
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id in EXTRA_ROWS:
        r = dict(template)
        r["dish_id"] = dish_id
        rows.append(r)
    return header, rows


# ------------------------------------------------------------------------------------------------ database helpers


def admin_or_skip() -> str:
    from test_relabel_catalog_safety import _admin_url

    from flavor_pipeline.database import with_dbname

    admin = _admin_url()
    if not admin:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    return with_dbname(admin, "postgres")


def new_db(admin: str, suffix: str, template: str | None = None) -> tuple[str, str]:
    from flavor_pipeline.database import with_dbname

    name = f"fh_test_{uuid.uuid4().hex[:8]}_{suffix}"
    with psycopg.connect(admin, autocommit=True) as c:
        if template:
            c.execute(sql.SQL("create database {} template {}").format(sql.Identifier(name), sql.Identifier(template)))
        else:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    return name, with_dbname(admin, name)


def drop_db(admin: str, name: str) -> None:
    with psycopg.connect(admin, autocommit=True) as c:
        c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def rows(url: str, query, params=()) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(query, params).fetchall()


def execute(url: str, query, params=()) -> None:
    with psycopg.connect(url) as c:
        c.execute(query, params)


def rebuild_and_publish(url: str) -> None:
    from flavor_pipeline import publish as pub
    from flavor_pipeline.dbt import run_dbt

    assert run_dbt(["build", "--exclude", *RUN_ALONE], url) == 0, "dbt build failed"
    pub.publish(url, gates_exit_code=0)


def table_exists(url: str, name: str) -> bool:
    return rows(url, "select to_regclass(%s)", (name,))[0][0] is not None


def switch(url: str, dish_ids, review_id: str = "a" * 64) -> None:
    """One `owner_review` approval per dish on its current draft (label_version and draft_sha256 of
    intermediate.int_composition_draft), as the gate would load it (AC-11-56 Switch). Rebuild afterwards."""
    with psycopg.connect(url) as c:
        drafts = dict((d, (lv, h)) for d, lv, h in c.execute(
            "select dish_id, label_version, draft_sha256 from intermediate.int_composition_draft").fetchall())
        for d in dish_ids:
            lv, h = drafts[d]
            c.execute("insert into raw.composition_draft_approvals (dish_id, label_version, draft_sha256, "
                      "sheet_sha256, approved_at, approval_kind, review_id) "
                      "values (%s, %s, %s, %s, now() - interval '1 day', 'owner_review', %s)",
                      (d, lv, h, review_id, review_id))


def claude_inputs(url: str, ext: Path) -> list[dict] | None:
    """`python -m flavor_pipeline.label claude-inputs` into `ext`; the parsed inputs.json, or None when the command
    failed or wrote no file."""
    import subprocess
    import sys

    r = subprocess.run([sys.executable, "-m", "flavor_pipeline.label", "claude-inputs", "--external-dir", str(ext),
                        "--database-url", url], capture_output=True, text=True, check=False)
    path = ext / "claude_dietary_labels" / "inputs.json"
    if r.returncode != 0 or not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def build_base(admin: str, tmp: Path, suffix: str, *, switched=SWITCHED,
               snapshot_inputs: bool = False) -> tuple[str, str, dict]:
    """Migrate, load the staging fixtures, build and publish; load the scenario relabel delivery, build and publish;
    switch `switched`, build and publish. Returns (name, url, info) where info holds the snapshot taken before the
    switch: `pre_expected_sha` (dish_id -> the formula value of AC-11-107 Input hash) and, with `snapshot_inputs`,
    `pre_inputs` (dish_id -> input_sha256 of the inputs.json that `claude-inputs` writes before the switch, or None
    when the command failed then; AC-11-107 Input hash, rewritten 2026-12-31: the hash lives in inputs.json only)."""
    from test_relabel_catalog_safety import _relabel

    from flavor_pipeline.load import load
    from flavor_pipeline.migrate import migrate

    rl = _relabel()
    name, url = new_db(admin, suffix)
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        rebuild_and_publish(url)
        rl.load_relabel(url, *make_relabel_delivery(tmp, edit_dishes=edit_dishes, edit_sources=edit_sources))
        rebuild_and_publish(url)
        info = {"pre_inputs": None, "pre_expected_sha": expected_input_sha(url)}
        if snapshot_inputs:
            doc = claude_inputs(url, tmp / "pre_switch_external")
            if doc is not None:
                info["pre_inputs"] = {r["dish_id"]: r["input_sha256"] for r in doc}
        if switched:
            switch(url, switched)
            rebuild_and_publish(url)
        src = dict(rows(url, "select dish_id, source from public.dishes"))
        assert all(src.get(d) == "catalog" for d in switched), \
            f"scenario: not every dish switched: {[d for d in switched if src.get(d) != 'catalog']}"
        return name, url, info
    except BaseException:
        drop_db(admin, name)
        raise


# The grammar the dietary derivation reads (AC-11-107 Inputs): the draft for a pending dish, the catalog grammar for a
# switched one; the note is the dish's hidden_ingredient_risks. Formula of AC-11-107 Input hash, written out here.
EXPECTED_SHA_SQL = """
with relabel_era as (
    select d.dish_id, d.source, d.hidden_ingredient_risks, d.flavour_grammar
      from marts.dim_dish d
     where d.dish_id not in (select dish_id from raw.catalog_dishes)
), g as (
    select r.dish_id,
           case when r.source = 'relabel_pending' then x.flavour_grammar_draft else r.flavour_grammar end as grammar,
           r.hidden_ingredient_risks as note
      from relabel_era r
      left join intermediate.int_composition_draft x on x.dish_id = r.dish_id
)
select dish_id,
       encode(sha256(convert_to(jsonb_build_object('flavour_grammar', grammar,
                                                   'hidden_ingredient_risks', coalesce(note, ''))::text, 'UTF8')),
              'hex')
  from g
"""


def expected_input_sha(url: str) -> dict[str, str]:
    return dict(rows(url, EXPECTED_SHA_SQL))


def unknown_rules(url: str) -> dict[str, list[str]]:
    """dish_id -> sorted rules still `unknown` (no labels in the database): int_dietary_derived for a switched dish,
    int_dietary_derived_draft for a pending one, relabel-era dishes only (AC-11-107 Scope)."""
    q = """
    select d.dish_id, x.rule
      from marts.dim_dish d
      join intermediate.int_dietary_derived x on x.dish_id = d.dish_id
     where d.source = 'catalog' and d.dish_id not in (select dish_id from raw.catalog_dishes) and x.status = 'unknown'
    union all
    select d.dish_id, x.rule
      from marts.dim_dish d
      join intermediate.int_dietary_derived_draft x on x.dish_id = d.dish_id
     where d.source = 'relabel_pending' and x.status = 'unknown'
    """
    out: dict[str, list[str]] = {}
    for d, r in rows(url, q):
        out.setdefault(d, []).append(r)
    return {d: sorted(v) for d, v in out.items()}


# ------------------------------------------------------------------------------------------------ label rows

V1 = "claude-2026-12-30.1"
V2 = "claude-2026-12-31.1"
SUBJECT = {"vegetarian": "meat", "vegan": "animal", "halal": "pork", "pork_free": "pork", "dairy_free": "dairy",
           "egg_free": "egg", "fish_free": "fish", "shellfish_free": "shellfish", "tree_nut_free": "nut",
           "peanut_free": "peanut", "gluten_free": "wheat", "soy_free": "soy", "sesame_free": "sesame"}


def good_a(rule: str) -> str:
    """A pass-a reason that passes the evidence check of AC-11-109 for `rule`."""
    return f"ingredient list has no {SUBJECT[rule]}; no {SUBJECT[rule]} in the standard preparation"


def good_b(rule: str) -> str:
    return f"the recipe is without {SUBJECT[rule]}, and the sauce has no {SUBJECT[rule]} either"


NC_REASON = "the standard recipe names it as a required ingredient of the dish"
UNKNOWN_REASON = "the ingredient list does not settle this rule for the dish"


def label_sha256(r: dict) -> str:
    """AC-11-108 Table: sha256 of the JSON array of the eight fields, no spaces, no ASCII escaping."""
    arr = [r["dish_id"], r["rule"], r["status_a"], r["reason_a"], r["status_b"], r["reason_b"], r["input_sha256"],
           r["label_version"]]
    return hashlib.sha256(json.dumps(arr, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()


def label(dish_id: str, rule: str, a: str = "compatible", b: str | None = None, *, sha: dict[str, str],
          version: str = V1, reason_a: str | None = None, reason_b: str | None = None,
          input_sha256: str | None = None) -> dict:
    b = a if b is None else b

    def default(status: str, good: str) -> str:
        return good if status == "compatible" else NC_REASON if status == "not_compatible" else UNKNOWN_REASON

    r = {"dish_id": dish_id, "rule": rule, "status_a": a, "status_b": b,
         "reason_a": reason_a if reason_a is not None else default(a, good_a(rule)),
         "reason_b": reason_b if reason_b is not None else default(b, good_b(rule)),
         "input_sha256": input_sha256 or sha[dish_id], "label_version": version}
    r["label_sha256"] = label_sha256(r)
    return r


def insert_labels(url: str, labels: list[dict]) -> None:
    """Rows straight into raw.dietary_claude_labels (the table of AC-11-108), as the loader would write them."""
    with psycopg.connect(url) as c:
        for r in labels:
            c.execute("insert into raw.dietary_claude_labels (dish_id, rule, status_a, reason_a, status_b, reason_b, "
                      "input_sha256, label_version, label_sha256, source) "
                      "values (%(dish_id)s, %(rule)s, %(status_a)s, %(reason_a)s, %(status_b)s, %(reason_b)s, "
                      "%(input_sha256)s, %(label_version)s, %(label_sha256)s, 'claude_label')", r)


def insert_approvals(url: str, version: str, rules_, review_id: str = "b" * 64, n_checked: int = 10,
                     labels: list[dict] | None = None) -> None:
    """One row per rule in raw.dietary_label_batch_approvals (AC-11-110 Gate), as the gate would write it. With
    `labels`, the review behind it is recorded too, as the gate would record it: one `ok` row under `review_id` for
    every stored row of that version and rule whose two passes say compatible (n_checked = their count). Without
    `labels` the approval row has no review rows (an approval nothing was checked for)."""
    with psycopg.connect(url) as c:
        for rule in rules_:
            n = n_checked
            if labels is not None:
                mine = [r for r in labels if r["label_version"] == version and r["rule"] == rule
                        and r["status_a"] == r["status_b"] == "compatible"]
                n = len(mine)
                for r in mine:
                    c.execute("insert into raw.dietary_label_reviews (dish_id, rule, label_version, label_sha256, "
                              "verdict, review_id, review_file, recorded_at, source) values (%s, %s, %s, %s, 'ok', "
                              "%s, 'spot_check_claude_labels_reviewed.csv', now(), 'claude_label')",
                              (r["dish_id"], rule, version, r["label_sha256"], review_id))
            c.execute("insert into raw.dietary_label_batch_approvals (label_version, rule, review_id, n_checked, "
                      "approved_at) values (%s, %s, %s, %s, now())", (version, rule, review_id, n))


def insert_review(url: str, r: dict, verdict: str, review_id: str = "c" * 64,
                  review_file: str = "spot_check_claude_labels_reviewed.csv") -> None:
    """One verdict row in raw.dietary_label_reviews (AC-11-110 Recording)."""
    with psycopg.connect(url) as c:
        c.execute("insert into raw.dietary_label_reviews (dish_id, rule, label_version, label_sha256, verdict, "
                  "review_id, review_file, recorded_at, source) values (%s, %s, %s, %s, %s, %s, %s, now(), "
                  "'claude_label')",
                  (r["dish_id"], r["rule"], r["label_version"], r["label_sha256"], verdict, review_id, review_file))


def derived(url: str) -> dict[tuple[str, str], tuple[str, str, str]]:
    """(dish_id, rule) -> (status, source, derived_from) of intermediate.int_dietary_derived."""
    return {(d, r): (s, src, df) for d, r, s, src, df in rows(
        url, "select dish_id, rule, status::text, source, derived_from from intermediate.int_dietary_derived")}


def published(url: str) -> dict[tuple[str, str], tuple[str, str, str]]:
    """(dish_id, rule) -> (status, status_source, derived_from) of public.dish_dietary."""
    return {(d, r): (s, src, df) for d, r, s, src, df in rows(
        url, "select dish_id, rule, status::text, status_source, derived_from from public.dish_dietary")}
