"""#335: the expansion-rules load only grows a rule's `adds` (AC-11-72 to AC-11-75 [safety]).

`flavor-pipeline load` writes `data/seed/draft_expansion_rules.json` into `raw.draft_expansion_rules`:

- AC-11-72: stored `adds` become S plus the new names of F (file order, after S) minus the retired names R; names
  are compared after `norm`, a stored spelling is kept; a stored name missing from the file and not retired is kept
  with one warning ("kept: not in the file and not retired"); `exceptions` and `tier` are overwritten (pinned on
  purpose); the post-load check verifies S plus F minus R and aborts the whole load on any difference.
- AC-11-73: `retired_adds` per rule; a name in both `adds` and `retired_adds` is refused (ValueError / LoadError,
  nothing written); a stored retired name is removed with one "retired" log line and the drafts it touched change
  `draft_sha256`; a retired name not in the stored adds warns once ("retired name not in the rule") and changes
  nothing.
- AC-11-74: a stored rule missing from the file is kept byte-identical, with one warning ("kept: rule not in the
  file").
- AC-11-75: a second load of the same file gives the same table and the same draft hashes, with no "retired" line.

One throwaway `fh_test_*` database: the fixture staging, the committed relabel fixture plus two invented pending
dishes (T-QK1/ref whose item names the invented trigger `quokka relish`, T-QK2/ref that no fixture rule touches),
loaded with the seed rules file plus three invented rules (FIXTURE_RULES), built once; each test works on a clone.
Synthetic fixture data only: no real dish data.

Log lines are read on the `flavor_pipeline.load` logger. Assumed wording (from the ACs): "kept: not in the file and
not retired", "kept: rule not in the file", "retired name not in the rule", and a removal line containing "retired"
and none of those phrases. Each line names the trigger, the scope and (except the rule line) the ingredient.
"""

import copy
import json
import logging
import os
import uuid
from pathlib import Path

import draft_scenario as sc
import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_relabel_delivery
from psycopg import sql
from test_relabel_catalog_safety import _admin_url, _relabel

from flavor_pipeline import composition_draft as cd
from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import LoadError, load
from flavor_pipeline.migrate import migrate

REPO = Path(__file__).resolve().parents[2]
RULES_FILE = REPO / "data/seed/draft_expansion_rules.json"
RUN_ALONE = ("assert_composition_draft_complete", "assert_dietary_draft_never_permissive",
             "assert_catalog_dish_has_country")
LOGGER = "flavor_pipeline.load"
KEPT_NAME = "kept: not in the file and not retired"
KEPT_RULE = "kept: rule not in the file"
RETIRED_MISSING = "retired name not in the rule"

QUOKKA = ("quokka relish", "item")
WOMBAT = ("wombat stew", "description")
NUMBAT = ("numbat chutney", "item")
FIXTURE_RULES = [
    {"trigger": "quokka relish", "adds": ["quokka crumb", "quokka oil", "quokka salt"]},
    {"trigger": "wombat stew", "scope": "description", "tier": "body", "adds": ["wombat stock"],
     "exceptions": ["mock wombat stew"]},
    {"trigger": "numbat chutney", "adds": ["numbat seed"]},
]
TOUCHED = "T-QK1/ref"  # its body item names `quokka relish`
UNTOUCHED = "T-QK2/ref"  # no fixture rule fires on it


def _item(ingredient: str, prominence: float = 0.6, drives: list[str] | None = None) -> dict:
    return {"ingredient": ingredient, "prominence": prominence, "drives": drives or ["umami"]}


def _g(base: list[str], body: list[str]) -> str:
    return json.dumps({"base": [_item(i) for i in base], "body": [_item(i, 0.8, ["richness"]) for i in body],
                       "accent": []})


NEW_ROWS = {
    TOUCHED: _g(["light broth"], ["quokka relish", "steamed greens"]),
    UNTOUCHED: _g(["light broth"], ["steamed greens", "boiled potatoes"]),
}


def _edit_dishes(header, rows):
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id, grammar in NEW_ROWS.items():
        r = dict(template)
        r.update(dish_id=dish_id, concept_id=dish_id.split("/")[0], canonical_name=f"Fixture dish {dish_id}",
                 region="China", subregion="", variant_label="", version_note="Invented fixture row (#335).",
                 is_common_version="True", flavour_grammar=grammar, rubric_version="v2.4")
        rows.append(r)
    return header, rows


