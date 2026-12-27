"""#264: the owner's spot check of the draft composition and the switch to `catalog` (AC-11-56 [safety], AC-11-53).

One throwaway database with the synthetic delivery of draft_scenario.py (134 relabel_pending dishes, 4 pending
commons, four label-check hits, a draft with no body item and a dish with no country), built and published. Then:

- Sheet (`composition_draft.write_sheet(url, draft_dir, seed=...)`, the `sheet` command; owner decision 2026-12-26
  relayed by the coordinator): `spot_check_composition.csv` with about 10 rows (`SAMPLE_SIZE = 10`), one per dish:
  the 4 pending commons, every label-check hit (variant_label, `<variant>` part of the id, and version_note), then a
  seeded sample (`sample_rows(candidates, n, seed)`, weighted to Asian regions, not region-proportional) to make up
  10; forced rows above 10 are all kept. The named columns; `hidden_found` for fish sauce, oyster sauce, shrimp
  paste, sesame; the 13 draft statuses; `draft_sha256` of the current draft; empty verdict and note; a preamble
  that lists the hidden forms per rule; seeded and repeatable. The command prints counts only.
- Gate (`composition_draft.gate(draft_dir)`): approves nothing on a missing, incomplete, failing or edited sheet, or
  one missing a required row; a passing sheet approves exactly the pending dishes with a known structure and a
  country, with `label_version`, `draft_sha256`, `sheet_sha256` and `approved_at` filled.
- Switch: approvals loaded into `raw.composition_draft_approvals` through the staging file
  `composition_draft_approvals.csv` and `load`; after `dbt build` and publish exactly the approved dishes are
  `source = catalog`, with the draft grammar and with ingredient and dietary rows equal to their draft rows; other
  fields unchanged; the shown common version moves to each of the 4 commons (AC-11-53); every dish that was catalog
  before keeps byte-identical rows (AC-11-43); switched dishes have only unknown / not_compatible (coordinator
  default Q1, kept in one test); an approval whose draft changed since, or whose label_version differs, does not
  switch its dish.

Synthetic fixture data only.
"""

import csv
import json
import os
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


# ------------------------------------------------------------------------------- constants and the sheet


def test_sheet_names_and_location():
    """AC-11-56: the sheet is `spot_check_composition.csv` in the git-ignored `data/external/composition_draft/`."""
    cd = _cd()
    assert cd.DRAFT_DIR == "composition_draft"
    assert cd.SHEET_FILE == "spot_check_composition.csv"


def test_sheet_has_about_10_rows_one_per_pending_dish(base, sheet):
    """AC-11-56 (owner decision 2026-12-26, relayed by the coordinator): about 10 rows (SAMPLE_SIZE = 10): the forced
    rows (4 pending commons + every label-check hit) topped up by a seeded sample to SAMPLE_SIZE; one per dish, only
    pending dishes (134 here)."""
    cd = _cd()
    assert cd.SAMPLE_SIZE == 10
    _, path = sheet
    assert path.name == "spot_check_composition.csv"
    _, _, rows = sc.split_sheet(path)
    ids = [r["dish_id"] for r in rows]
    forced = set(sc.PENDING_COMMONS) | {sc.LABEL_HIT, sc.NOTE_HIT}
    assert forced <= set(ids)
    forced_in_sheet = set(sc.PENDING_COMMONS) | {r["dish_id"] for r in rows if r["label_warn"].strip()}
    assert len(ids) == max(cd.SAMPLE_SIZE, len(forced_in_sheet))
    assert len(ids) == len(set(ids))
    assert set(ids) <= set(base["pending"])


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


def test_sheet_holds_every_label_check_hit_including_version_note(sheet):
    """AC-11-56, AC-11-51: the label-composition check runs on pending dishes against their draft (variant_label, the
    <variant> part of the id and version_note); every listed dish is in the sheet with `label_warn` naming the term."""
    _, _, rows = sc.split_sheet(sheet[1])
    by_id = {r["dish_id"]: r for r in rows}
    assert sc.LABEL_HIT in by_id and "shrimp" in by_id[sc.LABEL_HIT]["label_warn"].lower()
    assert sc.NOTE_HIT in by_id and "peanut" in by_id[sc.NOTE_HIT]["label_warn"].lower()
    if sc.PLAIN in by_id:
        assert by_id[sc.PLAIN]["label_warn"].strip() == ""
    if "T-7/egg" in by_id:
        assert "egg" not in by_id["T-7/egg"]["label_warn"].lower(), "egg is in the T-7/egg draft"


