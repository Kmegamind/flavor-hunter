"""#258: the load step for the relabelled catalog (rubric v2.3 + v2.4).

AC-11-42 (frozen field list, types, enums, ranges, provenance), AC-11-44 (version rows `<concept>/<variant>`, new
dishes), AC-11-46 load side (resumable by dish id + rubric version; staged CSVs from outside the repo; the
delivery's sha256 manifest is checked before anything is loaded), AC-11-50 (one row per dish id in the delivered
file). Catalog placement, `<dim>_v1`, hidden-by-default and newest-wins: test_relabel_catalog_safety.py.

Contract these tests assume (proposed by the test writer, see .agent-handoff/258/tests.md):

- module `flavor_pipeline.relabel` with `RelabelError(RuntimeError)`,
  `check_files(dishes, sources, manifest) -> {qualified table: data rows}` (every file check, no database) and
  `load_relabel(url, dishes, sources, manifest) -> {qualified table: rows in the table}`;
- raw tables `raw.relabel_dishes` and `raw.relabel_flavour_sources`, columns named as in the delivered CSVs;
- CLI `flavor-pipeline load-relabel --dishes <csv> --sources <csv> --manifest <file> [--database-url URL]`.

The fixture (fixtures/relabel/) is invented; only its header is the real delivery header.
"""

import csv
import json
import re
import subprocess
from decimal import Decimal
from pathlib import Path

import psycopg
import pytest
from conftest import (
    RELABEL_DISHES,
    RELABEL_FIXTURE,
    RELABEL_MANIFEST,
    RELABEL_SOURCES,
    STAGING_FIXTURES,
    make_relabel_delivery,
)

from flavor_pipeline.database import REPO_ROOT
from flavor_pipeline.migrate import MIGRATIONS_DIR, migrate

# A URL nothing listens on: a refusal that names the file proves the check ran before any connection.
NO_DATABASE = "postgresql://fh_nobody@127.0.0.1:9/fh_no_database"
DISHES_TABLE = "raw.relabel_dishes"
SOURCES_TABLE = "raw.relabel_flavour_sources"
AUDIT_COLUMNS = {"changed_fields_v24", "selection_v24"}  # plus every column starting with v23_
DIMS = ["sweet", "salty", "sour_citrus", "sour_ferment", "umami", "richness", "chili_heat", "warm_earthy_spice",
        "herbaceous_green", "allium_pungent", "hardness", "elasticity", "fracturability", "adhesiveness_viscosity",
        "serving_temp", "funky_ferment", "bitter"]
ENUMS = ["pattern", "carrier", "crisp_element", "main_ingredient", "main_seasoned", "eat_format", "funk_type"]
SCALES = ["sauce_amount", "sauce_thickness", "crisp_strength"]
SOURCES = ["citrusy", "fruity", "herbal", "roasted_smoky", "spicy_warm", "nutty", "mushroom", "caramel", "cheesy",
           "dairy_cream", "coconut", "numbing", "marine", "fermented_bean", "pickled", "pungent_funk"]


def _rl():
    try:
        from flavor_pipeline import relabel
    except ImportError as e:
        pytest.fail(f"flavor_pipeline.relabel (the #258 load step) does not exist yet: {e}")
    return relabel


def _rows(path: Path) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def _set(dish_id: str, **values: str):
    """An edit for make_relabel_delivery: set fields on one row."""
    def edit(header, rows):
        hit = [r for r in rows if r["dish_id"] == dish_id]
        assert hit, dish_id
        hit[0].update(values)
    return edit


# ------------------------------------------------------------------------------------------ fixture guards