def _edit_sources(header, rows):
    template = next(r for r in rows if r["dish_id"] == sc.TEMPLATE)
    for dish_id in NEW_ROWS:
        r = dict(template)
        r["dish_id"] = dish_id
        rows.append(r)
    return header, rows


# ------------------------------------------------------------------------------- rules files


def _rules_file(tmp: Path, edit=None) -> Path:
    """The seed rules file plus FIXTURE_RULES, after `edit(by_key)` (a dict (trigger, scope) -> entry that the edit
    may change, pop or extend). A fresh file name each time (the parsed rules are cached by path)."""
    data = json.loads(RULES_FILE.read_text(encoding="utf-8"))
    rules = [*data["rules"], *copy.deepcopy(FIXTURE_RULES)]
    by_key = {(r["trigger"], r.get("scope", "item")): r for r in rules}
    if edit is not None:
        edit(by_key)
    data["rules"] = list(by_key.values())
    data["version"] = "9.9.9"
    tmp.mkdir(parents=True, exist_ok=True)
    path = tmp / f"rules_{uuid.uuid4().hex[:8]}.json"
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    return path


# ------------------------------------------------------------------------------- database


def _rows(url: str, query, params=()) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(query, params).fetchall()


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
    """Fixture staging + relabel fixture + T-QK1/T-QK2, loaded with the seed rules plus FIXTURE_RULES, built:
    dict(admin, name, url, base_rules)."""
    rl = _relabel()
    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "rules335")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    tmp = tmp_path_factory.mktemp("rules335")
    try:
        base_rules = _rules_file(tmp)
        migrate(url)
        load(url, STAGING_FIXTURES, expansion_rules_path=base_rules)
        assert run_dbt(["build", "--exclude", *RUN_ALONE], url) == 0, "dbt build failed"
        pub.publish(url, gates_exit_code=0)
        rl.load_relabel(url, *make_relabel_delivery(tmp, edit_dishes=_edit_dishes, edit_sources=_edit_sources))
        assert run_dbt(["build", "--exclude", *RUN_ALONE], url) == 0, "dbt build failed"
        yield {"admin": admin, "name": name, "url": url, "base_rules": base_rules}
    finally:
        _drop(admin, name)


@pytest.fixture
def clone(built):
    name, url = _new_db(built["admin"], "rules335c", template=built["name"])
    try:
        yield url
    finally:
        _drop(built["admin"], name)


def _table(url: str, *, loaded_at: bool = True) -> list[tuple]:
    cols = "trigger, scope, adds, exceptions, tier" + (", _loaded_at" if loaded_at else "")
    return _rows(url, f"select {cols} from raw.draft_expansion_rules order by trigger, scope")


def _rule(url: str, key: tuple[str, str]) -> tuple:
    got = _rows(url, "select adds, exceptions, tier from raw.draft_expansion_rules where trigger = %s and scope = %s",
                key)
    assert len(got) == 1, (key, got)
    return got[0]


def _hashes(url: str) -> dict[str, str]:
    return dict(_rows(url, "select dish_id, draft_sha256 from intermediate.int_composition_draft"))


def _draft_names(url: str, dish_id: str) -> list[str]:
    return [r[0] for r in _rows(url, "select ingredient from intermediate.int_dish_ingredients_draft "
                                     "where dish_id = %s", (dish_id,))]


def _rebuild_drafts(url: str) -> None:
    assert run_dbt(["build", "--exclude", *RUN_ALONE], url) == 0, "dbt build failed"


def _load(url: str, rules: Path, caplog) -> list[tuple[int, str]]:
    """Run `load` with the rules file; return (level, message) of every record on the load logger."""
    caplog.clear()
    with caplog.at_level(logging.DEBUG, logger=LOGGER):
        load(url, STAGING_FIXTURES, expansion_rules_path=rules)
    return [(r.levelno, r.getMessage()) for r in caplog.records if r.name == LOGGER]


def _names(msg: str, *parts: str) -> bool:
    return all(p in msg for p in parts)


def _kept_name(msgs, ingredient: str) -> list[tuple[int, str]]:
    return [(lv, m) for lv, m in msgs if KEPT_NAME in m.lower() and ingredient in m]


def _retired_missing(msgs, ingredient: str) -> list[tuple[int, str]]:
    return [(lv, m) for lv, m in msgs if RETIRED_MISSING in m.lower() and ingredient in m]


