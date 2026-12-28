"""#355: popularity rows of a dish id a relabel correction retires (AC-11-60 [safety]; the live run on 93c4e98
stopped on this: raw.dish_popularity still held a row for EA-CN-003/overseas, which the corrections merge away).

Contract under test (7a1305f):
- `stg_popularity__dishes` drops a raw.dish_popularity row only when raw.relabel_corrections sets `merged_into` for
  its dish id AND that id is no longer in `stg_catalog__dishes`; any other unknown id still reaches the error gate
  `assert_popularity_one_row_per_known_dish` and fails it;
- `staging.stg_popularity__retired` (dish_id, merged_into, pop_global, pop_source, version, loaded_at) lists the
  dropped rows;
- the run report has `retired_popularity` (sorted ids; None when the model is not built) and, under "## Database",
  the line "Popularity rows dropped for dish ids a relabel correction retires (staging.stg_popularity__retired): N
  (ids)", also printed when the report is written;
- the warn-severity dbt test `assert_warn_merge_target_without_popularity` lists each surviving id in dim_dish that
  has no popularity row of its own, only when popularity is loaded; a warn never fails the build.

The scenario is test_relabel_corrections.py's (invented ids T-CN3 / T-KR42), plus the popularity fixture with one
extra row for the merged id T-CN3/overseas. Synthetic fixture data only.
"""

import json
import os
from pathlib import Path

import psycopg
import pytest
from conftest import STAGING_FIXTURES, make_popularity_delivery, make_relabel_delivery
from test_relabel_catalog_safety import _relabel
from test_relabel_corrections import (
    CORRECTIONS,
    KEPT,
    MERGED,
    RUN_ALONE,
    _admin_or_skip,
    _build_and_publish,
    _corrections_file,
    _drop,
    _edit_dishes,
    _edit_sources,
    _new_db,
    _results,
    _rows,
    _test_nodes,
)

from flavor_pipeline import report as rpt
from flavor_pipeline.config import Config
from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.load import load
from flavor_pipeline.migrate import migrate

GATE = "assert_popularity_one_row_per_known_dish"
WARN = "assert_warn_merge_target_without_popularity"
UNKNOWN = "T-NOPE/ref"
CATALOG_DISH = "T-3/ref"  # a catalog dish with a row in the popularity fixture
LINE = "Popularity rows dropped for dish ids a relabel correction retires (staging.stg_popularity__retired): "


def _add_merged_row(header, rows):
    """The popularity fixture plus one row for the merged id (the loader accepts it: it is in raw.relabel_dishes)."""
    r = dict(next(x for x in rows if x["dish_id"] == "T-1/ref"))
    r.update(dish_id=MERGED, concept_id="T-CN3", canonical_name="Fixture sesame noodles", variant_label="overseas)",
             region="China")
    rows.append(r)
    return header, rows


def _copy_pop_row(url: str, src: str, dish_id: str) -> None:
    """Insert straight into raw.dish_popularity a copy of `src`'s row under another dish id (bypasses the loader)."""
    with psycopg.connect(url, autocommit=True) as c:
        cols = [r[0] for r in c.execute(
            "select column_name from information_schema.columns where table_schema = 'raw' "
            "and table_name = 'dish_popularity' and column_name <> 'dish_id' order by ordinal_position").fetchall()]
        names = ", ".join(cols)
        assert c.execute(f"insert into raw.dish_popularity (dish_id, {names}) "
                         f"select %s, {names} from raw.dish_popularity where dish_id = %s",
                         (dish_id, src)).rowcount == 1


def _retired(url: str) -> list[tuple]:
    return _rows(url, "select dish_id, merged_into from staging.stg_popularity__retired order by dish_id")


def _pop_ids(url: str) -> set[str]:
    return {r[0] for r in _rows(url, "select dish_id from staging.stg_popularity__dishes")}


