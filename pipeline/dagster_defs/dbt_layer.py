"""The dbt project (pipeline/dbt/) as Dagster assets: one asset per model and seed; dbt tests become asset checks.

dagster-dbt reads the dbt manifest. `ensure_manifest` writes it with `dbt parse` when it is missing or older than
any file of the dbt project, so a fresh checkout (or CI) needs no manual step. Parsing does not connect to the
database; the profile's required variables get placeholders when they are not set.

Asset keys: a model or seed is keyed by its name alone (`dim_dish`, not `marts/dim_dish`); a source by
`raw/<table>`, which is exactly the key of the load step's asset for that table, so the lineage runs from the
staging CSVs into dbt without a gap.
"""

import os
import subprocess
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from dagster import AssetExecutionContext, AssetKey, AssetSpec
from dagster_dbt import DagsterDbtTranslator, DbtCliResource, dbt_assets

from dagster_defs.resources import PipelineSettings
from flavor_pipeline.database import dbt_env
from flavor_pipeline.dbt import DBT_DIR, dbt_command, target_dir

# target_dir(): DBT_TARGET_PATH when set (each parallel pytest worker has its own), otherwise pipeline/dbt/target.
DBT_MANIFEST = target_dir() / "manifest.json"
_PROJECT_FILES = ("dbt_project.yml", "profiles.yml", "models", "macros", "tests")
# parse needs a value for each profile variable without a default; it never connects
_PARSE_PLACEHOLDERS = {"PGUSER": "parse", "PGDATABASE": "parse"}


def _newest_project_mtime() -> float:
    newest = 0.0
    for name in _PROJECT_FILES:
        p = DBT_DIR / name
        paths = [p] if p.is_file() else (f for f in p.rglob("*") if f.is_file())
        newest = max([newest, *(f.stat().st_mtime for f in paths)])
    return newest


def ensure_manifest() -> Path:
    """Write target/manifest.json with `dbt parse` unless it is newer than every dbt project file."""
    if DBT_MANIFEST.exists() and DBT_MANIFEST.stat().st_mtime >= _newest_project_mtime():
        return DBT_MANIFEST
    env = {**_PARSE_PLACEHOLDERS, **os.environ, "DBT_SEND_ANONYMOUS_USAGE_STATS": "false"}
    done = subprocess.run(dbt_command(["parse", "--quiet"]), env=env, capture_output=True,  # noqa: S603
                          text=True, check=False)
    if done.returncode != 0 or not DBT_MANIFEST.exists():
        raise RuntimeError(f"`dbt parse` failed (exit {done.returncode}):\n{done.stdout}\n{done.stderr}")
    return DBT_MANIFEST


class FlavorDbtTranslator(DagsterDbtTranslator):
    """Groups follow the dbt layers (dbt_staging, dbt_intermediate, dbt_marts, dbt_seeds) in the asset graph."""

    def get_asset_spec(self, manifest: Mapping[str, Any], unique_id: str, project: Any) -> AssetSpec:
        spec = super().get_asset_spec(manifest, unique_id, project)
        node = manifest.get("nodes", {}).get(unique_id)
        if node is None:  # a source: keyed raw/<table>, materialised by the load step
            return spec
        layer = "seeds" if node["resource_type"] == "seed" else node["fqn"][1]
        # keyed by name alone (dagster-dbt would prefix the schema): `dim_dish`, as the steps around dbt refer to it
        return spec.replace_attributes(key=AssetKey(node["name"]), group_name=f"dbt_{layer}")


@contextmanager
def _database_env(url: str) -> Iterator[None]:
    """Set the variables profiles.yml reads for the length of one dbt call (dagster-dbt copies os.environ)."""
    new = {**dbt_env(url), "DBT_SEND_ANONYMOUS_USAGE_STATS": "false"}
    old = {k: os.environ.get(k) for k in new}
    os.environ.update(new)
    try:
        yield
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def dbt_resource() -> DbtCliResource:
    exe = dbt_command([])[0]  # the dbt of this venv, as `flavor-pipeline dbt` uses
    return DbtCliResource(project_dir=str(DBT_DIR), profiles_dir=str(DBT_DIR), dbt_executable=exe)


@dbt_assets(manifest=ensure_manifest(), dagster_dbt_translator=FlavorDbtTranslator())
def dbt_models(context: AssetExecutionContext, dbt: DbtCliResource, settings: PipelineSettings):
    """`dbt build` on the selected models: seeds, models and every test, in dependency order. A failing
    error-severity test fails this step, so nothing downstream (exports, publish) runs."""
    with _database_env(settings.url()):
        yield from dbt.cli(["build"], context=context).stream()