def _retired(msgs, ingredient: str | None = None) -> list[tuple[int, str]]:
    """The removal lines: "retired" and none of the warning phrases (which also contain the word)."""
    return [(lv, m) for lv, m in msgs if "retired" in m.lower() and KEPT_NAME not in m.lower()
            and RETIRED_MISSING not in m.lower() and (ingredient is None or ingredient in m)]


# ------------------------------------------------------------------------------- AC-11-72: union of adds


def test_rules_file_with_retired_adds_parses_into_the_rule(tmp_path):
    """AC-11-73 / AC-11-55: `retired_adds` is a known key of a rules-file entry (a list of non-blank names) and is
    read into the rule (`Rule.retired_adds`, default empty)."""
    def edit(by):
        by[QUOKKA]["adds"] = ["quokka crumb", "quokka salt"]
        by[QUOKKA]["retired_adds"] = ["quokka oil"]
    rules = {(r.trigger, r.scope): r for r in cd.load_expansion_rules(_rules_file(tmp_path, edit))}
    assert tuple(rules[QUOKKA].retired_adds) == ("quokka oil",)
    assert tuple(rules[NUMBAT].retired_adds) == ()


def test_dropped_add_is_kept_with_one_warning(clone, tmp_path, caplog):
    """AC-11-72: a file whose rule drops one stored add, with no `retired_adds`, leaves the stored `adds` unchanged
    and logs one WARNING naming the trigger, the scope and the ingredient ("kept: not in the file and not
    retired")."""
    before = _rule(clone, QUOKKA)
    assert before[0] == ["quokka crumb", "quokka oil", "quokka salt"]

    def edit(by):
        by[QUOKKA]["adds"] = ["quokka crumb", "quokka salt"]
    msgs = _load(clone, _rules_file(tmp_path, edit), caplog)
    assert _rule(clone, QUOKKA) == before
    kept = _kept_name(msgs, "quokka oil")
    assert len(kept) == 1, msgs
    assert kept[0][0] == logging.WARNING and _names(kept[0][1], "quokka relish", "item", "quokka oil")
    assert _kept_name(msgs, "quokka crumb") == [] and _kept_name(msgs, "quokka salt") == []


def test_new_add_is_appended_after_the_stored_names(clone, tmp_path, caplog):
    """AC-11-72: a name of the file not in S follows the stored names, in file order, even when the file lists it
    first."""
    def edit(by):
        by[QUOKKA]["adds"] = ["quokka pepper", "quokka crumb", "quokka oil", "quokka salt", "quokka zest"]
    msgs = _load(clone, _rules_file(tmp_path, edit), caplog)
    assert _rule(clone, QUOKKA)[0] == ["quokka crumb", "quokka oil", "quokka salt", "quokka pepper", "quokka zest"]
    assert [m for m in msgs if QUOKKA[0] in m[1] and m[0] >= logging.WARNING] == []


def test_name_differing_only_in_case_or_spaces_is_not_added_twice(clone, tmp_path, caplog):
    """AC-11-72: names are compared after `norm`; the stored spelling is kept and no `kept` warning is logged for a
    name the file still lists in another spelling."""
    def edit(by):
        by[QUOKKA]["adds"] = [" Quokka Crumb ", "QUOKKA OIL", "quokka salt"]
    msgs = _load(clone, _rules_file(tmp_path, edit), caplog)
    assert _rule(clone, QUOKKA)[0] == ["quokka crumb", "quokka oil", "quokka salt"]
    assert [m for m in msgs if KEPT_NAME in m[1].lower() and QUOKKA[0] in m[1]] == []


def test_exceptions_and_tier_are_overwritten_as_the_file_says(clone, tmp_path, caplog):
    """AC-11-72 (pinned on purpose): `exceptions` and `tier` are not grown; a changed exceptions list (shorter or
    longer) and a changed tier are stored as the file says, while `adds` still only grow."""
    def edit(by):
        by[WOMBAT]["exceptions"] = []
        by[WOMBAT]["tier"] = "accent"
        by[QUOKKA]["exceptions"] = ["mild quokka relish"]
    _load(clone, _rules_file(tmp_path, edit), caplog)
    assert _rule(clone, WOMBAT) == (["wombat stock"], [], "accent")
    assert _rule(clone, QUOKKA) == (["quokka crumb", "quokka oil", "quokka salt"], ["mild quokka relish"], None)


