"""Phase 2 command line: migrate, load, dbt, all."""

from pathlib import Path

from flavor_pipeline import cli
from flavor_pipeline import dbt as dbt_mod


def test_parser_knows_phase2_commands():
    p = cli.build_parser()
    assert p.parse_args(["migrate"]).cmd == "migrate"
    assert p.parse_args(["load", "--staging-dir", "x"]).staging_dir == "x"
    a = p.parse_args(["all", "--offline", "--skip-fetch", "--database-url", "postgresql://u@h/d"])
    assert (a.cmd, a.offline, a.skip_fetch, a.database_url) == ("all", True, True, "postgresql://u@h/d")
    assert p.parse_args(["dbt", "test", "--select", "stg_countries"]).dbt_args == ["test", "--select",
                                                                                  "stg_countries"]


def test_dbt_command_points_at_project_and_profiles():
    cmd = dbt_mod.dbt_command(["build"])
    assert Path(cmd[0]).name == "dbt"
    assert cmd[1] == "build"
    assert cmd[cmd.index("--project-dir") + 1] == str(dbt_mod.DBT_DIR)
    assert cmd[cmd.index("--profiles-dir") + 1] == str(dbt_mod.DBT_DIR)
    assert (dbt_mod.DBT_DIR / "dbt_project.yml").exists()
    assert (dbt_mod.DBT_DIR / "profiles.yml").exists()


def test_profiles_hold_no_secrets():
    text = (dbt_mod.DBT_DIR / "profiles.yml").read_text(encoding="utf-8")
    assert "env_var('DBT_ENV_SECRET_PGPASSWORD'" in text
    assert "password: \"{{ env_var" in text


def test_migrate_without_database_url_fails_clearly(monkeypatch, capsys, tmp_path):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setattr("flavor_pipeline.database.DOTENV", tmp_path / "none.env")
    assert cli.main(["migrate"]) == 1
    assert "DATABASE_URL" in capsys.readouterr().err


def test_migrate_and_load_via_cli(test_db, staging_fixtures, capsys):
    assert cli.main(["migrate", "--database-url", test_db]) == 0
    assert cli.main(["load", "--database-url", test_db, "--staging-dir", str(staging_fixtures)]) == 0
    out = capsys.readouterr().out
    assert "raw.catalog_dishes" in out and "applied" in out
