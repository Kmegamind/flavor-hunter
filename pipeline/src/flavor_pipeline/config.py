"""Resolve input/output paths: CLI flag > environment variable > config.toml > built-in default."""

import os
import tomllib
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

PIPELINE_DIR = Path(__file__).resolve().parents[2]  # .../pipeline (src/flavor_pipeline/config.py)
DEFAULT_CONFIG = PIPELINE_DIR / "config.toml"

# (section, key, env var)
SETTINGS = {
    "catalog_csv": ("catalog", "csv", "FH_CATALOG_CSV"),
    "catalog_countries_json": ("catalog", "countries_json", "FH_CATALOG_COUNTRIES_JSON"),
    "external_dir": ("paths", "external", "FH_EXTERNAL_DIR"),
    "staging_dir": ("paths", "staging", "FH_STAGING_DIR"),
}
CONFIG_ENV = "FH_PIPELINE_CONFIG"


@dataclass(frozen=True)
class Config:
    catalog_csv: Path
    catalog_countries_json: Path
    external_dir: Path
    staging_dir: Path
    config_file: Path | None
    origins: Mapping[str, str]  # setting -> "cli" | "env:<NAME>" | "config"

    @property
    def worldcuisines_dir(self) -> Path:
        return self.external_dir / "worldcuisines"

    @property
    def wikidata_dir(self) -> Path:
        return self.external_dir / "wikidata"


def load_config(overrides: Mapping[str, str | Path | None] | None = None,
                env: Mapping[str, str] | None = None, config_file: Path | None = None) -> Config:
    env = os.environ if env is None else env
    cfg_path = config_file or (Path(env[CONFIG_ENV]) if env.get(CONFIG_ENV) else DEFAULT_CONFIG)
    data = tomllib.loads(cfg_path.read_text(encoding="utf-8")) if cfg_path.exists() else {}
    root = cfg_path.resolve().parent.parent  # config lives in <repo>/pipeline/
    values: dict[str, Path] = {}
    origins: dict[str, str] = {}
    for name, (section, k, env_name) in SETTINGS.items():
        cli = (overrides or {}).get(name)
        if cli:
            values[name], origins[name] = Path(cli).expanduser(), "cli"
        elif env.get(env_name):
            values[name], origins[name] = Path(env[env_name]).expanduser(), f"env:{env_name}"
        elif section in data and k in data[section]:
            p = Path(data[section][k]).expanduser()
            values[name], origins[name] = (p if p.is_absolute() else (root / p)), "config"
        else:
            raise KeyError(f"no value for {name}: set {env_name} or [{section}].{k} in {cfg_path}")
        values[name] = values[name].resolve()
    return Config(config_file=cfg_path if cfg_path.exists() else None, origins=origins, **values)