def test_new_rule_is_inserted_with_its_adds(clone, tmp_path, caplog):
    """AC-11-72: a file entry with no stored row is inserted with its `adds`; its `retired_adds` remove nothing."""
    def edit(by):
        by[("dingo dip", "item")] = {"trigger": "dingo dip", "adds": ["dingo cream"], "retired_adds": ["dingo chili"]}
    _load(clone, _rules_file(tmp_path, edit), caplog)
    assert _rule(clone, ("dingo dip", "item")) == (["dingo cream"], [], None)


def test_post_load_check_aborts_when_the_table_differs(clone, tmp_path, caplog):
    """AC-11-72: after the writes the load checks every rule of the file against S plus F minus R; a table that does
    not hold it (simulated: a database trigger drops the last add on every write of `quokka relish`) aborts the
    whole load, and nothing is written (the table is byte-identical, `_loaded_at` included)."""
    with psycopg.connect(clone, autocommit=True) as c:
        c.execute("""
            create function raw._t335_drop_last() returns trigger language plpgsql as $$
            begin
              if new.trigger = 'quokka relish' and cardinality(new.adds) > 1 then
                new.adds := new.adds[1:cardinality(new.adds) - 1];
              end if;
              return new;
            end $$""")
        c.execute("create trigger t335_drop_last before insert or update on raw.draft_expansion_rules "
                  "for each row execute function raw._t335_drop_last()")
    before = _table(clone)

    def edit(by):
        by[QUOKKA]["adds"] = ["quokka crumb", "quokka oil", "quokka salt", "quokka pepper"]
    with pytest.raises(LoadError):
        _load(clone, _rules_file(tmp_path, edit), caplog)
    assert _table(clone) == before


# ------------------------------------------------------------------------------- AC-11-73: retired_adds


def test_retired_name_removes_only_that_name_and_changes_only_touched_drafts(clone, tmp_path, caplog):
    """AC-11-73: `retired_adds` naming one of three stored adds removes only that one (no other name of that rule or
    of another rule changes), logs one "retired" line naming trigger, scope and ingredient, and on the next
    `dbt build` the draft that rule expanded loses the item and changes `draft_sha256`, while a dish the rule does
    not touch keeps its hash."""
    h0 = _hashes(clone)
    assert {"quokka crumb", "quokka oil", "quokka salt"} <= set(_draft_names(clone, TOUCHED)), \
        "the scenario needs the fixture rule to expand T-QK1/ref"
    others = [r for r in _table(clone, loaded_at=False) if (r[0], r[1]) != QUOKKA]

    def edit(by):
        by[QUOKKA]["adds"] = ["quokka crumb", "quokka salt"]
        by[QUOKKA]["retired_adds"] = ["quokka oil"]
    msgs = _load(clone, _rules_file(tmp_path, edit), caplog)
    assert _rule(clone, QUOKKA)[0] == ["quokka crumb", "quokka salt"]
    assert [r for r in _table(clone, loaded_at=False) if (r[0], r[1]) != QUOKKA] == others
    retired = _retired(msgs)
    assert len(retired) == 1, msgs
    assert _names(retired[0][1], "quokka relish", "item", "quokka oil")
    assert _kept_name(msgs, "quokka oil") == []

    _rebuild_drafts(clone)
    h1 = _hashes(clone)
    names = _draft_names(clone, TOUCHED)
    assert "quokka oil" not in names and {"quokka crumb", "quokka salt"} <= set(names)
    assert h1[TOUCHED] != h0[TOUCHED]
    assert h1[UNTOUCHED] == h0[UNTOUCHED]


def test_retired_name_not_in_the_rule_warns_and_changes_nothing(clone, tmp_path, caplog):
    """AC-11-73: a retired name that is not in the stored `adds` (a typo) leaves the stored `adds` unchanged and
    logs one WARNING naming trigger, scope and ingredient ("retired name not in the rule"); no "retired" line."""
    before = _rule(clone, QUOKKA)

    def edit(by):
        by[QUOKKA]["retired_adds"] = ["quokka oyl"]
    msgs = _load(clone, _rules_file(tmp_path, edit), caplog)
    assert _rule(clone, QUOKKA) == before
    warn = _retired_missing(msgs, "quokka oyl")
    assert len(warn) == 1, msgs
    assert warn[0][0] == logging.WARNING and _names(warn[0][1], "quokka relish", "item", "quokka oyl")
    assert _retired(msgs) == []