def test_fixture_keeps_the_delivery_header_and_covers_the_spec():
    """Guard on the fixture itself: real 111-column header, both rubric versions, a concept with two versions and one
    common version, new dishes, and every v2.4 enum value."""
    with (RELABEL_FIXTURE / RELABEL_DISHES).open(newline="", encoding="utf-8") as f:
        header = next(csv.reader(f))
    assert len(header) == 111
    assert {"rubric_version", "instruction_sha256", "model_id", "run_id", "labelled_at", "conf", "human_edited",
            "changed_fields_v24", "selection_v24", "v23_pattern", "v23_flavour_grammar"} <= set(header)
    rows = _rows(RELABEL_FIXTURE / RELABEL_DISHES)
    assert {r["rubric_version"] for r in rows} == {"v2.3", "v2.4"}
    t7 = [r for r in rows if r["concept_id"] == "T-7"]
    assert sorted(r["dish_id"] for r in t7) == ["T-7/egg", "T-7/ref"]
    assert [r["is_common_version"] for r in t7].count("True") == 1
    assert {r["dish_id"] for r in rows if r["kind"] == "new"} == {"T-N1/ref", "T-N2/ref"}
    seen = {f: {r[f] for r in rows} for f in ENUMS}
    assert {"sour_savoury", "funky_savoury"} <= seen["pattern"]
    assert {"rice_cooked_dry", "porridge"} <= seen["carrier"]
    assert {"cheese_dairy", "game", "insect", "varies"} <= seen["main_ingredient"]
    assert "rice_roll" in seen["eat_format"]
    assert all(ord(ch) < 128 for p in RELABEL_FIXTURE.iterdir() for ch in p.read_text(encoding="utf-8")), \
        "the fixture stays ASCII (no real relabel output, no non-English script)"


def test_committed_manifest_matches_the_fixture_and_the_broken_copy_does_not():
    import hashlib

    def entries(name):
        out = {}
        for line in (RELABEL_FIXTURE / name).read_text(encoding="utf-8").splitlines():
            digest, path = line.split("  ", 1)
            out[path] = digest
        return out

    good, broken = entries(RELABEL_MANIFEST), entries("MANIFEST_outputs_v2.4.broken.sha256")
    for name in (RELABEL_DISHES, RELABEL_SOURCES):
        actual = hashlib.sha256((RELABEL_FIXTURE / name).read_bytes()).hexdigest()
        assert good[f"full_v24/{name}"] == actual
    assert broken[f"full_v24/{RELABEL_DISHES}"] != good[f"full_v24/{RELABEL_DISHES}"]
    assert broken[f"full_v24/{RELABEL_SOURCES}"] == good[f"full_v24/{RELABEL_SOURCES}"]


# ------------------------------------------------------------------------------- file checks (no database)


def test_check_files_accepts_the_delivery_outside_the_repo(relabel_delivery):
    """AC-11-46: v2.3 and v2.4 rows in one delivery are accepted; returns the data rows per raw table."""
    assert _rl().check_files(*relabel_delivery) == {DISHES_TABLE: 13, SOURCES_TABLE: 13}


def test_refuses_a_path_git_would_commit():
    """Raw relabel files are never committed: the committed fixture itself, read in place, is refused."""
    rl = _rl()
    tracked = (RELABEL_FIXTURE / RELABEL_DISHES, RELABEL_FIXTURE / RELABEL_SOURCES, RELABEL_FIXTURE / RELABEL_MANIFEST)
    r = subprocess.run(["git", "ls-files", "--error-unmatch", str(tracked[0])], cwd=REPO_ROOT,
                       capture_output=True, check=False)
    if r.returncode != 0:  # before the test commit the fixture is untracked but still not git-ignored
        assert subprocess.run(["git", "check-ignore", "-q", str(tracked[0])], cwd=REPO_ROOT,
                              check=False).returncode != 0
    with pytest.raises(rl.RelabelError, match=r"(?i)git|commit"):
        rl.check_files(*tracked)


def test_refuses_a_committable_path_before_touching_the_database():
    rl = _rl()
    with pytest.raises(rl.RelabelError, match=r"(?i)git|commit"):
        rl.load_relabel(NO_DATABASE, RELABEL_FIXTURE / RELABEL_DISHES, RELABEL_FIXTURE / RELABEL_SOURCES,
                        RELABEL_FIXTURE / RELABEL_MANIFEST)


def test_refuses_a_sha256_mismatch(tmp_path):
    """The broken manifest has one digit of the dishes hash changed."""
    rl = _rl()
    files = make_relabel_delivery(tmp_path / "d", manifest="broken")
    with pytest.raises(rl.RelabelError, match=r"(?i)sha-?256"):
        rl.check_files(*files)


