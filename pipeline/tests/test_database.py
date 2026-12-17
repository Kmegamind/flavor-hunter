"""DATABASE_URL resolution and the connection settings handed to dbt (no server needed)."""

import pytest

from flavor_pipeline.database import dbt_env, read_dotenv, redact, resolve_database_url, with_dbname


def test_resolution_order_flag_env_dotenv(tmp_path):
    dotenv = tmp_path / ".env"
    dotenv.write_text("# local only\nOTHER=1\nDATABASE_URL=postgresql://dot@localhost/dotdb\n", encoding="utf-8")
    env = {"DATABASE_URL": "postgresql://env@localhost/envdb"}
    assert resolve_database_url("postgresql://flag@h/f", env=env, dotenv=dotenv) == "postgresql://flag@h/f"
    assert resolve_database_url(None, env=env, dotenv=dotenv) == "postgresql://env@localhost/envdb"
    assert resolve_database_url(None, env={}, dotenv=dotenv) == "postgresql://dot@localhost/dotdb"


def test_missing_url_raises_with_help(tmp_path):
    with pytest.raises(LookupError, match="DATABASE_URL"):
        resolve_database_url(None, env={}, dotenv=tmp_path / "absent.env")


def test_read_dotenv_handles_quotes_export_and_comments(tmp_path):
    p = tmp_path / ".env"
    p.write_text('export A="x y"\nB=\'q\'\n# C=nope\n\nD=plain # not a comment inside value?\n', encoding="utf-8")
    vals = read_dotenv(p)
    assert vals["A"] == "x y" and vals["B"] == "q" and "C" not in vals
    assert vals["D"].startswith("plain")


def test_dbt_env_splits_url_into_parts():
    env = dbt_env("postgresql://us%40er:p%40ss@db.example.com:6543/flavor?sslmode=require")
    assert env == {"PGHOST": "db.example.com", "PGPORT": "6543", "PGUSER": "us@er", "PGDATABASE": "flavor",
                   "DBT_ENV_SECRET_PGPASSWORD": "p@ss", "PGSSLMODE": "require"}


def test_dbt_env_defaults():
    env = dbt_env("postgresql://me@localhost/flavor_hunter")
    assert env["PGPORT"] == "5432" and env["DBT_ENV_SECRET_PGPASSWORD"] == "" and env["PGSSLMODE"] == "prefer"


def test_dbt_env_rejects_other_schemes():
    with pytest.raises(ValueError, match="postgres"):
        dbt_env("mysql://x@y/z")


def test_with_dbname_and_redact():
    url = "postgresql://u:secret@h:5432/a?sslmode=require"
    assert with_dbname(url, "b") == "postgresql://u:secret@h:5432/b?sslmode=require"
    assert "secret" not in redact(url) and "u:***@h:5432/a" in redact(url)
    assert redact("postgresql://me@localhost:5432/x") == "postgresql://me@localhost:5432/x"
