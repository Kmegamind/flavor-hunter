"""#264: the owner's spot check of the draft composition and the switch to `catalog` (AC-11-56 [safety], AC-11-53).

One throwaway database with the synthetic delivery of draft_scenario.py (134 relabel_pending dishes, 4 pending
commons, four label-check hits ("flagged"), a draft with no body item and a dish with no country), built and
published. AC-11-56 as rewritten 2026-12-27 (owner option B, sheet split):

- Sheet 1 (`composition_draft.write_sheet(url, draft_dir, seed=...)`, the `sheet` command):
  `spot_check_composition.csv` with the 4 pending commons always, plus SAMPLE_SIZE (10) rows sampled only from the
  unflagged, non-common pending dishes (seeded, `sample_rows(candidates, n, seed)`, weighted to Asian regions).
  Flagged non-common dishes are never on the sheet; a flagged common is, with its `label_warn`. The named columns;
  `hidden_found`; the 13 draft statuses; `draft_sha256` of the current draft; empty verdict and note; first lines
  that state how many pending dishes are flagged and excluded from the switch, then the hidden forms per rule;
  seeded and repeatable. The command prints counts only.
- Gate (`composition_draft.gate(draft_dir, database_url=url)`; the database URL lets the gate re-run the
  label-composition check on the current drafts): approves nothing on a missing, incomplete, failing or edited
  sheet, or one missing a required row; a passing sheet approves exactly the unflagged pending dishes (commons
  included) with a known structure and a country, never a flagged one (also one flagged only after the sheet
  passed); the 95 % upper bound is computed on the sampled rows only.
- Switch: approvals loaded into `raw.composition_draft_approvals` through the staging file
  `composition_draft_approvals.csv` and `load`; after `dbt build` and publish exactly the approved dishes are
  `source = catalog`, with the draft grammar and with ingredient and dietary rows equal to their draft rows; other
  fields unchanged; the shown common version moves to each of the 4 commons (AC-11-53); every dish that was catalog
  before keeps byte-identical rows (AC-11-43); switched dishes have only unknown / not_compatible (coordinator
  default Q1, kept in one test); an approval whose draft changed since, or whose label_version differs, does not
  switch its dish; flagged dishes stay relabel_pending.
- Report: switched, still pending, of them flagged, per-rule visible counts.

Synthetic fixture data only.
"""

import csv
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
from test_relabel_catalog_safety import DIMS, _admin_url, _relabel, _safety_snapshot

from flavor_pipeline import publish as pub
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

RUN_ALONE = ("assert_composition_draft_complete", "assert_dietary_draft_never_permissive",
             "assert_catalog_dish_has_country")
SHEET_COLUMNS = ("dish_id", "canonical_name", "variant_label", "version_note", "country_code", "region", "meal_role",
                 "hidden_found", "label_warn", "draft_sha256", "verdict", "note")
APPROVAL_COLUMNS = ["dish_id", "label_version", "draft_sha256", "sheet_sha256", "approved_at"]
SEED = 264
# Fields of a switched dish that must not change (AC-11-56: "its other fields are unchanged"); the note stays the
# fixed note of AC-11-49 (coordinator default Q2).
KEPT = ("concept_id", "canonical_name", "variant_label", "version_note", "region", "country_code", "meal_role",
        "is_common_version", "family", "hidden_ingredient_risks", *DIMS)


