"""Dagster definitions: every pipeline step as an asset, with lineage from the raw sources to the app catalog.

Show the graph: `cd pipeline && uv run dagster dev` (reads [tool.dagster] in pyproject.toml), then open
http://localhost:3000. The `full_pipeline` job materialises everything, like `flavor-pipeline all`.
Scheduled runs are GitHub Actions' job (weekly and on pipeline PRs), so no Dagster schedule is defined here.
"""

from dagster import AssetSelection, Definitions, define_asset_job

from dagster_defs.assets import STEP_ASSETS
from dagster_defs.dbt_layer import dbt_models, dbt_resource
from dagster_defs.resources import PipelineSettings

ALL_ASSETS = [*STEP_ASSETS, dbt_models]

full_pipeline = define_asset_job(
    "full_pipeline", selection=AssetSelection.all(),
    description="fetch -> stage -> migrate -> load -> dbt build -> reports + mart exports -> publish -> run report")

defs = Definitions(
    assets=ALL_ASSETS,
    jobs=[full_pipeline],
    resources={"settings": PipelineSettings.configure_at_launch(), "dbt": dbt_resource()},
)
