"""#168: dbt builds must be deterministic. With several threads dbt can replace two dependent staging views
at the same moment, and Postgres reports `deadlock detected` on the view rewrite rules (pg_rewrite)."""

from pathlib import Path

import yaml
from jinja2 import Environment

from flavor_pipeline.dbt import DBT_DIR


def _threads(env: dict[str, str]) -> int:
    profile = yaml.safe_load((Path(DBT_DIR) / "profiles.yml").read_text(encoding="utf-8"))
    raw = profile["flavor_hunter"]["outputs"]["dev"]["threads"]
    jinja = Environment()
    jinja.globals["env_var"] = lambda name, default=None: env.get(name, default)
    jinja.filters["as_number"] = int
    return int(jinja.from_string(str(raw)).render())


def test_dbt_runs_one_thread_by_default():
    assert _threads({}) == 1


def test_dbt_threads_can_be_raised_with_an_environment_variable():
    assert _threads({"DBT_THREADS": "4"}) == 4