def _cd():
    try:
        from flavor_pipeline import composition_draft
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.composition_draft (#264) does not exist yet: {e}")
    return composition_draft


def _rows(url: str, query, params=()) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute(query, params).fetchall()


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


@pytest.fixture(scope="module")
def base(tmp_path_factory):
    """The built scenario database: dict(admin, name, url, ids (catalog before), before (safety snapshot), pending)."""
    from flavor_pipeline.database import with_dbname

    rl = _relabel()
    _cd()
    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    admin = with_dbname(admin, "postgres")
    try:
        name, url = _new_db(admin, "gate")
    except psycopg.OperationalError as e:
        if required:
            raise
        pytest.skip(f"database server not reachable: {e}")
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        _rebuild_and_publish(url)
        with psycopg.connect(url) as c:
            ids = [r[0] for r in c.execute("select dish_id from public.dishes order by dish_id").fetchall()]
        before = _safety_snapshot(url, ids)
        rl.load_relabel(url, *make_relabel_delivery(tmp_path_factory.mktemp("gate"), edit_dishes=sc.edit_dishes,
                                                    edit_sources=sc.edit_sources))
        _rebuild_and_publish(url)
        pending = [r[0] for r in _rows(url, "select dish_id from public.dishes where source = 'relabel_pending'")]
        yield {"admin": admin, "name": name, "url": url, "ids": ids, "before": before, "pending": sorted(pending)}
    finally:
        _drop(admin, name)


@pytest.fixture(scope="module")
def sheet(base, tmp_path_factory):
    """(draft_dir, sheet path) written by the sheet step with SEED; the file is never edited (copy it to mark it)."""
    cd = _cd()
    d = tmp_path_factory.mktemp("sheet") / cd.DRAFT_DIR
    d.mkdir(parents=True)
    path = cd.write_sheet(base["url"], d, seed=SEED)
    return d, Path(path)


def _copy_dir(src: Path, dest: Path) -> Path:
    shutil.copytree(src, dest)
    return dest


def _drafts(url: str) -> dict[str, tuple]:
    """dish_id -> (label_version, draft_sha256, is_structure_known) of the current draft."""
    return {r[0]: r[1:] for r in _rows(url, "select dish_id, label_version, draft_sha256, is_structure_known "
                                            "from intermediate.int_composition_draft")}


def _countries(url: str) -> dict[str, str | None]:
    return dict(_rows(url, "select dish_id, country_code from marts.dim_dish"))


# The pending dishes the label-composition check lists in the scenario ("flagged", AC-11-56): T-L1/shrimp (label),
# T-L2/ref (version_note), T-N1/ref ("with crab") and T-N2/ref ("with prawns"). None of the 4 commons is flagged.
FLAGGED = frozenset({sc.LABEL_HIT, sc.NOTE_HIT, sc.SHRIMP_PASTE, sc.FISH_SAUCE})


def _number_token(n: int):
    import re

    return re.compile(rf"(?<![\d,.]){n:,}(?![\d,.])")


# ------------------------------------------------------------------------------- constants and the sheet


def test_sheet_names_and_location():
    """AC-11-56: the sheet is `spot_check_composition.csv` in the git-ignored `data/external/composition_draft/`."""
    cd = _cd()
    assert cd.DRAFT_DIR == "composition_draft"
    assert cd.SHEET_FILE == "spot_check_composition.csv"


def test_sheet_1_is_the_4_commons_plus_10_sampled_unflagged_dishes(base, sheet):
    """AC-11-56 Sheet 1 (rewritten 2026-12-27, owner option B): rows = the 4 pending commons + SAMPLE_SIZE (10) rows
    sampled from the unflagged, non-common pending dishes (126 here); one per dish, only pending dishes."""
    cd = _cd()
    assert cd.SAMPLE_SIZE == 10
    _, path = sheet
    assert path.name == "spot_check_composition.csv"
    _, _, rows = sc.split_sheet(path)
    ids = [r["dish_id"] for r in rows]
    assert len(ids) == len(set(ids))
    assert set(ids) <= set(base["pending"])
    assert set(sc.PENDING_COMMONS) <= set(ids)
    sampled = set(ids) - set(sc.PENDING_COMMONS)
    assert len(sampled) == cd.SAMPLE_SIZE, f"{len(sampled)} sampled rows, expected {cd.SAMPLE_SIZE}"
    assert len(ids) == len(sc.PENDING_COMMONS) + cd.SAMPLE_SIZE


def test_sheet_1_never_holds_a_flagged_non_common_dish(sheet):
    """AC-11-56 [safety]: dishes the label-composition check lists are never sampled onto sheet 1; every sampled row
    has a blank `label_warn`."""
    _, _, rows = sc.split_sheet(sheet[1])
    ids = {r["dish_id"] for r in rows}
    assert ids & FLAGGED == set(), f"flagged dishes on sheet 1: {sorted(ids & FLAGGED)}"
    warned = sorted(r["dish_id"] for r in rows if r["label_warn"].strip() and r["dish_id"] not in sc.PENDING_COMMONS)
    assert warned == [], f"sampled rows with a label_warn: {warned}"


def test_sheet_1_sample_is_asian_weighted(base, sheet):
    """AC-11-56: of the 10 sampled rows at least 6 come from ASIAN_REGIONS and at least half of those (rounded up)
    from China; regions read from the published catalog."""
    cd = _cd()
    _, _, rows = sc.split_sheet(sheet[1])
    region = dict(_rows(base["url"], "select dish_id, region from marts.dim_dish"))
    sampled = [r["dish_id"] for r in rows if r["dish_id"] not in sc.PENDING_COMMONS]
    asian = [d for d in sampled if region[d] in cd.ASIAN_REGIONS]
    china = [d for d in asian if region[d] == "China"]
    assert len(asian) >= 6, len(asian)
    assert len(china) >= -(-len(asian) // 2), (len(china), len(asian))


def test_sheet_1_first_lines_state_the_flagged_count_before_the_hidden_forms(sheet):
    """AC-11-56: the sheet's first lines state how many pending dishes the label-composition check lists (4 here) and
    that they are excluded from this sheet's switch, then list the hidden forms per rule."""
    pre, _, _ = sc.split_sheet(sheet[1])
    tok = _number_token(len(FLAGGED))
    hit = [i for i, ln in enumerate(pre) if "exclud" in ln.lower() and tok.search(ln)]
    assert hit, f"no preamble line states that {len(FLAGGED)} flagged dishes are excluded"
    first_hidden = next((i for i, ln in enumerate(pre) if "fish sauce" in ln.lower()), None)
    assert first_hidden is not None and hit[0] < first_hidden, "the flagged count must come before the hidden forms"


def test_sheet_columns(sheet):
    """AC-11-56: the named columns plus one column per rule for the 13 draft statuses."""
    _, header, _ = sc.split_sheet(sheet[1])
    assert [c for c in SHEET_COLUMNS if c not in header] == []
    for rule in sc.RULES:
        assert len([h for h in header if h == rule or h.startswith(rule + "_") or h.endswith("_" + rule)]) == 1, rule


def _status_col(header: list[str], rule: str) -> str:
    return next(h for h in header if h == rule or h.startswith(rule + "_") or h.endswith("_" + rule))


def test_sheet_always_holds_the_4_pending_commons(sheet):
    """AC-11-56, AC-11-53: the relabel_pending row of each concept that is its delivered is_common_version (the 4
    pending commons; derived from the data, not from a list of live ids)."""
    _, _, rows = sc.split_sheet(sheet[1])
    assert set(sc.PENDING_COMMONS) <= {r["dish_id"] for r in rows}


def test_label_check_lists_label_id_and_version_note_hits():
    """AC-11-56, AC-11-51: the label-composition check reads the variant_label, the <variant> part of the id and the
    version_note against the draft composition (`label_warn`); a term the draft names is not listed."""
    from flavor_pipeline import lexicon as lx

    cd = _cd()
    lex = lx.load_lexicon()
    assert "shrimp" in cd.label_warn("with shrimp", "T-L1/x", "", ["clear broth", "wheat noodles"], lex)
    assert "shrimp" in cd.label_warn("", "T-L1/shrimp", "", ["clear broth", "wheat noodles"], lex)
    assert "peanut" in cd.label_warn("", "T-L2/ref", "Served with a peanut dip on the side.",
                                     ["light broth", "rice cakes"], lex)
    assert cd.label_warn("with egg", "T-7/egg", "", ["egg", "rice"], lex) == []


def test_sheet_label_warn_is_blank_for_unflagged_rows(sheet):
    """AC-11-56: `label_warn` is the check's matched term, blank for an unflagged dish (every row of this sheet: no
    common is flagged in the scenario)."""
    _, _, rows = sc.split_sheet(sheet[1])
    assert [r["dish_id"] for r in rows if r["label_warn"].strip()] == []


def test_hidden_found_flags_hidden_ingredients():
    """AC-11-56: `hidden_found` lists every hidden form or may-contain term the draft matches, with its rule (fish
    sauce, shrimp paste, oyster sauce, and every peanut, tree nut and sesame term); blank for a plain draft. Checked on
    the function, since the scenario's shrimp-paste and fish-sauce dishes are flagged and no longer on sheet 1."""
    from flavor_pipeline import lexicon as lx

    cd = _cd()
    lex = lx.load_lexicon()
    shrimp = "; ".join(cd.hidden_found(["seasoning base", "shrimp paste", "rice porridge"], lex))
    fish = "; ".join(cd.hidden_found(["seasoning base", "fish sauce", "sesame seeds"], lex))
    assert "shrimp paste" in shrimp and "shellfish" in shrimp
    assert "fish sauce" in fish and "fish" in fish and "sesame" in fish
    assert "oyster sauce" in "; ".join(cd.hidden_found(["oyster sauce"], lex))
    assert cd.hidden_found(["garlic and ginger", "steamed vegetables 10"], lex) == []


def test_sheet_hidden_found_column_matches_the_draft(base, sheet):
    """AC-11-56: on the sheet, each row's `hidden_found` is the hidden-form list of its draft ingredients."""
    from flavor_pipeline import lexicon as lx

    cd = _cd()
    lex = lx.load_lexicon()
    ing: dict[str, list[str]] = {}
    query = "select dish_id, ingredient from intermediate.int_dish_ingredients_draft"
    for dish_id, ingredient in _rows(base["url"], query):
        ing.setdefault(dish_id, []).append(ingredient)
    for r in sc.split_sheet(sheet[1])[2]:
        want = set(cd.hidden_found(ing.get(r["dish_id"], []), lex))
        got = {x.strip() for x in r["hidden_found"].split(";") if x.strip()}
        assert got == want, r["dish_id"]


def test_sheet_draft_statuses_and_sha_match_the_current_draft(base, sheet):
    """AC-11-56: each row shows the 13 draft statuses and the current draft_sha256; verdict and note are empty."""
    _, header, rows = sc.split_sheet(sheet[1])
    drafts = _drafts(base["url"])
    status = {(r[0], r[1]): r[2] for r in _rows(
        base["url"], "select dish_id, rule, status::text from intermediate.int_dietary_derived_draft")}
    for r in rows:
        assert r["draft_sha256"] == drafts[r["dish_id"]][1], r["dish_id"]
        assert r["verdict"] == "" and r["note"] == ""
        for rule in sc.RULES:
            assert r[_status_col(header, rule)] == status[(r["dish_id"], rule)], (r["dish_id"], rule)


def test_sheet_preamble_lists_hidden_forms_per_rule(sheet):
    """AC-11-56: the sheet's first lines list, per rule, the lexicon's hidden forms to ask about for every row."""
    pre, _, _ = sc.split_sheet(sheet[1])
    text = "".join(pre).lower()
    for term in ("fish sauce", "shrimp paste", "oyster sauce", "tahini", "satay"):
        assert term in text, term


def test_sheet_country_code_column_is_the_dish_country(base, sheet):
    """AC-11-56: `country_code` is the dish's published country (blank when it has none)."""
    _, _, rows = sc.split_sheet(sheet[1])
    countries = _countries(base["url"])
    for r in rows:
        assert r["country_code"] == (countries[r["dish_id"]] or ""), r["dish_id"]


ASIAN = ("China", "Japan", "Korea", "Thailand", "Vietnam")
NON_ASIAN = ("United States", "Italy", "France", "Mexico", "Levant")


FAMOUS = "T-B-IT-TOP/ref"  # the Italian candidate with the highest pop_global


def _candidates() -> list[dict]:
    """61 synthetic candidates (dish_id, region, pop_global): 20 Asian (10 China, 10 other Asian), 41 non-Asian (US,
    Italy, France among them), so a proportional draw would give about one third Asian rows. One Italian dish has
    the highest pop_global of all."""
    out = []
    for i in range(20):
        region = "China" if i < 10 else ASIAN[1 + i % (len(ASIAN) - 1)]
        out.append({"dish_id": f"T-A{i:02d}/ref", "region": region, "pop_global": 0.3})
    for i in range(40):
        out.append({"dish_id": f"T-B{i:02d}/ref", "region": NON_ASIAN[i % len(NON_ASIAN)],
                    "pop_global": round(0.1 + i / 100, 2)})
    out.append({"dish_id": FAMOUS, "region": "Italy", "pop_global": 0.97})
    return out


def test_asian_regions_constant():
    """AC-11-56 (coordinator 2026-12-26): Asian = the module constant ASIAN_REGIONS (East, Southeast and South Asian
    catalog regions)."""
    cd = _cd()
    assert set(ASIAN) <= set(cd.ASIAN_REGIONS)
    assert {"China", "India", "Malaysia, Singapore, Indonesia"} <= set(cd.ASIAN_REGIONS)
    assert not set(NON_ASIAN) & set(cd.ASIAN_REGIONS)


def test_sample_is_weighted_to_asian_regions_and_china():
    """AC-11-56 (owner decision 2026-12-26): of 10 sampled rows at least 6 are from ASIAN_REGIONS (the pool is one
    third Asian), and at least half of those are from China; checked over 30 seeds."""
    cd = _cd()
    cands = _candidates()
    for seed in range(30):
        got = cd.sample_rows(cands, 10, seed)
        ids = [r["dish_id"] for r in got]
        assert len(ids) == 10 and len(set(ids)) == 10
        assert set(ids) <= {c["dish_id"] for c in cands}
        asian = [r for r in got if r["region"] in cd.ASIAN_REGIONS]
        assert len(asian) >= 6, (seed, len(asian))
        assert 2 * sum(1 for r in asian if r["region"] == "China") >= len(asian), seed


def test_sample_includes_the_most_famous_us_french_or_italian_dish():
    """AC-11-56: up to 2 rows are the pending US, French and Italian dishes with the highest pop_global: the Italian
    dish with pop_global 0.97 is in every sample."""
    cd = _cd()
    cands = _candidates()
    for seed in range(10):
        assert FAMOUS in {r["dish_id"] for r in cd.sample_rows(cands, 10, seed)}, seed


def test_sample_is_seeded():
    """AC-11-56: the same seed gives the same rows; another seed may differ."""
    cd = _cd()
    cands = _candidates()
    assert cd.sample_rows(cands, 10, 7) == cd.sample_rows(cands, 10, 7)
    assert any(cd.sample_rows(cands, 10, 7) != cd.sample_rows(cands, 10, s) for s in range(8, 20))


def test_sample_takes_every_candidate_when_there_are_fewer_than_n():
    cd = _cd()
    cands = _candidates()[:4]
    assert {r["dish_id"] for r in cd.sample_rows(cands, 10, 1)} == {c["dish_id"] for c in cands}


def test_sheet_is_seeded_and_repeatable(base, tmp_path):
    """AC-11-56: the same seed gives the same sheet; another seed keeps the 4 commons, samples other unflagged
    dishes, and never a flagged one."""
    cd = _cd()
    a = Path(cd.write_sheet(base["url"], tmp_path / "a", seed=SEED))
    b = Path(cd.write_sheet(base["url"], tmp_path / "b", seed=SEED))
    c = Path(cd.write_sheet(base["url"], tmp_path / "c", seed=SEED + 1))
    assert sc.split_sheet(a) == sc.split_sheet(b)
    ids_c = {r["dish_id"] for r in sc.split_sheet(c)[2]}
    assert set(sc.PENDING_COMMONS) <= ids_c
    assert ids_c & FLAGGED == set()
    assert len(ids_c) == len(sc.PENDING_COMMONS) + cd.SAMPLE_SIZE
    assert ids_c != {r["dish_id"] for r in sc.split_sheet(a)[2]}


def test_sheet_command_prints_counts_only(base, tmp_path, capsys):
    """AC-11-56: `python -m flavor_pipeline.composition_draft sheet` writes the sheet under
    <external>/composition_draft/ and prints counts only (no dish id)."""
    cd = _cd()
    assert cd.main(["sheet", "--external-dir", str(tmp_path), "--database-url", base["url"]]) == 0
    assert (tmp_path / cd.DRAFT_DIR / cd.SHEET_FILE).exists()
    out = capsys.readouterr().out
    assert "T-" not in out
    assert any(ch.isdigit() for ch in out)


def test_sample_fills_from_other_dishes_when_fewer_than_6_asian():
    """AC-11-56 (coordinator 2026-12-26): with fewer than 6 Asian candidates the sample takes all of them and fills
    the rest from other dishes, still n rows."""
    cd = _cd()
    cands = [c for c in _candidates() if c["region"] not in ASIAN] + \
        [{"dish_id": f"T-AS{i}/ref", "region": "China", "pop_global": 0.2} for i in range(3)]
    got = cd.sample_rows(cands, 10, 3)
    ids = {r["dish_id"] for r in got}
    assert len(got) == 10 and len(ids) == 10
    assert {"T-AS0/ref", "T-AS1/ref", "T-AS2/ref"} <= ids


def test_sheet_header_says_when_fewer_than_6_asian_dishes(base, tmp_path):
    """AC-11-56 (coordinator 2026-12-26): when the pending pool has fewer than 6 Asian dishes to sample, the sheet
    fills the rest from other dishes and its header (the lines before the column header) says so. Here every plain
    Asian bulk dish is removed, leaving the US and Italian ones."""
    cd = _cd()
    asian_bulk = [d for d, region in sc.BULK if region in (*ASIAN, "Malaysia, Singapore, Indonesia")]
    name, url = _new_db(base["admin"], "fewasian", template=base["name"])
    try:
        with psycopg.connect(url, autocommit=True) as c:
            for t in ("relabel_dishes", "relabel_flavour_sources"):
                c.execute(sql.SQL("delete from {} where dish_id = any(%s)").format(sql.Identifier("raw", t)),
                          (asian_bulk,))
        _rebuild_and_publish(url)
        path = Path(cd.write_sheet(url, tmp_path / "fewasian", seed=SEED))
        pre, _, rows = sc.split_sheet(path)
        # 4 commons + 10 sampled from the 11 unflagged non-common dishes left (1 Asian: T-S1/ref)
        assert len(rows) == len(sc.PENDING_COMMONS) + cd.SAMPLE_SIZE
        assert {r["dish_id"] for r in rows} & FLAGGED == set()
        text = "".join(pre).lower()
        assert "asian" in text and "fewer" in text
    finally:
        _drop(base["admin"], name)


def test_sheet_includes_a_famous_pending_italian_dish(base, tmp_path):
    """AC-11-56 (coordinator 2026-12-26): when a pending Italian dish has the highest pop_global of the pending US,
    French and Italian dishes, the sheet holds it (pop_global read from the published catalog). Since the 2026-12-27
    rewrite all 10 sampled rows come after the commons (6 Asian, up to 2 famous); this copy also clears the label text
    of three hits (T-N1, T-N2 variant_label; T-L2 version_note), which leaves it valid under either reading."""
    cd = _cd()
    top = sc.ITALIAN[2]
    name, url = _new_db(base["admin"], "famous", template=base["name"])
    try:
        with psycopg.connect(url, autocommit=True) as c:
            n = c.execute("update raw.relabel_dishes set variant_label = '' where dish_id = any(%s)",
                          ([sc.SHRIMP_PASTE, sc.FISH_SAUCE],)).rowcount
            assert n == 2
            n = c.execute("update raw.relabel_dishes set version_note = 'Invented fixture row.' where dish_id = %s",
                          (sc.NOTE_HIT,)).rowcount
            assert n == 1
            c.execute("insert into raw.dish_popularity (dish_id, pop_global, pop_source, version, computed_at) "
                      "values (%s, 0.95, 'wikimedia', 'pop-v1', '2026-12-25')", (top,))
        _rebuild_and_publish(url)
        assert _rows(url, "select pop_global from marts.dim_dish where dish_id = %s", (top,)) == [(0.95,)]
        path = Path(cd.write_sheet(url, tmp_path / "famous", seed=SEED))
        assert top in {r["dish_id"] for r in sc.split_sheet(path)[2]}
    finally:
        _drop(base["admin"], name)


def test_many_flagged_dishes_stay_off_sheet_1_and_are_counted(base, tmp_path):
    """AC-11-56 (rewritten 2026-12-27, owner option B; replaces "every forced row is kept when they exceed 10"):
    with 12 more flagged bulk dishes (a version_note naming peanut, which their drafts lack), sheet 1 is still the 4
    commons + 10 sampled unflagged dishes, none of the 16 flagged dishes is on it, and its first lines state 16."""
    cd = _cd()
    flagged = [f"T-P{i:03d}/ref" for i in range(20, 32)]
    name, url = _new_db(base["admin"], "forced", template=base["name"])
    try:
        with psycopg.connect(url, autocommit=True) as c:
            n = c.execute("update raw.relabel_dishes set version_note = 'Served with a peanut dip.' "
                          "where dish_id = any(%s)", (flagged,)).rowcount
            assert n == len(flagged)
        _rebuild_and_publish(url)
        path = Path(cd.write_sheet(url, tmp_path / "forced", seed=SEED))
        pre, _, rows = sc.split_sheet(path)
        ids = {r["dish_id"] for r in rows}
        all_flagged = FLAGGED | set(flagged)
        assert ids & all_flagged == set(), f"flagged dishes on sheet 1: {sorted(ids & all_flagged)}"
        assert set(sc.PENDING_COMMONS) <= ids
        assert len(ids) == len(sc.PENDING_COMMONS) + cd.SAMPLE_SIZE
        tok = _number_token(len(all_flagged))
        assert any("exclud" in ln.lower() and tok.search(ln) for ln in pre), \
            f"no preamble line states {len(all_flagged)} flagged dishes excluded"
        # AC-11-56 Verdict: the 95 % upper bound is for the 10 sampled rows, whatever the sheet's other rows
        sc.write_marked(path)
        _, step = _gate(path.parent, url)
        bound = (step.notes.get("spot_check") or {}).get("upper_bound_95")
        assert bound == pytest.approx(1 - 0.05 ** (1 / cd.SAMPLE_SIZE), abs=1e-3), step.notes
    finally:
        _drop(base["admin"], name)


# ------------------------------------------------------------------------------- the gate


def _gate(d: Path, url: str | None = None):
    """The gate; with a database URL it can re-run the label-composition check on the current drafts (AC-11-56
    Switch). Without a sheet it approves nothing before it needs the database."""
    import inspect

    cd = _cd()
    # The URL is passed as `database_url` when the gate takes it, so the tests below fail on what the gate approves
    # (the AC), not on a TypeError, before the re-check exists.
    takes_url = "database_url" in inspect.signature(cd.gate).parameters
    rows, step = cd.gate(d, database_url=url) if url and takes_url else cd.gate(d)
    return rows, step


def _no_sheet_row_and_only_per_dish_oks(rows: list[dict], path: Path, url: str) -> None:
    """AC-11-56 Fail (rewritten #355): a failed sheet-wide pass writes no `sheet` row, but cancels no per-dish
    approval: every row the gate writes is an `owner_review` row of a dish whose sheet row says `ok` on exactly its
    current draft_sha256 (a `wrong`, unmarked or edited row, and every dish not on the sheet, gets nothing)."""
    sheet = {r["dish_id"]: r for r in sc.split_sheet(path)[2]}
    current = {d: v[1] for d, v in _drafts(url).items()}
    assert [r["dish_id"] for r in rows if r.get("approval_kind", "sheet") != "owner_review"] == []
    for r in rows:
        row = sheet.get(r["dish_id"])
        assert row is not None, f"{r['dish_id']} is not on the sheet but got an approval"
        assert (row.get("verdict") or "").strip() == "ok", r["dish_id"]
        assert row["draft_sha256"] == r["draft_sha256"] == current[r["dish_id"]], r["dish_id"]


def _sampled_ids(path: Path) -> list[str]:
    return sorted(r["dish_id"] for r in sc.split_sheet(path)[2] if r["dish_id"] not in sc.PENDING_COMMONS)


def test_gate_approves_nothing_without_a_sheet(tmp_path):
    rows, _ = _gate(tmp_path / "empty")
    assert rows == []


def test_gate_approves_nothing_on_the_unmarked_sheet(base, sheet, tmp_path):
    d = _copy_dir(sheet[0], tmp_path / "unmarked")
    assert _gate(d, base["url"])[0] == []


def test_gate_approves_nothing_with_one_unmarked_row(base, sheet, tmp_path):
    d = _copy_dir(sheet[0], tmp_path / "incomplete")
    path = d / _cd().SHEET_FILE
    sc.write_marked(path, verdicts={_sampled_ids(path)[0]: ""})
    _no_sheet_row_and_only_per_dish_oks(_gate(d, base["url"])[0], path, base["url"])


def test_gate_approves_nothing_with_one_wrong_row(base, sheet, tmp_path):
    """AC-11-56: pass = zero `wrong`; one wrong row (a false compatible) stops the sheet-wide pass: no `sheet` row,
    and the wrong dish gets nothing (#355: the `ok` rows still approve their own dishes per dish)."""
    d = _copy_dir(sheet[0], tmp_path / "wrong")
    path = d / _cd().SHEET_FILE
    wrong = _sampled_ids(path)[0]
    sc.write_marked(path, verdicts={wrong: "wrong"})
    rows = _gate(d, base["url"])[0]
    _no_sheet_row_and_only_per_dish_oks(rows, path, base["url"])
    assert wrong not in {r["dish_id"] for r in rows}


def test_gate_approves_nothing_with_one_wrong_common(base, sheet, tmp_path):
    """AC-11-56: a `wrong` common stops the sheet-wide pass too (#355: per-dish oks still approve their dishes)."""
    d = _copy_dir(sheet[0], tmp_path / "wrongcommon")
    sc.write_marked(d / _cd().SHEET_FILE, verdicts={"T-9/alt": "wrong"})
    rows = _gate(d, base["url"])[0]
    _no_sheet_row_and_only_per_dish_oks(rows, d / _cd().SHEET_FILE, base["url"])
    assert "T-9/alt" not in {r["dish_id"] for r in rows}


def test_gate_approves_nothing_on_an_edited_draft_sha(base, sheet, tmp_path):
    """AC-11-56: every row's draft_sha256 must still equal the draft; an edited sheet row approves nothing."""
    d = _copy_dir(sheet[0], tmp_path / "edited")

    def edit(rows):
        rows[0]["draft_sha256"] = "0" * 64

    sc.write_marked(d / _cd().SHEET_FILE, edit=edit)
    _no_sheet_row_and_only_per_dish_oks(_gate(d, base["url"])[0], d / _cd().SHEET_FILE, base["url"])


def test_gate_approves_nothing_when_a_required_row_is_missing(base, sheet, tmp_path):
    """AC-11-56: the sheet must have at least the required rows: without a pending common it does not pass."""
    d = _copy_dir(sheet[0], tmp_path / "missing")

    def edit(rows):
        rows[:] = [r for r in rows if r["dish_id"] != "T-2/alt"]

    sc.write_marked(d / _cd().SHEET_FILE, edit=edit)
    _no_sheet_row_and_only_per_dish_oks(_gate(d, base["url"])[0], d / _cd().SHEET_FILE, base["url"])


def test_gate_approves_nothing_with_fewer_than_10_sampled_rows(base, sheet, tmp_path):
    """AC-11-56 Pass: the sheet has at least the rows required above, i.e. the 4 commons AND SAMPLE_SIZE sampled rows
    (the unflagged pool here has 126 dishes). A sheet with one sampled row removed (4 + 9 rows) approves nothing."""
    d = _copy_dir(sheet[0], tmp_path / "ninesampled")
    path = d / _cd().SHEET_FILE
    drop = _sampled_ids(path)[0]

    def edit(rows):
        rows[:] = [r for r in rows if r["dish_id"] != drop]

    sc.write_marked(path, edit=edit)
    _no_sheet_row_and_only_per_dish_oks(_gate(d, base["url"])[0], path, base["url"])


@pytest.fixture(scope="module")
def passed(base, sheet, tmp_path_factory):
    """A complete sheet marked all `ok`: (draft_dir, gate rows, gate step)."""
    d = _copy_dir(sheet[0], tmp_path_factory.mktemp("passed") / "composition_draft")
    sc.write_marked(d / _cd().SHEET_FILE)
    rows, step = _gate(d, base["url"])
    return d, rows, step


def test_gate_approves_every_unflagged_pending_dish_with_known_structure_and_a_country(base, passed):
    """AC-11-56 Switch: one approval row per pending dish (the commons and the unflagged pending dishes) whose draft
    has is_structure_known and a country and that the label-composition check does not list; never the draft with no
    body item, the dish with no country, or a flagged dish."""
    _, rows, _ = passed
    drafts, countries = _drafts(base["url"]), _countries(base["url"])
    expected = {d for d, v in drafts.items() if v[2] and countries.get(d)} - FLAGGED
    got = [r["dish_id"] for r in rows]
    assert len(got) == len(set(got))
    assert set(got) == expected
    assert sc.NO_BODY not in got and sc.NO_COUNTRY not in got
    assert set(sc.PENDING_COMMONS) <= set(got)


def test_gate_never_approves_a_flagged_dish_on_a_passed_sheet(base, passed):
    """AC-11-56 Switch [safety]: on a passed sheet 1 no flagged dish gets an approval row, although at least two of
    them (T-L1/shrimp, T-L2/ref) have a known structure and a country and would otherwise qualify."""
    _, rows, _ = passed
    drafts, countries = _drafts(base["url"]), _countries(base["url"])
    qualifying = {d for d in FLAGGED if drafts[d][2] and countries.get(d)}
    assert {sc.LABEL_HIT, sc.NOTE_HIT} <= qualifying, "the scenario needs flagged dishes that would otherwise qualify"
    got = {r["dish_id"] for r in rows}
    assert got & FLAGGED == set(), f"flagged dishes approved: {sorted(got & FLAGGED)}"


def test_gate_reports_the_number_excluded_as_flagged(passed):
    """AC-11-56 Switch: the gate prints (in its step notes) the number excluded as flagged: 4 here."""
    _, _, step = passed
    flagged_notes = {k: v for k, v in step.notes.items() if "flag" in k.lower()}
    assert flagged_notes, f"no step note about flagged dishes: {sorted(step.notes)}"
    assert len(FLAGGED) in flagged_notes.values(), flagged_notes


def test_upper_bound_is_computed_on_the_sampled_rows_only(passed):
    """AC-11-56 Verdict: the 95 % upper bound of the false-compatible rate is for the number of sampled rows of (2)
    (10 here: 1 - 0.05^(1/10) = about 26 %), not for all 14 rows."""
    cd = _cd()
    _, _, step = passed
    spot = step.notes.get("spot_check") or {}
    assert spot.get("upper_bound_95") is not None, spot
    assert spot["upper_bound_95"] == pytest.approx(1 - 0.05 ** (1 / cd.SAMPLE_SIZE), abs=1e-3), spot


def test_gate_approval_rows_carry_the_draft_and_the_sheet(base, passed):
    """AC-11-56, spec rule 4: label_version and draft_sha256 of the current draft, sheet_sha256 of the marked sheet,
    approved_at; none blank."""
    d, rows, _ = passed
    assert rows
    drafts = _drafts(base["url"])
    sheet_sha = sc.sha256_file(d / _cd().SHEET_FILE)
    for r in rows:
        assert set(APPROVAL_COLUMNS) <= set(r)
        assert all(str(r[c]).strip() for c in APPROVAL_COLUMNS), r
        assert (r["label_version"], r["draft_sha256"]) == drafts[r["dish_id"]][:2]
        assert r["sheet_sha256"] == sheet_sha


def test_approvals_staging_file_and_raw_table_are_wired():
    """AC-11-56: the gate's staging file is `composition_draft_approvals.csv`, loaded into
    raw.composition_draft_approvals with the named columns. AC-11-56 Switch: a later migration adds
    `approval_kind` and `review_id`, so the staging file and the raw table carry 7 columns."""
    from flavor_pipeline import load as ld
    from flavor_pipeline import run

    cd = _cd()
    expected = [*APPROVAL_COLUMNS, "approval_kind", "review_id"]
    assert run.OUT.get("composition_draft_approvals") == "composition_draft_approvals.csv"
    assert list(cd.APPROVAL_COLUMNS) == expected
    t = next((t for t in ld.TABLES if t.table == "composition_draft_approvals"), None)
    assert t is not None and list(t.columns) == expected


# ------------------------------------------------------------------------------- the switch


def _load_approvals(url: str, rows: list[dict], staging: Path) -> None:
    staging = _copy_dir(STAGING_FIXTURES, staging)
    with (staging / "composition_draft_approvals.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=APPROVAL_COLUMNS, extrasaction="ignore", lineterminator="\r\n")
        w.writeheader()
        w.writerows(rows)
    load(url, staging)


def _snapshot_pub(url: str, ids: list[str]) -> dict:
    out = {}
    with psycopg.connect(url) as c:
        out["dishes"] = {r[0]: r[1] for r in c.execute(
            "select dish_id, to_jsonb(d) from public.dishes d where dish_id = any(%s)", (ids,)).fetchall()}
        out["ing"] = set(c.execute("select dish_id, tier, position::int, ingredient, is_optional "
                                   "from public.dish_ingredients where dish_id = any(%s)", (ids,)).fetchall())
        out["diet"] = set(c.execute("select dish_id, rule, status::text from public.dish_dietary "
                                    "where dish_id = any(%s)", (ids,)).fetchall())
    return out


@pytest.fixture(scope="module")
def switched(base, passed, tmp_path_factory):
    """A copy of the scenario database: the passing gate's approvals loaded, rebuilt and published."""
    name, url = _new_db(base["admin"], "switch", template=base["name"])
    try:
        pending = base["pending"]
        before = _snapshot_pub(url, pending)
        draft_ing = set(_rows(url, "select dish_id, tier, position::int, ingredient, is_optional "
                                   "from intermediate.int_dish_ingredients_draft"))
        draft_diet = set(_rows(url, "select dish_id, rule, status::text from intermediate.int_dietary_derived_draft"))
        draft_grammar = dict(_rows(
            url, "select dish_id, flavour_grammar_draft from intermediate.int_composition_draft"))
        _load_approvals(url, passed[1], tmp_path_factory.mktemp("stg") / "staging")
        _rebuild_and_publish(url)
        yield {"url": url, "name": name, "approved": {r["dish_id"] for r in passed[1]}, "before": before,
               "after": _snapshot_pub(url, pending), "draft_ing": draft_ing, "draft_diet": draft_diet,
               "draft_grammar": draft_grammar, "safety": _safety_snapshot(url, base["ids"])}
    finally:
        _drop(base["admin"], name)


def test_raw_approvals_table_holds_the_gate_rows(switched):
    rows = _rows(switched["url"], "select dish_id from raw.composition_draft_approvals")
    assert {r[0] for r in rows} == switched["approved"]


def test_switch_publishes_exactly_the_approved_dishes_as_catalog(base, switched):
    """AC-11-56: approved + hash-matching dishes are `source = catalog`; the others stay relabel_pending."""
    approved = switched["approved"]
    assert approved
    src = {d: v["source"] for d, v in switched["after"]["dishes"].items()}
    assert {d for d, s in src.items() if s == "catalog"} == approved
    assert {d for d, s in src.items() if s == "relabel_pending"} == set(base["pending"]) - approved
    assert src[sc.NO_BODY] == "relabel_pending" and src[sc.NO_COUNTRY] == "relabel_pending"


def test_switched_dish_grammar_and_rows_equal_its_draft(switched):
    """AC-11-56: a switched dish's flavour_grammar is its draft grammar, and its dish_ingredients and dish_dietary rows
    equal its draft rows."""
    after = switched["after"]
    for d in switched["approved"]:
        assert after["dishes"][d]["flavour_grammar"] == switched["draft_grammar"][d], d
    approved = switched["approved"]
    assert {r for r in after["ing"] if r[0] in approved} == {r for r in switched["draft_ing"] if r[0] in approved}
    assert {r for r in after["diet"] if r[0] in approved} == {r for r in switched["draft_diet"] if r[0] in approved}


def test_switched_dish_keeps_its_other_fields(switched):
    """AC-11-56: its other fields are unchanged (names, version fields, place, role, the 17 dims, family) and it keeps
    the fixed note (AC-11-49, coordinator default Q2)."""
    for d in switched["approved"]:
        b, a = switched["before"]["dishes"][d], switched["after"]["dishes"][d]
        assert {k: a.get(k) for k in KEPT} == {k: b.get(k) for k in KEPT}, d
        assert a["hidden_ingredient_risks"] == sc.PENDING_NOTE


def test_switched_dishes_have_only_unknown_or_not_compatible(switched):
    """Coordinator default Q1 (owner may change this; the one place it is tested): a switched dish gets only
    `unknown` or `not_compatible` statuses (ingredient evidence never sets compatible, AC-11-13)."""
    statuses = {r[2] for r in switched["after"]["diet"] if r[0] in switched["approved"]}
    assert statuses <= {"unknown", "not_compatible"}
    # T-N1/ref (shrimp paste) is flagged since the 2026-12-27 rewrite and no longer switches: check instead that the
    # draft's not_compatible rows of the switched dishes (e.g. T-2/alt fish balls) are published as not_compatible
    nc = {r for r in switched["draft_diet"] if r[0] in switched["approved"] and r[2] == "not_compatible"}
    assert nc, "the scenario needs a switched dish with a not_compatible draft row"
    assert nc <= switched["after"]["diet"]


def test_flagged_dishes_stay_relabel_pending_after_the_switch(switched):
    """AC-11-56 Switch [safety], AC-11-49: on a passed sheet 1 no flagged dish becomes `catalog`; each keeps the 13
    pending rows, none permissive, and no published ingredient rows."""
    after = switched["after"]
    for d in sorted(FLAGGED):
        assert after["dishes"][d]["source"] == "relabel_pending", d
    rows = [r for r in after["diet"] if r[0] in FLAGGED]
    assert len(rows) == 13 * len(FLAGGED)
    assert [r for r in rows if r[2] in PERMISSIVE] == []
    assert [r for r in after["ing"] if r[0] in FLAGGED] == []


def test_shown_common_version_moves_to_each_pending_common(switched):
    """AC-11-56, AC-11-53: after the switch each of the 4 commons is the shown common version; the old /ref is not."""
    after = switched["after"]["dishes"]
    for common in sc.OLD_COMMON_REFS:
        assert after[common]["source"] == "catalog"
        assert after[common]["shown_common_version"] is True, common
    refs = dict(_rows(switched["url"],
                      "select dish_id, shown_common_version from public.dishes where dish_id = any(%s)",
                      (list(sc.OLD_COMMON_REFS.values()),)))
    assert refs == {r: False for r in sc.OLD_COMMON_REFS.values()}


def test_common_version_checks_after_the_switch(switched):
    """AC-11-53: the error check still passes and the pending-common warn lists nothing after the 4 commons switch."""
    import test_family_common_version as fam

    code = run_dbt(["test", "--select", fam.COMMON_CHECK, fam.PENDING_WARN], switched["url"])
    res = fam._results()
    assert res.get(fam.COMMON_CHECK) == "pass" and res.get(fam.PENDING_WARN) == "pass"
    assert code == 0


def test_catalog_dishes_are_byte_identical_after_the_switch(base, switched):
    """AC-11-43, AC-11-56 [safety]: dishes that were `source = catalog` before keep byte-identical dish_ingredients,
    dish_dietary and flavour_grammar rows."""
    for table, rows in base["before"].items():
        assert switched["safety"][table] == rows, table


def _changed(base, passed, tmp_path_factory, suffix: str, sql_edit: str, params: tuple):
    name, url = _new_db(base["admin"], suffix, template=base["name"])
    try:
        _load_approvals(url, passed[1], tmp_path_factory.mktemp(suffix) / "staging")
        with psycopg.connect(url, autocommit=True) as c:
            assert c.execute(sql_edit, params).rowcount > 0
        _rebuild_and_publish(url)
        return dict(_rows(url, "select dish_id, source from public.dishes"))
    finally:
        _drop(base["admin"], name)


def test_a_changed_draft_does_not_switch(base, passed, tmp_path_factory):
    """AC-11-56: an approval whose draft changed since (a corrected relabel delivery) does not switch its dish."""
    grammar = json.dumps({"base": [{"ingredient": "peanut sauce", "prominence": 0.6, "drives": ["umami"]}],
                          "body": [{"ingredient": "steamed vegetables", "prominence": 0.8, "drives": ["richness"]}],
                          "accent": []})
    src = _changed(base, passed, tmp_path_factory, "changed",
                   "update raw.relabel_dishes set flavour_grammar = %s::jsonb where dish_id = %s", (grammar, sc.PLAIN))
    assert src[sc.PLAIN] == "relabel_pending"
    # Round 2 (coordinator decision 2026-12-27): whether the other dishes of the sheet still switch when the changed
    # dish was not itself a sheet row is left to the sheet-wide tests below; this test no longer asserts it.


def test_an_approval_with_another_label_version_does_not_switch(base, passed, tmp_path_factory):
    """AC-11-56: both label_version and draft_sha256 must match the current draft."""
    src = _changed(base, passed, tmp_path_factory, "labelver",
                   "update raw.composition_draft_approvals set label_version = 'relabel-v2.3' where dish_id = %s",
                   (sc.PLAIN,))
    assert src[sc.PLAIN] == "relabel_pending"


# ------------------------------------------------------------------------------- round 2 (coordinator 2026-12-27)
# Decided fixes after the correctness and safety reviews of #264:
# 1. a changed draft of any dish on a passed sheet blocks every approval of that sheet (same sheet_sha256);
# 2. raw.composition_draft_approvals is append-only: a run without the approvals file keeps the loaded rows;
# 3. the Asian share of the sample is rounded up (ceil(0.6 n));
# 4. the run report (not only the log) states switched / still pending / per-rule visible counts, also "0 switched";
# 5. a standalone `flavor-pipeline publish` runs the draft error tests first.

CORRECTED = json.dumps({"base": [{"ingredient": "shrimp", "prominence": 0.6, "drives": ["umami"]}],
                        "body": [{"ingredient": "rice noodles", "prominence": 0.8, "drives": ["richness"]}],
                        "accent": []})
PERMISSIVE = ("compatible", "omit_on_request", "variant_only")


def _sources(url: str) -> dict[str, str]:
    return dict(_rows(url, "select dish_id, source from public.dishes"))


def _sheet_ids(sheet) -> set[str]:
    return {r["dish_id"] for r in sc.split_sheet(sheet[1])[2]}


def test_a_changed_draft_of_a_sheet_dish_switches_no_dish_of_that_sheet(base, sheet, passed, tmp_path_factory):
    """AC-11-56 Fail [safety] (coordinator decision 2026-12-27, review finding 1): after a passing sheet's approvals
    are loaded, a later change to the draft of any dish on that sheet means NO dish approved by that sheet switches,
    not only the changed one. (Since the 2026-12-27 rewrite the changed dish is a sampled sheet row, not the flagged
    T-N1/ref, which is no longer on sheet 1.)"""
    approved = {r["dish_id"] for r in passed[1]}
    target = next(x for x in _sampled_ids(sheet[1]) if x in approved)
    assert len(approved) > 1
    src = _changed(base, passed, tmp_path_factory, "sheetwide",
                   "update raw.relabel_dishes set flavour_grammar = %s::jsonb where dish_id = %s",
                   (CORRECTED, target))
    switched = sorted(d for d in base["pending"] if src.get(d) == "catalog")
    # #355 (AC-11-56 Switch): an `owner_review` row stands alone, so a sheet dish the owner marked `ok` on an
    # unchanged draft may still switch; no dish approved only through the `sheet` rows does, nor the changed dish.
    per_dish = {r["dish_id"] for r in passed[1] if r.get("approval_kind") == "owner_review"}
    assert target not in switched
    assert set(switched) <= per_dish - {target}, \
        f"{len(set(switched) - per_dish)} dishes switched through the sheet although a sheet dish's draft changed"


def test_a_wrong_row_flipped_to_ok_after_its_draft_changed_switches_nothing(base, sheet, tmp_path_factory):
    """AC-11-56 Fail [safety], the review scenario: the sheet has one `wrong` row (nothing switches); research
    corrects that dish (its draft changes); the owner flips the row to `ok` without writing a fresh sheet. The
    sheet no longer describes the current drafts, so no pending dish switches. (The wrong row is a sampled row since
    the 2026-12-27 rewrite; the flagged T-L1/shrimp is no longer on sheet 1.)"""
    cd = _cd()
    d = _copy_dir(sheet[0], tmp_path_factory.mktemp("flip") / cd.DRAFT_DIR)
    path = d / cd.SHEET_FILE
    target = _sampled_ids(path)[0]
    sc.write_marked(path, verdicts={target: "wrong"})
    _no_sheet_row_and_only_per_dish_oks(_gate(d, base["url"])[0], path, base["url"])
    name, url = _new_db(base["admin"], "flip", template=base["name"])
    try:
        with psycopg.connect(url, autocommit=True) as c:
            assert c.execute("update raw.relabel_dishes set flavour_grammar = %s::jsonb where dish_id = %s",
                             (CORRECTED, target)).rowcount == 1
        sc.write_marked(path)  # the owner sets the wrong row to ok; no fresh sheet
        rows, _ = _gate(d, url)
        _load_approvals(url, rows, tmp_path_factory.mktemp("flip_stg") / "staging")
        _rebuild_and_publish(url)
        src = _sources(url)
        switched = sorted(x for x in base["pending"] if src.get(x) == "catalog")
        # #355: the other `ok` rows of the sheet are per-dish approvals and may switch; the changed dish and every
        # dish not on the sheet must not
        on_sheet = _sheet_ids((d, path))
        assert target not in switched
        assert set(switched) <= on_sheet - {target}, \
            f"{len(set(switched) - on_sheet)} dishes not on the sheet switched although its wrong dish changed"
    finally:
        _drop(base["admin"], name)


def test_approvals_are_append_only_across_runs(base, passed, tmp_path_factory):
    """AC-11-56 Switch (coordinator decision 2026-12-27, review finding 2): a run without the approvals folder (the
    gate approves nothing, the staging file has no rows) keeps the rows already in raw.composition_draft_approvals,
    so switched dishes stay `catalog`; a new approvals file adds rows and never deletes old ones."""
    cd = _cd()
    assert _gate(tmp_path_factory.mktemp("nofolder") / cd.DRAFT_DIR)[0] == []
    with (STAGING_FIXTURES / "composition_draft_approvals.csv").open(encoding="utf-8") as f:
        assert len(list(csv.DictReader(f))) == 0, "the fixture staging file must hold no approval rows"
    approved = {r["dish_id"] for r in passed[1]}
    name, url = _new_db(base["admin"], "append", template=base["name"])
    try:
        _load_approvals(url, passed[1], tmp_path_factory.mktemp("append1") / "staging")
        _rebuild_and_publish(url)
        assert {x for x, s in _sources(url).items() if s == "catalog"} >= approved
        before = set(_rows(url, "select dish_id, label_version, draft_sha256, sheet_sha256 "
                                "from raw.composition_draft_approvals"))
        # the weekly run: no data/external/composition_draft/, so an empty approvals staging file
        load(url, STAGING_FIXTURES)
        after = set(_rows(url, "select dish_id, label_version, draft_sha256, sheet_sha256 "
                               "from raw.composition_draft_approvals"))
        assert after == before, f"{len(before - after)} approval rows were deleted by a run without the file"
        _rebuild_and_publish(url)
        src = _sources(url)
        lost = sorted(x for x in approved if src.get(x) != "catalog")
        assert lost == [], f"{len(lost)} switched dishes went back to relabel_pending"
        # a later approvals file with another row adds it and keeps every old row
        extra = {"dish_id": "T-X9/new", "label_version": "relabel-v2.4", "draft_sha256": "a" * 64,
                 "sheet_sha256": "b" * 64, "approved_at": "2026-12-27T00:00:00+00:00"}
        _load_approvals(url, [extra], tmp_path_factory.mktemp("append2") / "staging")
        ids = {r[0] for r in _rows(url, "select dish_id from raw.composition_draft_approvals")}
        assert ids == {r[0] for r in before} | {"T-X9/new"}
    finally:
        _drop(base["admin"], name)


def test_asian_share_is_rounded_up():
    """AC-11-56 "at least 6 of every 10 sampled rows" (coordinator decision 2026-12-27, review finding 3): the
    Asian share is ceil(0.6 n), so a 2-row sample takes 2 Asian dishes when the pool has them; 10 rows keep 6."""
    import math

    cd = _cd()
    cands = _candidates()
    for n in range(1, 11):
        need = math.ceil(0.6 * n)
        for seed in range(10):
            got = cd.sample_rows(cands, n, seed)
            asian = [r for r in got if r["region"] in cd.ASIAN_REGIONS]
            assert len(got) == n
            assert len(asian) >= need, (n, seed, len(asian), need)
            assert 2 * sum(1 for r in asian if r["region"] == "China") >= len(asian), (n, seed)


def _all_with_real_publish(url: str, staging: Path, external: Path, monkeypatch) -> str:
    """`flavor-pipeline all --skip-fetch` with stage, migrate, load, dbt and the mart exports replaced (the database
    is already built), and the real publish and run report. Returns run_report.md."""
    from flavor_pipeline import cli

    staging.mkdir(parents=True, exist_ok=True)
    external.mkdir(parents=True, exist_ok=True)
    (staging / "dq_report.json").write_text(json.dumps({
        "run_id": "t264", "started_at": "2026-12-27T00:00:00+00:00", "inputs": {}, "outputs": {},
        "fetch_failures": []}), encoding="utf-8")
    monkeypatch.setenv("FH_STAGING_DIR", str(staging))
    monkeypatch.setenv("FH_EXTERNAL_DIR", str(external))
    monkeypatch.setattr(cli, "_stage", lambda cfg, args, skip_fetch: True)
    monkeypatch.setattr(cli, "_migrate", lambda u: None)
    monkeypatch.setattr(cli, "_load", lambda u, cfg: None)
    monkeypatch.setattr("flavor_pipeline.dbt.run_dbt", lambda args, u: 0)
    monkeypatch.setattr("flavor_pipeline.report.write_dq_report", lambda u, out: out / "dq_summary.md")
    monkeypatch.setattr("flavor_pipeline.report.export_marts", lambda u, out: {})
    assert cli.main(["all", "--skip-fetch", "--database-url", url]) == 0
    return (staging / "run_report.md").read_text(encoding="utf-8")


def _has_count(md: str, word: str, n: int) -> bool:
    import re

    tok = re.compile(rf"(?<![\d,.]){n:,}(?![\d,.])")
    return any(word in ln.lower() and tok.search(ln) for ln in md.splitlines())


def _rule_count(md: str, rule: str, n: int) -> bool:
    import re

    return re.search(rf"(?<![\w]){rule}(?![\w])\W{{0,6}}{n:,}(?![\d,.])", md) is not None


def _expected_report_counts(url: str, pending_before: list[str]) -> tuple[int, int, dict[str, int]]:
    src = _sources(url)
    switched = [d for d in pending_before if src.get(d) == "catalog"]
    still = sum(1 for s in src.values() if s == "relabel_pending")
    visible = {r: 0 for r in sc.RULES}
    for _dish, rule, status in _rows(url, "select dish_id, rule, status::text from public.dish_dietary "
                                      "where dish_id = any(%s)", (switched,)):
        visible[rule] += status in PERMISSIVE
    return len(switched), still, visible


def test_run_report_states_switched_pending_and_per_rule_counts(base, passed, tmp_path_factory, monkeypatch):
    """AC-11-56 Report (coordinator decision 2026-12-27, review finding 4): the run report itself (run_report.md),
    not only the log, states the number switched, the number still relabel_pending and, per rule, the switched
    dishes visible to a user with only that rule."""
    name, url = _new_db(base["admin"], "report", template=base["name"])
    try:
        _load_approvals(url, passed[1], tmp_path_factory.mktemp("report_stg") / "staging")
        assert run_dbt(["build", "--exclude", *RUN_ALONE], url) == 0
        tmp = tmp_path_factory.mktemp("report_run")
        md = _all_with_real_publish(url, tmp / "staging", tmp / "external", monkeypatch)
        n_switched, n_pending, visible = _expected_report_counts(url, base["pending"])
        assert n_switched > 0 and n_pending > 0
        assert _has_count(md, "switched", n_switched), f"no 'switched' line with {n_switched} in the run report"
        assert _has_count(md, "pending", n_pending), f"no 'pending' line with {n_pending} in the run report"
        missing = [r for r, n in visible.items() if not _rule_count(md, r, n)]
        assert missing == [], f"per-rule visible counts missing from the run report: {missing}"
    finally:
        _drop(base["admin"], name)


def test_run_report_counts_flagged_dishes_still_pending(base, passed, tmp_path_factory, monkeypatch):
    """AC-11-56 Report (rewritten 2026-12-27): of the dishes still relabel_pending, the run report states the number
    flagged by the label-composition check (the 4 flagged dishes of the scenario, all still pending)."""
    name, url = _new_db(base["admin"], "reportflag", template=base["name"])
    try:
        _load_approvals(url, passed[1], tmp_path_factory.mktemp("reportflag_stg") / "staging")
        assert run_dbt(["build", "--exclude", *RUN_ALONE], url) == 0
        tmp = tmp_path_factory.mktemp("reportflag_run")
        md = _all_with_real_publish(url, tmp / "staging", tmp / "external", monkeypatch)
        src = _sources(url)
        still_flagged = sum(1 for d in FLAGGED if src.get(d) == "relabel_pending")
        assert still_flagged == len(FLAGGED)
        assert _has_count(md, "flagged", still_flagged), \
            f"no 'flagged' line with {still_flagged} in the run report"
    finally:
        _drop(base["admin"], name)


def test_run_report_says_0_switched_when_none_switch(base, tmp_path_factory, monkeypatch):
    """AC-11-56 Report (coordinator decision 2026-12-27): with no approvals the run report still has the switched
    line, with 0, and the still-pending count."""
    name, url = _new_db(base["admin"], "report0", template=base["name"])
    try:
        tmp = tmp_path_factory.mktemp("report0_run")
        md = _all_with_real_publish(url, tmp / "staging", tmp / "external", monkeypatch)
        n_switched, n_pending, _ = _expected_report_counts(url, base["pending"])
        assert n_switched == 0
        assert _has_count(md, "switched", 0), "no '0 switched' line in the run report"
        assert _has_count(md, "pending", n_pending), f"no 'pending' line with {n_pending} in the run report"
    finally:
        _drop(base["admin"], name)


DRAFT_BREAKS = {
    "permissive_draft_status": ("update intermediate.int_dietary_derived_draft set status = 'compatible' "
                                "where dish_id = %s and rule = 'vegan'", (sc.PLAIN,)),
    "incomplete_draft": ("delete from intermediate.int_composition_draft where dish_id = %s", (sc.PLAIN,)),
    "draft_relation_outside_intermediate": (
        "create table marts.leaked_composition_draft as select * from intermediate.int_composition_draft", ()),
}


@pytest.mark.parametrize("case", sorted(DRAFT_BREAKS))
def test_standalone_publish_runs_the_draft_error_tests(base, case, capsys):
    """AC-11-55, AC-11-56 (coordinator decision 2026-12-27, safety review finding 3): `flavor-pipeline publish` on
    its own runs the draft error tests (draft statuses only unknown / not_compatible, one complete draft row per
    pending dish, draft relations only in intermediate) before it writes; a broken draft exits non-zero and
    leaves the app tables unchanged."""
    from flavor_pipeline import cli

    name, url = _new_db(base["admin"], "pubgate", template=base["name"])
    try:
        before = _rows(url, "select dish_id, source, flavour_grammar::text from public.dishes order by dish_id")
        stmt, params = DRAFT_BREAKS[case]
        with psycopg.connect(url, autocommit=True) as c:
            c.execute(stmt, params)
        assert cli.main(["publish", "--database-url", url]) == 1, f"publish went ahead with a {case}"
        after = _rows(url, "select dish_id, source, flavour_grammar::text from public.dishes order by dish_id")
        assert after == before
    finally:
        _drop(base["admin"], name)


# ------------------------------------------------------------------------------- sheet split (2026-12-27, option B)

FLAGGED_COMMON = "T-2/alt"  # made flagged below: label "with shrimp", its draft (curry sauce, fish balls) has none


def test_a_flagged_common_is_on_sheet_1_but_never_switches(base, tmp_path_factory):
    """AC-11-56 Label-composition check (coordinator default 2026-12-27): a flagged common is still on sheet 1 as (1),
    with its `label_warn`, and is counted in the first lines; on a passed sheet it gets no approval row and stays
    relabel_pending, while the other commons switch."""
    cd = _cd()
    name, url = _new_db(base["admin"], "flagcommon", template=base["name"])
    try:
        with psycopg.connect(url, autocommit=True) as c:
            assert c.execute("update raw.relabel_dishes set variant_label = 'with shrimp' where dish_id = %s",
                             (FLAGGED_COMMON,)).rowcount == 1
        _rebuild_and_publish(url)
        d = tmp_path_factory.mktemp("flagcommon") / cd.DRAFT_DIR
        path = Path(cd.write_sheet(url, d, seed=SEED))
        pre, _, rows = sc.split_sheet(path)
        by_id = {r["dish_id"]: r for r in rows}
        assert FLAGGED_COMMON in by_id, "a flagged common stays on sheet 1"
        assert "shrimp" in by_id[FLAGGED_COMMON]["label_warn"].lower()
        assert set(by_id) & FLAGGED == set()
        assert len(by_id) == len(sc.PENDING_COMMONS) + cd.SAMPLE_SIZE
        tok = _number_token(len(FLAGGED) + 1)
        assert any("exclud" in ln.lower() and tok.search(ln) for ln in pre), "the flagged count must include the common"
        # #355 (AC-11-56 Owner review): the owner's `ok` on the flagged common's own row is a per-dish approval; it
        # never gets a `sheet` row. Marked `ok` it switches through its `owner_review` row only; left unmarked it does
        # not switch (and the sheet-wide pass fails, so only the other `ok` rows switch, per dish).
        sc.write_marked(path)
        approvals, _ = _gate(d, url)
        kinds = {(r["dish_id"], r.get("approval_kind", "sheet")) for r in approvals}
        assert (FLAGGED_COMMON, "sheet") not in kinds, "a flagged common must not get a `sheet` approval row"
        assert set(sc.PENDING_COMMONS) - {FLAGGED_COMMON} <= {r["dish_id"] for r in approvals}
        assert {r["dish_id"] for r in approvals} & FLAGGED == set()
        sc.write_marked(path, verdicts={FLAGGED_COMMON: ""})
        unmarked, _ = _gate(d, url)
        assert FLAGGED_COMMON not in {r["dish_id"] for r in unmarked}
        _load_approvals(url, unmarked, tmp_path_factory.mktemp("flagcommon_stg") / "staging")
        _rebuild_and_publish(url)
        src = _sources(url)
        assert src[FLAGGED_COMMON] == "relabel_pending"
        assert all(src[x] == "catalog" for x in set(sc.PENDING_COMMONS) - {FLAGGED_COMMON})
        assert all(src[x] == "relabel_pending" for x in FLAGGED)
    finally:
        _drop(base["admin"], name)


@pytest.mark.parametrize("where", ["sampled_row", "off_sheet"])
def test_a_dish_flagged_after_the_sheet_passed_gets_no_approval(base, passed, tmp_path_factory, where):
    """AC-11-56 Switch [safety]: the gate runs the label-composition check again on the current drafts at switch
    time. A dish that becomes flagged after sheet 1 passed (its version_note now names peanut; its draft grammar and
    draft_sha256 are unchanged, so the sheet still matches) gets no approval row and does not switch."""
    cd = _cd()
    approved = {r["dish_id"] for r in passed[1]}
    on_sheet = set(_sampled_ids(passed[0] / cd.SHEET_FILE))
    pool = sorted(approved & on_sheet - FLAGGED) if where == "sampled_row" else sorted(
        approved - on_sheet - set(sc.PENDING_COMMONS) - FLAGGED)
    assert pool, f"no approved {where} dish in the scenario"
    target = pool[0]
    name, url = _new_db(base["admin"], f"late{where[:3]}", template=base["name"])
    try:
        sha_before = _drafts(url)[target][1]
        with psycopg.connect(url, autocommit=True) as c:
            assert c.execute("update raw.relabel_dishes set version_note = 'Served with a peanut dip.' "
                             "where dish_id = %s", (target,)).rowcount == 1
        _rebuild_and_publish(url)
        assert _drafts(url)[target][1] == sha_before, "the scenario needs an unchanged draft_sha256"
        d = _copy_dir(passed[0], tmp_path_factory.mktemp(f"late_{where}") / cd.DRAFT_DIR)
        approvals, _ = _gate(d, url)
        got = {r["dish_id"] for r in approvals}
        assert target not in got, f"a dish flagged after the sheet passed got an approval ({where})"
        assert got & FLAGGED == set()
        _load_approvals(url, approvals, tmp_path_factory.mktemp(f"late_{where}_stg") / "staging")
        _rebuild_and_publish(url)
        assert _sources(url)[target] == "relabel_pending"
    finally:
        _drop(base["admin"], name)


def test_a_draft_changed_off_the_sheet_before_the_gate_gets_no_approval_and_does_not_switch(base, passed,
                                                                                            tmp_path_factory):
    """AC-11-56 Fail [safety] (review-correctness round 3, finding 1): sheet 1 was written and marked all `ok`; then a
    corrected relabel changed the draft of a dish that is NOT on the sheet, and only then did the gate run. No sheet
    ever covered the new draft, so the gate writes no approval for that dish (on any hash) and it stays
    relabel_pending; the dishes whose current hash equals the hash saved in drafts.csv when the sheet was written are
    approved on that hash and switch (coordinator brief 2026-12-27). The flag re-check is kept (no flagged row)."""
    cd = _cd()
    approved = {r["dish_id"] for r in passed[1]}
    on_sheet = set(_sampled_ids(passed[0] / cd.SHEET_FILE))
    target = sorted(approved - on_sheet - set(sc.PENDING_COMMONS) - FLAGGED)[0]
    name, url = _new_db(base["admin"], "offsheet", template=base["name"])
    try:
        sha_before = _drafts(url)[target][1]
        with psycopg.connect(url, autocommit=True) as c:
            assert c.execute("update raw.relabel_dishes set flavour_grammar = %s::jsonb where dish_id = %s",
                             (CORRECTED, target)).rowcount == 1
        _rebuild_and_publish(url)
        current = _drafts(url)
        assert current[target][1] != sha_before, "the scenario needs a changed draft_sha256"
        d = _copy_dir(passed[0], tmp_path_factory.mktemp("offsheet") / cd.DRAFT_DIR)  # sheet + drafts.csv of then
        rows, _ = _gate(d, url)
        got = {r["dish_id"]: r["draft_sha256"] for r in rows}
        assert target not in got, f"{target} approved on a draft no sheet covered ({got.get(target, '')[:8]}...)"
        assert set(got) == approved - {target}
        assert all(h == current[i][1] for i, h in got.items())
        assert set(got) & FLAGGED == set()
        _load_approvals(url, rows, tmp_path_factory.mktemp("offsheet_stg") / "staging")
        _rebuild_and_publish(url)
        src = _sources(url)
        assert src[target] == "relabel_pending"
        assert all(src[x] == "catalog" for x in approved - {target})
    finally:
        _drop(base["admin"], name)


# ------------------------------------------------------------------ #420 AC-11-104 (f): not built yet, built schema
# The undefined-column carve-out (42703) and the built-schema check on a real database: the error message is the one
# Postgres writes, so the tests assume nothing about how the gate maps it to a relation. The 42P01 carve-out with a
# stubbed read and the stop cases are in test_composition_draft_417.py; its folder and helpers are reused here.


def _rename_column(url: str, table: str, column: str) -> None:
    """A built relation without `column` (renamed away): the state of a live database before the `dbt build` of a PR
    whose gate reads a column that only that build creates (AC-11-104 When it happens (2))."""
    schema, name = table.split(".")
    with psycopg.connect(url, autocommit=True) as c:
        c.execute(sql.SQL("alter table {}.{} rename column {} to {}").format(
            sql.Identifier(schema), sql.Identifier(name), sql.Identifier(column),
            sql.Identifier(f"{column}_not_built")))


def _read_error(url: str) -> psycopg.Error:
    """The error the gate's drafts read raises on `url` (the test's precondition)."""
    cd = _cd()
    with pytest.raises(psycopg.Error) as e:
        cd.state_from_db(url)
    return e.value


@pytest.fixture
def clone420(base):
    name, url = _new_db(base["admin"], "c420", template=base["name"])
    try:
        yield url
    finally:
        _drop(base["admin"], name)


def test_420_built_schema_draft_read_triggers_no_carve_out(base, sheet, tmp_path):
    """AC-11-104 (f) Built-schema check: after a full `dbt build` on the CI fixture database the gate's drafts read
    raises neither 42P01 nor 42703, and the gate on a folder with a sheet reports neither `draft_not_built` nor
    `database_required` nor `database_unavailable`. A typo in a relation or column name the gate reads cannot hide
    behind the carve-out."""
    cd = _cd()
    try:
        cd.state_from_db(base["url"])
    except (psycopg.errors.UndefinedTable, psycopg.errors.UndefinedColumn) as e:
        pytest.fail(f"the drafts read raised {type(e).__name__} ({e.sqlstate}) on a built schema: {e}")
    d = _copy_dir(sheet[0], tmp_path / cd.DRAFT_DIR)
    _, step = cd.gate(d, database_url=base["url"])
    assert step.notes.get("status") not in ("draft_not_built", "database_required"), step.notes
    assert "database_unavailable" not in step.notes, step.notes


def test_420_undefined_column_on_a_draft_model_is_draft_not_built(clone420, monkeypatch, tmp_path, capsys):
    """AC-11-104 (f) carve-out for 42703: a built `marts.dim_dish` (a draft model) without a column the drafts read
    selects. `flavor-pipeline stage` exits 0 and stages 0 approval rows and the verdict rows; the gate's status is
    `draft_not_built`, and one line naming the relation and the column is in the notes, the run report and the
    printed output."""
    from test_composition_draft_417 import (
        _assert_staged_without_approvals,
        _gate_notes,
        _stage,
        assert_not_built_reported,
    )

    relation, column = "marts.dim_dish", "flavour_grammar_relabel"
    _rename_column(clone420, relation, column)
    err = _read_error(clone420)
    assert isinstance(err, psycopg.errors.UndefinedColumn), f"precondition: expected 42703, got {err.sqlstate}: {err}"
    capsys.readouterr()
    code, staging = _stage(monkeypatch, tmp_path, clone420)
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert code == 0, f"a missing column on a draft model must not stop stage (AC-11-104 (f))\n{text[-3000:]}"
    _assert_staged_without_approvals(staging, status="draft_not_built")
    notes = _gate_notes(staging)
    assert_not_built_reported(notes, notes, text, relation, column)


def test_420_undefined_column_outside_the_draft_models_stops(clone420, monkeypatch, tmp_path, capsys):
    """AC-11-104 (f): a missing column on a relation outside the draft-model set (here the migration-built
    `raw.composition_owner_reviews`, which the drafts read also reads) is not the carve-out: `stage` prints the
    `database_required` line and exits non-zero, still staging 0 approval rows and the verdict rows."""
    from test_composition_draft_417 import _assert_staged_without_approvals, _is_required_line, _stage

    _rename_column(clone420, "raw.composition_owner_reviews", "verdict")
    err = _read_error(clone420)
    assert isinstance(err, psycopg.errors.UndefinedColumn), f"precondition: expected 42703, got {err.sqlstate}: {err}"
    capsys.readouterr()
    code, staging = _stage(monkeypatch, tmp_path, clone420)
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert code != 0, f"a missing column outside the draft models must stop stage (AC-11-104 (f))\n{text[-3000:]}"
    assert any(_is_required_line(ln) for ln in text.splitlines()), f"no `database_required` line:\n{text[-3000:]}"
    _assert_staged_without_approvals(staging)


def test_420_fresh_database_missing_draft_model_is_draft_not_built(test_db, monkeypatch, tmp_path, capsys):
    """AC-11-104 (f) carve-out for 42P01 on a real fresh database (migrated, never built): `stage` exits 0, stages
    0 approval rows and the verdict rows, status `draft_not_built`, and one line naming the missing draft model (the
    relation Postgres names) in the notes, the run report and the printed output."""
    from test_composition_draft_417 import (
        _assert_staged_without_approvals,
        _gate_notes,
        _stage,
        assert_not_built_reported,
    )

    cd = _cd()
    migrate(test_db)
    err = _read_error(test_db)
    assert isinstance(err, psycopg.errors.UndefinedTable), f"precondition: expected 42P01, got {err.sqlstate}: {err}"
    m = re.search(r'relation "([^"]+)" does not exist', err.diag.message_primary or str(err))
    relation = m.group(1) if m else None
    assert relation in cd.DRAFT_MODELS, f"precondition: {err} names no draft model"
    capsys.readouterr()
    code, staging = _stage(monkeypatch, tmp_path, test_db)
    out = capsys.readouterr()
    text = out.out + "\n" + out.err
    assert code == 0, text[-3000:]
    _assert_staged_without_approvals(staging, status="draft_not_built")
    notes = _gate_notes(staging)
    assert_not_built_reported(notes, notes, text, relation)