@pytest.fixture(scope="module")
def popbuilt(tmp_path_factory):
    """The corrections scenario built and published, then the popularity fixture plus a row for MERGED loaded and
    `dbt build` run once (exit code and per-node results kept)."""
    rl = _relabel()
    from flavor_pipeline import popularity

    admin = _admin_or_skip()
    try:
        name, url = _new_db(admin, "pop355")
    except psycopg.OperationalError as e:
        if os.environ.get("FH_REQUIRE_DB_TESTS") == "1":
            raise
        pytest.skip(f"database server not reachable: {e}")
    tmp = tmp_path_factory.mktemp("pop355")
    try:
        migrate(url)
        load(url, STAGING_FIXTURES, relabel_corrections_path=_corrections_file(tmp / "seed", CORRECTIONS))
        _build_and_publish(url)
        rl.load_relabel(url, *make_relabel_delivery(tmp, edit_dishes=_edit_dishes, edit_sources=_edit_sources))
        _build_and_publish(url)
        popularity.load_popularity(url, *make_popularity_delivery(tmp / "pop", edit=_add_merged_row))
        assert _rows(url, "select count(*) from raw.dish_popularity where dish_id = %s", (MERGED,)) == [(1,)]
        code = run_dbt(["build", "--exclude", *RUN_ALONE], url)
        yield {"admin": admin, "name": name, "url": url, "code": code, "results": _results()}
    finally:
        _drop(admin, name)


@pytest.fixture
def popclone(popbuilt):
    name, url = _new_db(popbuilt["admin"], "pop355c", template=popbuilt["name"])
    try:
        yield url
    finally:
        _drop(popbuilt["admin"], name)


# ------------------------------------------------------------------------------- (a) a retired id is dropped


def test_a_popularity_row_for_a_retired_id_is_dropped_and_listed(popbuilt):
    """AC-11-60 [safety] (failing first on 93c4e98): a popularity row for an id a correction merges away does not fail
    the build: the "known dish" gate passes, the id is not in stg_popularity__dishes and stg_popularity__retired
    holds exactly (MERGED, KEPT)."""
    gate = popbuilt["results"].get(GATE, {})
    assert (gate.get("status"), gate.get("failures")) == ("pass", 0), gate
    assert popbuilt["code"] == 0, "dbt build failed on a popularity row for a retired dish id"
    url = popbuilt["url"]
    assert MERGED not in _pop_ids(url)
    assert _retired(url) == [(MERGED, KEPT)]
    assert _rows(url, "select count(*) from raw.dish_popularity where dish_id = %s", (MERGED,)) == [(1,)], \
        "raw keeps the delivered row"


# ------------------------------------------------------------------------------- (b) an unknown id still errors


def test_an_unknown_dish_id_still_fails_the_gate_as_error(popclone):
    """AC-11-60 [safety]: only ids a correction retires are dropped; a popularity row for a dish id nobody knows
    (inserted straight into raw, the loader refuses it) still fails the error gate with exactly that row, and the
    build fails; stg_popularity__retired still lists only MERGED."""
    _copy_pop_row(popclone, "T-1/ref", UNKNOWN)
    code = run_dbt(["build", "--exclude", *RUN_ALONE], popclone)
    r = _results()[GATE]
    assert (r["status"], r["failures"]) == ("fail", 1), r
    assert _test_nodes()[GATE]["config"]["severity"].lower() == "error"
    assert code != 0
    assert UNKNOWN in _pop_ids(popclone)
    assert _retired(popclone) == [(MERGED, KEPT)]


# ------------------------------------------------------------------------------- (c) a catalog dish keeps its row


def test_a_merge_entry_on_a_dish_still_in_the_catalog_keeps_its_popularity(popclone):
    """AC-11-60: the drop needs both conditions; a correction with `merged_into` on an id that is still a catalog
    dish (in stg_catalog__dishes) keeps that dish's popularity row and does not list it as retired."""
    assert CATALOG_DISH in _pop_ids(popclone)
    with psycopg.connect(popclone, autocommit=True) as c:
        c.execute("insert into raw.relabel_corrections (dish_id, merged_into, reason, issue) "
                  "values (%s, %s, 'test: a catalog dish', '#355')", (CATALOG_DISH, KEPT))
    assert run_dbt(["run", "--select", "stg_popularity__dishes", "stg_popularity__retired"], popclone) == 0
    assert _rows(popclone, "select count(*) from staging.stg_catalog__dishes where dish_id = %s",
                 (CATALOG_DISH,)) == [(1,)]
    assert CATALOG_DISH in _pop_ids(popclone)
    assert _retired(popclone) == [(MERGED, KEPT)]


