"""The pipeline steps outside dbt as Dagster assets. Each one calls the same function as `flavor-pipeline all`:

raw_files (fetch) -> staging_csvs (stage) -> raw/<table> (load, after migrations) -> dbt models (dbt_layer.py)
-> dq_report + mart_exports -> published_catalog (gates, then publish) -> run_report.

A step that fails raises, so Dagster skips everything downstream: the app tables are only touched by
`published_catalog`, after its own dbt gates pass, exactly as in the CLI.
"""

from typing import Any

from dagster import (
    AssetExecutionContext,
    AssetIn,
    AssetKey,
    AssetSpec,
    Failure,
    MaterializeResult,
    Output,
    asset,
    multi_asset,
)

from dagster_defs.resources import PipelineSettings
from flavor_pipeline.load import CORRECTIONS_TABLE, EXPANSION_TABLE, LEXICON_TABLE, TABLES
from flavor_pipeline.publish import MART_OF

INGEST, DATABASE, OUTPUTS = "ingest", "database", "outputs"
RAW_TABLES: tuple[str, ...] = (*(t.table for t in TABLES), LEXICON_TABLE)
# #264, #355 (AC-11-55, AC-11-60): raw tables the load step upserts from a seed file (dbt source group `raw_seed`,
# schema raw)
SEED_TABLES: tuple[str, ...] = (EXPANSION_TABLE, CORRECTIONS_TABLE)
# marts exported to CSV by mart_exports; listed so the graph shows what the exports read
EXPORTED_MARTS: tuple[str, ...] = (*MART_OF.values(), "dq_summary")


@asset(group_name=INGEST, kinds={"python"})
def raw_files(context: AssetExecutionContext, settings: PipelineSettings) -> MaterializeResult:
    """Fetch (or reuse) the raw WorldCuisines and Wikidata files into data/external/ (`flavor-pipeline fetch`).
    A failed group with a previous file keeps that file (a warning); a failed group without one fails the step."""
    from flavor_pipeline.run import fetch_failures, fetch_sources

    cfg = settings.config()
    if settings.skip_fetch:
        context.log.info("skip_fetch: using the raw files already on disk")
        return MaterializeResult(metadata={"skipped": True})
    manifests = fetch_sources(cfg, refresh=settings.refresh, offline=settings.offline)
    failures = fetch_failures(manifests)
    for f in failures:
        context.log.warning(f"{f['source']}/{f['group']} fetch failed (fallback {f['fallback']}): {f['error'][:200]}")
    missing = [f"{f['source']}/{f['group']}" for f in failures if f["fallback"] != "previous_file"]
    if missing:
        raise Failure(f"fetch failed with no previous file to fall back to: {', '.join(missing)}")
    return MaterializeResult(metadata={
        name: {"files": len(m["files"]), "fetched_this_run": m["groups_fetched_this_run"]}
        for name, m in manifests.items()})


@asset(group_name=INGEST, deps=[raw_files], kinds={"python", "csv"})
def staging_csvs(context: AssetExecutionContext, settings: PipelineSettings) -> MaterializeResult:
    """Build the staging CSVs and the staging data-quality report from the raw files (`flavor-pipeline stage`)."""
    from flavor_pipeline.run import run

    cfg = settings.config()
    rep = run(cfg, skip_fetch=True)
    context.log.info(rep.to_markdown())
    return MaterializeResult(metadata={"staging_dir": str(cfg.staging_dir),
                                       **{f: int(n) for f, n in rep.outputs.items()}})


@asset(group_name=DATABASE, kinds={"postgres"})
def migrations(settings: PipelineSettings) -> MaterializeResult:
    """Apply pending supabase/migrations/*.sql (`flavor-pipeline migrate`)."""
    from flavor_pipeline.migrate import find_migrations, migrate

    done = migrate(settings.url())
    return MaterializeResult(metadata={"applied": len(done), "total": len(find_migrations()),
                                       "applied_files": ", ".join(m.path.name for m in done) or "none"})