@pytest.mark.parametrize("retired", [[" Quokka Oil "], ["quokka oil"]])
def test_name_in_both_adds_and_retired_adds_is_refused_before_any_write(clone, tmp_path, caplog, retired):
    """AC-11-73: a name in both `adds` and `retired_adds` of one entry (compared after `norm`) is refused: reading
    the file raises ValueError, `load` raises LoadError, and the table is byte-identical."""
    def edit(by):
        by[QUOKKA]["retired_adds"] = retired
    path = _rules_file(tmp_path, edit)
    with pytest.raises(ValueError, match="quokka"):
        cd.load_expansion_rules(path)
    before = _table(clone)
    with pytest.raises(LoadError):
        _load(clone, path, caplog)
    assert _table(clone) == before


@pytest.mark.parametrize("bad", ["quokka oil", [""], ["  "], [3], {"name": "quokka oil"}])
def test_malformed_retired_adds_is_refused(tmp_path, bad):
    """AC-11-73: `retired_adds` must be a list of non-blank names."""
    def edit(by):
        by[QUOKKA]["adds"] = ["quokka crumb", "quokka salt"]
        by[QUOKKA]["retired_adds"] = bad
    with pytest.raises(ValueError):
        cd.load_expansion_rules(_rules_file(tmp_path, edit))


# ------------------------------------------------------------------------------- AC-11-74: missing rule


def test_rule_missing_from_the_file_is_kept_byte_identical_with_one_warning(clone, tmp_path, caplog):
    """AC-11-74: a file without one of the stored rules leaves that row byte-identical (`_loaded_at` included) and
    logs one WARNING naming its trigger and scope ("kept: rule not in the file")."""
    row = [r for r in _table(clone) if (r[0], r[1]) == NUMBAT]
    assert len(row) == 1

    def edit(by):
        by.pop(NUMBAT)
    msgs = _load(clone, _rules_file(tmp_path, edit), caplog)
    assert [r for r in _table(clone) if (r[0], r[1]) == NUMBAT] == row
    kept = [(lv, m) for lv, m in msgs if KEPT_RULE in m.lower() and "numbat chutney" in m]
    assert len(kept) == 1, msgs
    assert kept[0][0] == logging.WARNING and _names(kept[0][1], "numbat chutney", "item")


# ------------------------------------------------------------------------------- AC-11-75: idempotent


def test_second_load_of_the_same_file_is_idempotent(clone, tmp_path, caplog):
    """AC-11-75: two loads of a file with one retired name and one dropped name give the same table (every column
    but `_loaded_at`, adds in the same order); the second load logs no "retired" line, one warning for the retired
    name ("retired name not in the rule") and the same "kept" warning as the first; the draft hashes are equal
    after both builds."""
    def edit(by):
        by[QUOKKA]["adds"] = ["quokka crumb"]  # drops quokka salt without retiring it
        by[QUOKKA]["retired_adds"] = ["quokka oil"]
    path = _rules_file(tmp_path, edit)
    first = _load(clone, path, caplog)
    t1 = _table(clone, loaded_at=False)
    assert _rule(clone, QUOKKA)[0] == ["quokka crumb", "quokka salt"]
    assert len(_retired(first, "quokka oil")) == 1 and len(_kept_name(first, "quokka salt")) == 1
    _rebuild_drafts(clone)
    h1 = _hashes(clone)

    second = _load(clone, path, caplog)
    assert _table(clone, loaded_at=False) == t1
    assert _retired(second) == []
    assert len(_retired_missing(second, "quokka oil")) == 1
    assert len(_kept_name(second, "quokka salt")) == 1
    _rebuild_drafts(clone)
    assert _hashes(clone) == h1


# ------------------------------------------------------------------------------- seed file text


def test_seed_file_documents_retired_adds_and_cites_the_new_rules():
    """AC-11-55, AC-11-72, AC-11-73 (spec handoff #335): the seed file's description no longer says rules never
    remove an ingredient; it cites AC-11-72 and AC-11-73 and documents `retired_adds`; its version is bumped past
    1.1.0 with no rule content change (the 1.1.0 table is checked in test_composition_draft_rules.py)."""
    data = json.loads(RULES_FILE.read_text(encoding="utf-8"))
    desc = data["description"]
    assert "never remove one" not in desc
    assert "AC-11-72" in desc and "AC-11-73" in desc and "retired_adds" in desc
    assert tuple(int(x) for x in data["version"].split(".")) > (1, 1, 0)