# ------------------------------------------------------------------------------- (d) the run report


def _cfg(tmp_path: Path) -> Config:
    staging, external = tmp_path / "staging", tmp_path / "external"
    staging.mkdir(parents=True)
    external.mkdir(parents=True)
    (staging / "dq_report.json").write_text(json.dumps({
        "run_id": "t355", "started_at": "2026-12-28T00:00:00+00:00", "inputs": {}, "outputs": {},
        "fetch_failures": []}), encoding="utf-8")
    return Config(catalog_csv=tmp_path / "c.csv", catalog_countries_json=tmp_path / "c.json", external_dir=external,
                  staging_dir=staging, config_file=None, origins={})


def test_run_report_lists_the_retired_popularity_rows(popbuilt, tmp_path, capsys):
    """AC-11-60: the run report has `retired_popularity` == [MERGED] and the Database line with the count 1; writing
    the report prints the same line."""
    cfg = _cfg(tmp_path)
    rep = rpt.build_run_report(cfg, dbt_build_exit_code=0, database_url=popbuilt["url"])
    assert rep["retired_popularity"] == [MERGED]
    md = rpt.render_run_report_markdown(rep)
    db = md.split("## Database", 1)[1]
    assert f"{LINE}1 ({MERGED})" in db, md
    rpt.write_run_report(cfg, dbt_build_exit_code=0, database_url=popbuilt["url"])
    assert f"{LINE}1 ({MERGED})" in capsys.readouterr().out
    assert json.loads((cfg.staging_dir / "run_report.json").read_text(encoding="utf-8"))["retired_popularity"] == [
        MERGED]


def test_run_report_without_a_database_has_no_retired_popularity(tmp_path):
    """AC-11-60: without a database the field is None and the line is left out."""
    rep = rpt.build_run_report(_cfg(tmp_path), dbt_build_exit_code=1)
    assert "retired_popularity" in rep and rep["retired_popularity"] is None
    assert LINE not in rpt.render_run_report_markdown(rep)


# ------------------------------------------------------------------------------- (e) the warn test


def test_warn_test_is_warn_severity_and_not_named_as_an_error_check(popbuilt):
    nodes = _test_nodes()
    assert WARN in nodes, f"dbt test {WARN} not found"
    assert nodes[WARN]["config"]["severity"].lower() == "warn"
    assert not WARN.startswith("assert_relabel_correction")


def test_warn_test_lists_a_surviving_id_without_popularity_and_never_fails_the_build(popbuilt):
    """AC-11-60 (coordinator): KEPT survives the merge and has no popularity row of its own, so the warn test lists
    it once; the build still exits 0."""
    r = popbuilt["results"].get(WARN, {})
    assert (r.get("status"), r.get("failures")) == ("warn", 1), r
    assert popbuilt["code"] == 0
    code = run_dbt(["test", "--select", WARN], popbuilt["url"])
    assert (_results()[WARN]["status"], _results()[WARN]["failures"]) == ("warn", 1)
    assert code == 0


def test_warn_test_passes_when_the_surviving_id_has_popularity(popclone):
    _copy_pop_row(popclone, "T-1/ref", KEPT)
    assert run_dbt(["run", "--select", "stg_popularity__dishes", "stg_popularity__retired"], popclone) == 0
    run_dbt(["test", "--select", WARN], popclone)
    r = _results()[WARN]
    assert (r["status"], r["failures"]) == ("pass", 0)


def test_warn_test_is_quiet_when_no_popularity_is_loaded(popclone):
    """Only when popularity is loaded at all: with raw.dish_popularity empty the warn test lists nothing."""
    with psycopg.connect(popclone, autocommit=True) as c:
        c.execute("delete from raw.dish_popularity")
    assert run_dbt(["run", "--select", "stg_popularity__dishes", "stg_popularity__retired"], popclone) == 0
    run_dbt(["test", "--select", WARN], popclone)
    r = _results()[WARN]
    assert (r["status"], r["failures"]) == ("pass", 0)