def test_sheet_hidden_found_flags_hidden_ingredients(sheet):
    """AC-11-56: `hidden_found` lists every hidden form or may-contain term the draft matches, with its rule (fish
    sauce, shrimp paste, oyster sauce, and every peanut, tree nut and sesame term); blank for a plain draft."""
    _, _, rows = sc.split_sheet(sheet[1])
    by_id = {r["dish_id"]: r for r in rows}
    shrimp = by_id.get(sc.SHRIMP_PASTE)
    fish = by_id.get(sc.FISH_SAUCE)
    assert shrimp is not None and fish is not None, "T-N1/ref and T-N2/ref are needed in the sheet for this test"
    assert "shrimp paste" in shrimp["hidden_found"] and "shellfish" in shrimp["hidden_found"]
    assert "fish sauce" in fish["hidden_found"] and "fish" in fish["hidden_found"]
    assert "sesame" in fish["hidden_found"]
    if sc.OYSTER_SAUCE in by_id:
        assert "oyster sauce" in by_id[sc.OYSTER_SAUCE]["hidden_found"]
    if sc.PLAIN in by_id:
        assert by_id[sc.PLAIN]["hidden_found"].strip() == ""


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
    """AC-11-56: the same seed gives the same sheet; another seed keeps every required row."""
    cd = _cd()
    a = Path(cd.write_sheet(base["url"], tmp_path / "a", seed=SEED))
    b = Path(cd.write_sheet(base["url"], tmp_path / "b", seed=SEED))
    c = Path(cd.write_sheet(base["url"], tmp_path / "c", seed=SEED + 1))
    assert sc.split_sheet(a) == sc.split_sheet(b)
    ids_c = {r["dish_id"] for r in sc.split_sheet(c)[2]}
    assert set(sc.PENDING_COMMONS) | {sc.LABEL_HIT, sc.NOTE_HIT} <= ids_c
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
        assert len(rows) == cd.SAMPLE_SIZE
        text = "".join(pre).lower()
        assert "asian" in text and "fewer" in text
    finally:
        _drop(base["admin"], name)


def test_sheet_includes_a_famous_pending_italian_dish(base, tmp_path):
    """AC-11-56 (coordinator 2026-12-26): when a pending Italian dish has the highest pop_global of the pending US,
    French and Italian dishes, the sheet holds it (pop_global read from the published catalog).

    The shared fixture forces 8 of the 10 rows (4 commons + 4 label-check hits), leaving n = 2 sampled rows, and
    ceil(0.6 x 2) = 2 must be Asian, so no famous row fits. This copy clears the label text of three hits (T-N1, T-N2
    variant_label; T-L2 version_note) so that 5 rows are forced and n = 5 (3 Asian, room for the famous rows)."""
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


def test_sheet_keeps_every_forced_row_when_they_exceed_10(base, tmp_path):
    """AC-11-56 (owner decision 2026-12-26): when the 4 commons and the label-check hits exceed 10 rows, the sheet
    holds them all (no cap below the forced set) and no sampled row is added. Here 12 bulk dishes get a version_note
    naming peanut, which their drafts lack."""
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
        rows = sc.split_sheet(path)[2]
        ids = {r["dish_id"] for r in rows}
        forced = set(sc.PENDING_COMMONS) | {sc.LABEL_HIT, sc.NOTE_HIT} | set(flagged)
        assert forced <= ids
        assert ids == set(sc.PENDING_COMMONS) | {r["dish_id"] for r in rows if r["label_warn"].strip()}
    finally:
        _drop(base["admin"], name)


# ------------------------------------------------------------------------------- the gate


def _gate(d: Path):
    rows, step = _cd().gate(d)
    return rows, step


def test_gate_approves_nothing_without_a_sheet(tmp_path):
    rows, _ = _gate(tmp_path / "empty")
    assert rows == []


def test_gate_approves_nothing_on_the_unmarked_sheet(sheet, tmp_path):
    d = _copy_dir(sheet[0], tmp_path / "unmarked")
    assert _gate(d)[0] == []


def test_gate_approves_nothing_with_one_unmarked_row(sheet, tmp_path):
    d = _copy_dir(sheet[0], tmp_path / "incomplete")
    path = d / _cd().SHEET_FILE
    sc.write_marked(path, verdicts={sc.PLAIN: ""} if sc.PLAIN in {r["dish_id"] for r in sc.split_sheet(path)[2]}
                    else {sc.LABEL_HIT: ""})
    assert _gate(d)[0] == []


def test_gate_approves_nothing_with_one_wrong_row(sheet, tmp_path):
    """AC-11-56: pass = zero `wrong`; one wrong row (a false compatible) stops every dish."""
    d = _copy_dir(sheet[0], tmp_path / "wrong")
    sc.write_marked(d / _cd().SHEET_FILE, verdicts={sc.LABEL_HIT: "wrong"})
    assert _gate(d)[0] == []


def test_gate_approves_nothing_on_an_edited_draft_sha(sheet, tmp_path):
    """AC-11-56: every row's draft_sha256 must still equal the draft; an edited sheet row approves nothing."""
    d = _copy_dir(sheet[0], tmp_path / "edited")

    def edit(rows):
        rows[0]["draft_sha256"] = "0" * 64

    sc.write_marked(d / _cd().SHEET_FILE, edit=edit)
    assert _gate(d)[0] == []