def test_refuses_a_sha256_mismatch_before_touching_the_database(tmp_path):
    rl = _rl()
    files = make_relabel_delivery(tmp_path / "d", manifest="broken")
    with pytest.raises(rl.RelabelError, match=r"(?i)sha-?256"):
        rl.load_relabel(NO_DATABASE, *files)


def test_refuses_a_file_changed_after_delivery(tmp_path):
    """One value edited in the delivered CSV, manifest untouched: the hash no longer matches."""
    rl = _rl()
    dishes, sources, man = make_relabel_delivery(tmp_path / "d")
    text = dishes.read_text(encoding="utf-8")
    dishes.write_text(text.replace("T-1/ref,T-1,Daifuku", "T-1/ref,T-1,Daifukuu", 1), encoding="utf-8")
    with pytest.raises(rl.RelabelError, match=r"(?i)sha-?256"):
        rl.check_files(dishes, sources, man)


@pytest.mark.parametrize("omit", [RELABEL_DISHES, RELABEL_SOURCES])
def test_refuses_a_file_the_manifest_does_not_list(tmp_path, omit):
    rl = _rl()
    files = make_relabel_delivery(tmp_path / "d", omit_from_manifest=(omit,))
    with pytest.raises(rl.RelabelError, match=r"(?i)manifest"):
        rl.check_files(*files)


@pytest.mark.parametrize("version", ["v2.2", "v2.5", "2.4", "v2.4 ", ""])
def test_refuses_any_rubric_version_but_v23_and_v24(tmp_path, version):
    """AC-11-46: the rubric never changes mid-run; only v2.3 and v2.4 rows are accepted (sha256 is fresh, so the
    rubric check itself refuses)."""
    rl = _rl()
    files = make_relabel_delivery(tmp_path / "d", edit_dishes=_set("T-12/ref", rubric_version=version))
    with pytest.raises(rl.RelabelError, match=r"(?i)rubric"):
        rl.check_files(*files)


def test_refuses_another_rubric_version_in_the_flavour_sources_file(tmp_path):
    rl = _rl()
    files = make_relabel_delivery(tmp_path / "d", edit_sources=_set("T-12/ref", rubric_version="v2.2"))
    with pytest.raises(rl.RelabelError, match=r"(?i)rubric"):
        rl.check_files(*files)


@pytest.mark.parametrize("column", ["pattern", "rubric_version", "instruction_sha256", "is_common_version"])
def test_refuses_a_delivery_without_a_frozen_column(tmp_path, column):
    """AC-11-42: every field of the frozen list (and the provenance) must be present."""
    rl = _rl()

    def drop(header, rows):
        return [h for h in header if h != column], rows

    files = make_relabel_delivery(tmp_path / "d", edit_dishes=drop)
    with pytest.raises(rl.RelabelError, match=column):
        rl.check_files(*files)


@pytest.mark.parametrize("second_version", ["v2.4", "v2.3"])
def test_refuses_a_delivered_file_with_two_rows_for_one_dish_id(tmp_path, second_version):
    """AC-11-50: the delivered file has exactly one row per dish id; a second row for T-6/ref (same or another
    rubric version) makes the loader refuse the file."""
    rl = _rl()

    def duplicate(header, rows):
        extra = dict(next(r for r in rows if r["dish_id"] == "T-6/ref"), rubric_version=second_version)
        return header, [*rows, extra]

    files = make_relabel_delivery(tmp_path / "d", edit_dishes=duplicate)
    with pytest.raises(rl.RelabelError, match=r"T-6/ref"):
        rl.check_files(*files)


def test_refuses_two_rows_for_one_dish_id_before_touching_the_database(tmp_path):
    rl = _rl()

    def duplicate(header, rows):
        return header, [*rows, dict(rows[0])]

    files = make_relabel_delivery(tmp_path / "d", edit_dishes=duplicate)
    with pytest.raises(rl.RelabelError, match=r"T-1/ref"):
        rl.load_relabel(NO_DATABASE, *files)


