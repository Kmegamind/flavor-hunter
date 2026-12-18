"""Run settings for the Dagster assets: the same knobs as `flavor-pipeline all` (offline, refresh, skip-fetch, paths).

The database URL is read at run time from DATABASE_URL (or the repo's .env), like the CLI, so it never appears in
a run's configuration in the Dagster UI. `database_url` exists for tests that point at a throwaway database.
"""

from dagster import ConfigurableResource

from flavor_pipeline.config import Config, load_config
from flavor_pipeline.database import resolve_database_url


class PipelineSettings(ConfigurableResource):
    offline: bool = False  # never use the network; fail if raw files are missing
    refresh: bool = False  # re-download even if raw files exist
    skip_fetch: bool = False  # build staging from the raw files on disk
    config_file: str | None = None  # default: env FH_PIPELINE_CONFIG, then pipeline/config.toml
    catalog_csv: str | None = None
    catalog_countries_json: str | None = None
    external_dir: str | None = None
    staging_dir: str | None = None
    database_url: str | None = None  # default: env DATABASE_URL, then the repo's .env

    def config(self) -> Config:
        from pathlib import Path

        overrides = {"catalog_csv": self.catalog_csv, "catalog_countries_json": self.catalog_countries_json,
                     "external_dir": self.external_dir, "staging_dir": self.staging_dir}
        return load_config(overrides, config_file=Path(self.config_file) if self.config_file else None)

    def url(self) -> str:
        return resolve_database_url(self.database_url)