def test_gate_approves_nothing_when_a_required_row_is_missing(sheet, tmp_path):
    """AC-11-56: the sheet must have at least the required rows: without a pending common it does not pass."""
    d = _copy_dir(sheet[0], tmp_path / "missing")

    def edit(rows):
        rows[:] = [r for r in rows if r["dish_id"] != "T-2/alt"]

    sc.write_marked(d / _cd().SHEET_FILE, edit=edit)
    assert _gate(d)[0] == []


@pytest.fixture(scope="module")
def passed(base, sheet, tmp_path_factory):
    """A complete sheet marked all `ok`: (draft_dir, gate rows)."""
    d = _copy_dir(sheet[0], tmp_path_factory.mktemp("passed") / "composition_draft")
    sc.write_marked(d / _cd().SHEET_FILE)
    rows, _ = _gate(d)
    return d, rows


def test_gate_approves_every_pending_dish_with_known_structure_and_a_country(base, passed):
    """AC-11-56: one approval row per pending dish whose draft has is_structure_known and a country; never the draft
    with no body item or the dish with no country."""
    _, rows = passed
    drafts, countries = _drafts(base["url"]), _countries(base["url"])
    expected = {d for d, v in drafts.items() if v[2] and countries.get(d)}
    got = [r["dish_id"] for r in rows]
    assert len(got) == len(set(got))
    assert set(got) == expected
    assert sc.NO_BODY not in got and sc.NO_COUNTRY not in got
    assert set(sc.PENDING_COMMONS) <= set(got)


def test_gate_approval_rows_carry_the_draft_and_the_sheet(base, passed):
    """AC-11-56, spec rule 4: label_version and draft_sha256 of the current draft, sheet_sha256 of the marked sheet,
    approved_at; none blank."""
    d, rows = passed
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
    raw.composition_draft_approvals with the named columns."""
    from flavor_pipeline import load as ld
    from flavor_pipeline import run

    cd = _cd()
    assert run.OUT.get("composition_draft_approvals") == "composition_draft_approvals.csv"
    assert list(cd.APPROVAL_COLUMNS) == APPROVAL_COLUMNS
    t = next((t for t in ld.TABLES if t.table == "composition_draft_approvals"), None)
    assert t is not None and list(t.columns) == APPROVAL_COLUMNS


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
    assert (sc.SHRIMP_PASTE, "shellfish_free", "not_compatible") in switched["after"]["diet"]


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
    not only the changed one."""
    assert sc.SHRIMP_PASTE in _sheet_ids(sheet)
    approved = {r["dish_id"] for r in passed[1]}
    assert sc.SHRIMP_PASTE in approved and len(approved) > 1
    src = _changed(base, passed, tmp_path_factory, "sheetwide",
                   "update raw.relabel_dishes set flavour_grammar = %s::jsonb where dish_id = %s",
                   (CORRECTED, sc.SHRIMP_PASTE))
    switched = sorted(d for d in base["pending"] if src.get(d) == "catalog")
    assert switched == [], f"{len(switched)} dishes of the sheet switched although {sc.SHRIMP_PASTE} changed"


def test_a_wrong_row_flipped_to_ok_after_its_draft_changed_switches_nothing(base, sheet, tmp_path_factory):
    """AC-11-56 Fail [safety], the review scenario: the sheet has one `wrong` row (nothing switches); research
    corrects that dish (its draft changes); the owner flips the row to `ok` without writing a fresh sheet. The
    sheet no longer describes the current drafts, so no pending dish switches."""
    cd = _cd()
    d = _copy_dir(sheet[0], tmp_path_factory.mktemp("flip") / cd.DRAFT_DIR)
    path = d / cd.SHEET_FILE
    assert sc.LABEL_HIT in _sheet_ids(sheet)
    sc.write_marked(path, verdicts={sc.LABEL_HIT: "wrong"})
    assert _gate(d)[0] == []
    name, url = _new_db(base["admin"], "flip", template=base["name"])
    try:
        with psycopg.connect(url, autocommit=True) as c:
            assert c.execute("update raw.relabel_dishes set flavour_grammar = %s::jsonb where dish_id = %s",
                             (CORRECTED, sc.LABEL_HIT)).rowcount == 1
        sc.write_marked(path)  # the owner sets the wrong row to ok; no fresh sheet
        rows, _ = _gate(d)
        _load_approvals(url, rows, tmp_path_factory.mktemp("flip_stg") / "staging")
        _rebuild_and_publish(url)
        src = _sources(url)
        switched = sorted(x for x in base["pending"] if src.get(x) == "catalog")
        assert switched == [], f"{len(switched)} dishes switched on a sheet whose wrong dish changed afterwards"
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