def test_accepts_crlf_line_endings_like_the_delivery(tmp_path):
    """The research session's CSVs are written by Python's csv module (CRLF line endings)."""
    files = make_relabel_delivery(tmp_path / "d", crlf=True)
    assert b"\r\n" in files[0].read_bytes()
    assert _rl().check_files(*files) == {DISHES_TABLE: 13, SOURCES_TABLE: 13}


# ------------------------------------------------------------------------------------------ database


def _load(url, files):
    migrate(url)
    return _rl().load_relabel(url, *files)


def test_load_counts_match_the_files(test_db, relabel_delivery):
    counts = _load(test_db, relabel_delivery)
    assert counts == {DISHES_TABLE: 13, SOURCES_TABLE: 13}
    with psycopg.connect(test_db) as c:
        assert c.execute(f"select count(*) from {DISHES_TABLE}").fetchone()[0] == 13
        assert c.execute(f"select count(*) from {SOURCES_TABLE}").fetchone()[0] == 13


def test_values_are_typed_on_the_way_in(test_db, relabel_delivery):
    """AC-11-42: numbers are numbers, flags are booleans, JSON is JSON, labelled_at is a timestamp."""
    _load(test_db, relabel_delivery)
    numeric = {"numeric", "double precision", "real", "smallint", "integer", "bigint"}
    with psycopg.connect(test_db) as c:
        row = c.execute(
            "select pg_typeof(sweet)::text, pg_typeof(sauce_amount)::text, pg_typeof(crisp_strength)::text, "
            "pg_typeof(numbing)::text, pg_typeof(make_time_min)::text, pg_typeof(home_make_difficulty)::text, "
            "pg_typeof(eat_out_us)::text, pg_typeof(is_common_version)::text, pg_typeof(meal_eligible)::text, "
            "pg_typeof(needs_advance_prep)::text, pg_typeof(human_edited)::text, "
            f"pg_typeof(labelled_at)::text from {DISHES_TABLE} where dish_id = 'T-9/ref'").fetchone()
        assert set(row[:7]) <= numeric, row
        assert row[7:11] == ("boolean",) * 4, row
        assert row[11].startswith("timestamp"), row
        json_types = c.execute(
            "select jsonb_typeof(conf::jsonb), jsonb_typeof(flavour_grammar::jsonb), jsonb_typeof(eaten_with::jsonb), "
            f"jsonb_typeof(special_equipment::jsonb) from {DISHES_TABLE} where dish_id = 'T-9/ref'").fetchone()
        assert json_types == ("object", "object", "array", "array")
        assert c.execute(f"select pg_typeof(numbing)::text from {SOURCES_TABLE} where dish_id = 'T-9/ref'"
                         ).fetchone()[0] in numeric


def test_every_field_round_trips(test_db, relabel_delivery):
    """AC-11-42: dims, scales, enums, JSON fields and the flavour sources arrive unchanged, per dish."""
    _load(test_db, relabel_delivery)
    dishes = {r["dish_id"]: r for r in _rows(relabel_delivery[0])}
    sources = {r["dish_id"]: r for r in _rows(relabel_delivery[1])}
    cols = DIMS + SCALES
    with psycopg.connect(test_db) as c:
        for dish_id, want in dishes.items():
            got = c.execute(
                "select " + ", ".join(f"{k}::numeric" for k in cols) + ", "
                + ", ".join(f"{k}::text" for k in ENUMS)
                + ", numbing::numeric, make_time_min::numeric, home_make_difficulty::numeric, eat_out_us::numeric, "
                "variant_label, version_note, concept_id, flavour_grammar::jsonb, eaten_with::jsonb, "
                f"special_equipment::jsonb, conf::jsonb from {DISHES_TABLE} where dish_id = %s", (dish_id,)
            ).fetchone()
            assert got is not None, dish_id
            n = len(cols)
            assert [Decimal(str(v)) for v in got[:n]] == [Decimal(want[k]) for k in cols], dish_id
            assert list(got[n:n + len(ENUMS)]) == [want[k] for k in ENUMS], dish_id
            rest = got[n + len(ENUMS):]
            assert [int(v) for v in rest[:4]] == [int(want[k]) for k in
                                                   ("numbing", "make_time_min", "home_make_difficulty", "eat_out_us")]
            assert (rest[4] or "", rest[5] or "", rest[6]) == (want["variant_label"], want["version_note"],
                                                               want["concept_id"]), dish_id
            assert rest[7] == json.loads(want["flavour_grammar"]), dish_id
            assert rest[8] == json.loads(want["eaten_with"]), dish_id
            assert rest[9] == json.loads(want["special_equipment"]), dish_id
            assert rest[10] == json.loads(want["conf"]), dish_id
            src = c.execute("select " + ", ".join(f"{k}::numeric" for k in SOURCES)
                            + f" from {SOURCES_TABLE} where dish_id = %s", (dish_id,)).fetchone()
            assert [Decimal(str(v)) for v in src] == [Decimal(sources[dish_id][k]) for k in SOURCES], dish_id


