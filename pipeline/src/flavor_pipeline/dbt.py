"""Run dbt (pipeline/dbt/) against DATABASE_URL: the URL is split into the env vars profiles.yml reads."""

import os
import subprocess
import sys
from collections.abc import Sequence
from pathlib import Path

from flavor_pipeline.config import PIPELINE_DIR
from flavor_pipeline.database import dbt_env

DBT_DIR = PIPELINE_DIR / "dbt"


def dbt_command(args: Sequence[str]) -> list[str]:
    """`dbt <args> --project-dir pipeline/dbt --profiles-dir pipeline/dbt`, using the dbt of this venv."""
    exe = Path(sys.executable).parent / "dbt"
    return [str(exe), *args, "--project-dir", str(DBT_DIR), "--profiles-dir", str(DBT_DIR)]


def run_dbt(args: Sequence[str], url: str) -> int:
    sys.stdout.flush()  # keep our output ahead of dbt's when piped to a file or a CI log
    env = {**os.environ, **dbt_env(url), "DBT_SEND_ANONYMOUS_USAGE_STATS": "false"}
    return subprocess.run(dbt_command(args), env=env, check=False).returncode  # noqa: S603  fixed executable
