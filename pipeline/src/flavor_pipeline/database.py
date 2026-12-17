"""Where the database is: DATABASE_URL from a CLI flag > environment > the repo's git-ignored `.env`.

The URL is a secret on Supabase (it holds the password), so it is never printed; use `redact()` for messages.
"""

import os
from collections.abc import Mapping
from pathlib import Path
from urllib.parse import unquote, urlsplit, urlunsplit

from flavor_pipeline.config import PIPELINE_DIR

REPO_ROOT = PIPELINE_DIR.parent
DOTENV = REPO_ROOT / ".env"
ENV_NAME = "DATABASE_URL"


def read_dotenv(path: Path) -> dict[str, str]:
    """Minimal .env reader: KEY=value lines, optional `export`, optional surrounding quotes, # comments."""
    out: dict[str, str] = {}
    if not path.exists():
        return out
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.removeprefix("export ").strip()
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            v = v[1:-1]
        out[k] = v
    return out


def resolve_database_url(flag: str | None = None, env: Mapping[str, str] | None = None,
                         dotenv: Path | None = None) -> str:
    env = os.environ if env is None else env
    if flag:
        return flag
    if env.get(ENV_NAME):
        return env[ENV_NAME]
    from_file = read_dotenv(dotenv or DOTENV).get(ENV_NAME)
    if from_file:
        return from_file
    raise LookupError(
        f"{ENV_NAME} is not set. Put DATABASE_URL=postgresql://<user>@localhost:5432/flavor_hunter in the "
        "repo's .env (git-ignored), export it, or pass --database-url. See pipeline/README.md.")


def _parts(url: str):
    u = urlsplit(url)
    if u.scheme not in ("postgresql", "postgres"):
        raise ValueError(f"DATABASE_URL must start with postgresql:// (got {u.scheme or 'no scheme'}://)")
    return u


def with_dbname(url: str, dbname: str) -> str:
    """Same server and credentials, another database (used by tests to create throwaway databases)."""
    u = _parts(url)
    return urlunsplit((u.scheme, u.netloc, "/" + dbname, u.query, u.fragment))


def redact(url: str) -> str:
    u = _parts(url)
    if u.password is None:
        return url
    netloc = u.netloc.replace(f":{u.password}@", ":***@", 1)
    return urlunsplit((u.scheme, netloc, u.path, u.query, u.fragment))


def dbt_env(url: str) -> dict[str, str]:
    """Split DATABASE_URL into the variables pipeline/dbt/profiles.yml reads.

    Standard libpq names (PGHOST, ...) so `psql` understands them too. The password goes into
    DBT_ENV_SECRET_PGPASSWORD: dbt scrubs variables with that prefix from its logs.
    """
    u = _parts(url)
    query = dict(p.split("=", 1) for p in u.query.split("&") if "=" in p)
    return {
        "PGHOST": u.hostname or "localhost",
        "PGPORT": str(u.port or 5432),
        "PGUSER": unquote(u.username or ""),
        "PGDATABASE": unquote(u.path.lstrip("/")),
        "DBT_ENV_SECRET_PGPASSWORD": unquote(u.password or ""),
        "PGSSLMODE": query.get("sslmode", "prefer"),
    }