def test_provenance_is_kept_per_row(test_db, relabel_delivery):
    """AC-11-42: rubric_version, instruction_sha256, model_id, run_id, labelled_at, conf and human_edited of each
    row, as delivered (v2.3 rows keep their v2.3 provenance)."""
    _load(test_db, relabel_delivery)
    with psycopg.connect(test_db) as c:
        for want in _rows(relabel_delivery[0]):
            got = c.execute(
                "select rubric_version, instruction_sha256, model_id, run_id, "
                "to_char(labelled_at, 'YYYY-MM-DD\"T\"HH24:MI:SS'), human_edited, conf::jsonb ->> 'salty' "
                f"from {DISHES_TABLE} where dish_id = %s", (want["dish_id"],)).fetchone()
            assert got == (want["rubric_version"], want["instruction_sha256"], want["model_id"], want["run_id"],
                           want["labelled_at"], want["human_edited"] == "True", "l"), want["dish_id"]
        assert c.execute(f"select rubric_version, run_id from {SOURCES_TABLE} where dish_id = 'T-1/ref'"
                         ).fetchone() == ("v2.3", "fixture-run-v2.3")


def test_version_rows_and_new_dishes_are_loaded(test_db, relabel_delivery):
    """AC-11-44: a concept with two versions keeps both rows `<concept>/<variant>` with exactly one common version;
    the approved new dishes are loaded in the same run."""
    _load(test_db, relabel_delivery)
    with psycopg.connect(test_db) as c:
        assert c.execute(f"select dish_id, is_common_version, variant_label from {DISHES_TABLE} "
                         "where concept_id = 'T-7' order by dish_id").fetchall() == [
            ("T-7/egg", False, "with braised egg"), ("T-7/ref", True, "classic")]
        assert c.execute(f"select dish_id from {DISHES_TABLE} where dish_id in ('T-N1/ref', 'T-N2/ref') "
                         "order by dish_id").fetchall() == [("T-N1/ref",), ("T-N2/ref",)]
        assert c.execute(f"select count(*) from {DISHES_TABLE} where meal_eligible").fetchone()[0] == 10


def test_audit_columns_never_reach_the_database(test_db, relabel_delivery):
    """The audit columns (v23_*, changed_fields_v24, selection_v24) are not loaded: no such column anywhere in the
    database, and their marker text is in no loaded row."""
    _load(test_db, relabel_delivery)
    with psycopg.connect(test_db) as c:
        cols = c.execute(
            "select table_schema || '.' || table_name || '.' || column_name from information_schema.columns "
            "where table_schema not in ('pg_catalog', 'information_schema') "
            "and (column_name like 'v23\\_%%' or column_name = any(%s))", (sorted(AUDIT_COLUMNS),)).fetchall()
        assert cols == []
        for t in (DISHES_TABLE, SOURCES_TABLE):
            assert c.execute(f"select count(*) from {t} r where r::text like '%%audit-marker%%'").fetchone()[0] == 0


