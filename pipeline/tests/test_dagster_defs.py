"""#59: Dagster definitions for every pipeline step (AC-11-05).

The definitions must load, every dbt model and seed must be an asset (every dbt test an asset check), the dbt
sources must be the tables the load step writes, and materialising every asset on the fixtures must end with the
app catalog published and both reports written, exactly like `flavor-pipeline all --offline`.
"""

import json

import psycopg
from dagster import AssetKey, Definitions

from dagster_defs import defs
from dagster_defs.dbt_layer import DBT_MANIFEST, dbt_models
from flavor_pipeline.config import CONFIG_ENV, SETTINGS
from flavor_pipeline.load import LEXICON_TABLE, TABLES
from flavor_pipeline.publish import MART_OF

STEPS = ("raw_files", "staging_csvs", "migrations", "dq_report", "mart_exports", "published_catalog", "run_report")
RAW_KEYS = {AssetKey(["raw", t.table]) for t in TABLES} | {AssetKey(["raw", LEXICON_TABLE])}


def _graph():
    return defs.resolve_asset_graph()


def test_definitions_load():
    Definitions.validate_loadable(defs)
    keys = _graph().get_all_asset_keys()
    for step in STEPS:
        assert AssetKey(step) in keys, step
    assert keys >= RAW_KEYS  # the load step: one asset per raw.* table
    assert defs.resolve_job_def("full_pipeline") is not None


def test_every_dbt_model_and_seed_is_an_asset_and_every_test_a_check():
    manifest = json.loads(DBT_MANIFEST.read_text(encoding="utf-8"))
    keys = _graph().get_all_asset_keys()
    nodes = [n for n in manifest["nodes"].values() if n["resource_type"] in ("model", "seed")]
    assert len(nodes) > 20
    for n in nodes:
        assert AssetKey(n["name"]) in keys, n["unique_id"]
    n_tests = sum(1 for n in manifest["nodes"].values() if n["resource_type"] == "test")
    checks = list(dbt_models.check_specs)
    assert n_tests > 0 and len(checks) > 0.9 * n_tests  # tests on several models stay plain dbt tests


def test_dbt_sources_are_the_tables_the_load_step_writes():
    graph = _graph()
    produced = {k for k in graph.get_all_asset_keys() if graph.get(k).is_materializable}
    upstream = {d for k in dbt_models.keys for d in graph.get(k).parent_keys}
    sources = {d for d in upstream if d.path[0] == "raw"}
    assert sources, "no dbt source found"
    assert sources <= RAW_KEYS & produced  # no dangling source: each is materialised by the load step


def test_lineage_runs_fetch_to_publish():
    graph = _graph()

    def parents(name):
        return graph.get(AssetKey(name)).parent_keys

    assert AssetKey("raw_files") in parents("staging_csvs")
    for k in RAW_KEYS:
        assert {AssetKey("staging_csvs"), AssetKey("migrations")} <= graph.get(k).parent_keys
    assert AssetKey(["raw", "catalog_dishes"]) in parents("stg_catalog__dishes")
    assert {AssetKey(m) for m in MART_OF.values()} <= parents("published_catalog")
    assert AssetKey("dq_summary") in parents("dq_report")
    assert {AssetKey("published_catalog"), AssetKey("mart_exports")} <= parents("run_report")


def test_full_pipeline_job_materialises_every_asset_on_fixtures(test_db, repo, monkeypatch):
    """The `full_pipeline` job as `dagster dev` launches it, with the settings given at launch."""
    # Path env vars (CI sets FH_STAGING_DIR) would beat the throwaway repo's config.toml and send the
    # outputs, run report included, somewhere else.
    for _section, _key, var in SETTINGS.values():
        monkeypatch.delenv(var, raising=False)
    monkeypatch.delenv(CONFIG_ENV, raising=False)
    settings = {"config_file": str(repo / "pipeline" / "config.toml"), "offline": True, "database_url": test_db}
    result = defs.resolve_job_def("full_pipeline").execute_in_process(
        run_config={"resources": {"settings": {"config": settings}}})
    assert result.success
    graph = _graph()
    done = {e.asset_key for e in result.get_asset_materialization_events()}
    assert done == {k for k in graph.get_all_asset_keys() if graph.get(k).is_materializable}
    with psycopg.connect(test_db) as c:
        n_app, n_mart = c.execute("select (select count(*) from public.dishes), "
                                  "(select count(*) from marts.dim_dish)").fetchone()
    assert n_app == n_mart > 0
    staging = repo / "data" / "staging"
    rep = json.loads((staging / "run_report.json").read_text(encoding="utf-8"))
    assert rep["dbt_build_exit_code"] == 0
    assert rep["published"]["dishes"] == n_app
    assert rep["marts"]["dim_dish"]["rows"] == n_mart
    assert (staging / "dq_report.json").exists() and (staging / "dq_summary.md").exists()
    assert (staging / "marts" / "dim_dish.csv").exists()