@multi_asset(
    specs=[AssetSpec(AssetKey(["raw", t]), group_name=DATABASE, kinds={"postgres"},
                     deps=[staging_csvs, migrations]) for t in RAW_TABLES]
    + [AssetSpec(AssetKey(["raw_seed", t]), group_name=DATABASE, kinds={"postgres"}, deps=[migrations])
       for t in SEED_TABLES],
    can_subset=False,  # one transaction: every raw table is replaced together, or none
)
def raw_tables(settings: PipelineSettings):
    """Truncate + COPY every staging CSV (and the ingredient lexicon) into raw.* in one transaction, and upsert the
    draft expansion rules (`flavor-pipeline load`); row counts are checked against the files."""
    from flavor_pipeline.load import load

    counts = load(settings.url(), settings.config().staging_dir)
    for t in RAW_TABLES:
        yield MaterializeResult(asset_key=AssetKey(["raw", t]),
                                metadata={"rows": counts[f"raw.{t}"]})
    for t in SEED_TABLES:
        yield MaterializeResult(asset_key=AssetKey(["raw_seed", t]), metadata={"rows": counts[f"raw.{t}"]})


@asset(group_name=OUTPUTS, deps=[AssetKey("dq_summary")], kinds={"markdown"})
def dq_report(settings: PipelineSettings) -> MaterializeResult:
    """Write dq_summary.md + .json into the staging folder from the dq_summary mart."""
    from flavor_pipeline.report import write_dq_report

    return MaterializeResult(metadata={"path": str(write_dq_report(settings.url(), settings.config().staging_dir))})


@asset(group_name=OUTPUTS, deps=[AssetKey(m) for m in EXPORTED_MARTS], kinds={"csv"})
def mart_exports(settings: PipelineSettings) -> Output[dict[str, dict[str, Any]]]:
    """Export every mart to staging/marts/<name>.csv, rows sorted, byte-stable (AC-11-03)."""
    from flavor_pipeline import report as rpt

    marts = rpt.export_marts(settings.url(), settings.config().staging_dir / rpt.MART_EXPORT_DIR)
    return Output(marts, metadata={"marts": len(marts), **{m: v["rows"] for m, v in marts.items()}})


@asset(group_name=OUTPUTS, deps=[AssetKey(m) for m in MART_OF.values()], kinds={"postgres"})
def published_catalog(context: AssetExecutionContext, settings: PipelineSettings) -> Output[dict[str, int]]:
    """Run the error-severity dbt gates on the published marts, then copy the marts into the app catalog tables in
    one transaction (`flavor-pipeline publish`). The gates run here too, so materialising this asset on its own
    can never publish marts whose tests have not just passed on this database."""
    from flavor_pipeline import publish as pub

    url = settings.url()
    code = pub.run_gates(url)
    counts = pub.publish(url, gates_exit_code=code)  # raises PublishError (nothing written) if a gate failed
    context.log.info("\n".join(pub.format_counts(counts)))
    return Output(counts, metadata={"gates_exit_code": code, **counts})


@asset(group_name=OUTPUTS, deps=[staging_csvs, dq_report],
       ins={"marts": AssetIn("mart_exports"), "published": AssetIn("published_catalog")}, kinds={"markdown"})
def run_report(settings: PipelineSettings, marts: dict[str, dict[str, Any]],
               published: dict[str, int]) -> MaterializeResult:
    """Write run_report.md + .json: inputs, source manifests, output hashes, publish counts (AC-11-02)."""
    from flavor_pipeline.report import write_run_report

    # this asset only runs after dbt build and the publish gates succeeded, so the build exit code is 0
    path = write_run_report(settings.config(), marts=marts, dbt_build_exit_code=0, published=published)
    return MaterializeResult(metadata={"path": str(path)})


STEP_ASSETS = (raw_files, staging_csvs, migrations, raw_tables, dq_report, mart_exports, published_catalog,
               run_report)