BAD_VALUES = [
    pytest.param({"pattern": "bitter_led"}, id="pattern-not-in-enum"),
    pytest.param({"carrier": "soup"}, id="carrier-not-in-enum"),
    pytest.param({"crisp_element": "crackling"}, id="crisp-element-not-in-enum"),
    pytest.param({"main_ingredient": "venison"}, id="main-ingredient-not-in-enum"),
    pytest.param({"eat_format": "bento"}, id="eat-format-not-in-enum"),
    pytest.param({"funk_type": "smoky"}, id="funk-type-not-in-enum"),
    pytest.param({"main_seasoned": "marinated"}, id="main-seasoned-not-in-enum"),
    pytest.param({"numbing": "3"}, id="numbing-not-0-1-2"),
    pytest.param({"sweet": "1.5"}, id="dim-above-1"),
    pytest.param({"bitter": "-0.05"}, id="dim-below-0"),
    pytest.param({"umami": "0.33"}, id="dim-off-the-0.05-grid"),
    pytest.param({"sauce_amount": "1.2"}, id="scale-above-1"),
    pytest.param({"is_common_version": "maybe"}, id="flag-not-boolean"),
    pytest.param({"make_time_min": "soon"}, id="minutes-not-a-number"),
    pytest.param({"conf": "not json"}, id="conf-not-json"),
]


@pytest.mark.parametrize("values", BAD_VALUES)
def test_a_bad_value_is_refused_and_the_previous_load_kept(test_db, relabel_delivery, tmp_path, values):
    """AC-11-42: types, enums and ranges are enforced on load. A refused file leaves the previous load untouched."""
    rl = _rl()
    _load(test_db, relabel_delivery)
    bad = make_relabel_delivery(tmp_path / "bad", edit_dishes=_set("T-6/ref", **values))
    with pytest.raises(rl.RelabelError):
        rl.load_relabel(test_db, *bad)
    with psycopg.connect(test_db) as c:
        assert c.execute(f"select count(*) from {DISHES_TABLE}").fetchone()[0] == 13
        field, _ = next(iter(values.items()))
        assert c.execute(f"select {field}::text from {DISHES_TABLE} where dish_id = 'T-6/ref'").fetchone()[0] != \
            values[field]


def test_resumable_by_dish_id_and_rubric_version(test_db, relabel_delivery, tmp_path):
    """AC-11-46: a run stopped part-way is resumed by loading again. Rows are keyed by (dish id, rubric version):
    a partial file then the full file leaves each key exactly once with the full file's values, and loading the
    same file twice changes nothing."""
    rl = _rl()
    migrate(test_db)

    def first_five(header, rows):
        return header, rows[:5]

    def first_five_changed(header, rows):
        rows = rows[:5]
        rows[0]["version_note"] = "partial run note"  # must be replaced by the full file's value
        return header, rows

    partial = make_relabel_delivery(tmp_path / "partial", edit_dishes=first_five_changed, edit_sources=first_five)
    assert rl.load_relabel(test_db, *partial) == {DISHES_TABLE: 5, SOURCES_TABLE: 5}
    assert rl.load_relabel(test_db, *relabel_delivery) == {DISHES_TABLE: 13, SOURCES_TABLE: 13}
    assert rl.load_relabel(test_db, *relabel_delivery) == {DISHES_TABLE: 13, SOURCES_TABLE: 13}
    with psycopg.connect(test_db) as c:
        for t in (DISHES_TABLE, SOURCES_TABLE):
            assert c.execute(f"select count(*), count(distinct (dish_id, rubric_version)) from {t}").fetchone() == \
                (13, 13), t
        assert c.execute(f"select version_note from {DISHES_TABLE} where dish_id = 'T-1/ref'").fetchone() == \
            ("Invented fixture row for Daifuku.",)


def test_crlf_delivery_loads_without_carriage_returns(test_db, tmp_path):
    files = make_relabel_delivery(tmp_path / "crlf", crlf=True)
    _load(test_db, files)
    with psycopg.connect(test_db) as c:
        for t in (DISHES_TABLE, SOURCES_TABLE):
            assert c.execute(f"select count(*) from {t} r where r::text like E'%%\\r%%'").fetchone()[0] == 0, t
        assert c.execute(f"select run_id from {SOURCES_TABLE} where dish_id = 'T-N2/ref'").fetchone() == \
            ("fixture-run-v2.4",)


def test_a_label_with_a_comma_inside_parentheses_loads_unchanged(test_db, tmp_path):
    """AC-11-60 (#355): the loader stores `variant_label` exactly as delivered and never splits a label; a label with
    a comma inside parentheses loads as one value, in one row."""
    label = "soupy sesame-peanut (Taiwan, overseas)"
    files = make_relabel_delivery(tmp_path / "comma", edit_dishes=_set("T-7/egg", variant_label=label))
    assert _load(test_db, files) == {DISHES_TABLE: 13, SOURCES_TABLE: 13}
    with psycopg.connect(test_db) as c:
        assert c.execute(f"select variant_label from {DISHES_TABLE} where dish_id = 'T-7/egg'").fetchall() == \
            [(label,)]
        assert c.execute(f"select count(*) from {DISHES_TABLE} where variant_label like '%%overseas%%'"
                         ).fetchone()[0] == 1


# --------------------------------------------------------------------------------------------- CLI


def test_cli_has_a_load_relabel_command_with_path_arguments():
    from flavor_pipeline import cli

    sub = next(a for a in cli.build_parser()._actions if a.dest == "cmd")
    assert "load-relabel" in sub.choices, "flavor-pipeline load-relabel (the #258 load step) is missing"
    opts = {o for a in sub.choices["load-relabel"]._actions for o in a.option_strings}
    assert {"--dishes", "--sources", "--manifest", "--database-url"} <= opts


def test_cli_load_relabel_refuses_a_committable_path(capsys):
    from flavor_pipeline import cli

    test_cli_has_a_load_relabel_command_with_path_arguments()
    code = cli.main(["load-relabel", "--database-url", NO_DATABASE,
                     "--dishes", str(RELABEL_FIXTURE / RELABEL_DISHES),
                     "--sources", str(RELABEL_FIXTURE / RELABEL_SOURCES),
                     "--manifest", str(RELABEL_FIXTURE / RELABEL_MANIFEST)])
    assert code != 0
    err = capsys.readouterr().err.lower()
    assert "git" in err or "commit" in err


def test_cli_load_relabel_loads_a_delivery(test_db, relabel_delivery):
    from flavor_pipeline import cli

    test_cli_has_a_load_relabel_command_with_path_arguments()
    migrate(test_db)
    dishes, sources, manifest = relabel_delivery
    assert cli.main(["load-relabel", "--database-url", test_db, "--dishes", str(dishes), "--sources", str(sources),
                     "--manifest", str(manifest)]) == 0
    with psycopg.connect(test_db) as c:
        assert c.execute(f"select count(*) from {DISHES_TABLE}").fetchone()[0] == 13


def test_cli_load_relabel_states_the_relabel_pending_count(test_db, relabel_delivery, capsys):
    """AC-11-49 (#258 round 3): the load output states how many dishes are `relabel_pending` (the PR description
    quotes it). The fixture catalog has 10 dishes; the delivery adds T-7/egg, T-N1/ref and T-N2/ref: 3 pending."""
    from flavor_pipeline import cli
    from flavor_pipeline.load import load

    test_cli_has_a_load_relabel_command_with_path_arguments()
    migrate(test_db)
    load(test_db, STAGING_FIXTURES)
    dishes, sources, manifest = relabel_delivery
    capsys.readouterr()
    assert cli.main(["load-relabel", "--database-url", test_db, "--dishes", str(dishes), "--sources", str(sources),
                     "--manifest", str(manifest)]) == 0
    lines = [ln for ln in capsys.readouterr().out.splitlines() if "relabel_pending" in ln]
    assert lines, "the load-relabel output does not name the relabel_pending count"
    assert any(re.search(r"(?<![\w.-])3(?![\w.-])", ln) for ln in lines), lines


# ---------------------------------------------------------------------------------------- migration


def test_relabel_migration_comes_after_the_answer_scale_migration():
    """The relabel tables arrive in a new migration numbered above 20261224100000 (planned: 20261224200000)."""
    files = [p for p in sorted(MIGRATIONS_DIR.glob("*.sql")) if "relabel_dishes" in p.read_text(encoding="utf-8")]
    assert files, "no migration creates raw.relabel_dishes yet"
    assert all(p.name[:14] > "20261224100000" for p in files), [p.name for p in files]
