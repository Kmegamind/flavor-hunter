"""End to end on fixtures: config -> raw (reused, offline) -> staging CSVs -> data-quality report."""

import csv
import json

import pytest

from flavor_pipeline import cli
from flavor_pipeline.config import PIPELINE_DIR, load_config
from flavor_pipeline.run import OUT, run


def _read(path):
    with path.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def test_config_precedence(repo, tmp_path):
    cfg_file = repo / "pipeline" / "config.toml"
    cfg = load_config(env={}, config_file=cfg_file)
    assert cfg.staging_dir == (repo / "data" / "staging").resolve()
    assert cfg.origins["catalog_csv"] == "config"
    cfg = load_config(env={"FH_CATALOG_CSV": str(tmp_path / "env.csv")}, config_file=cfg_file)
    assert cfg.catalog_csv == (tmp_path / "env.csv").resolve()
    assert cfg.origins["catalog_csv"] == "env:FH_CATALOG_CSV"
    cfg = load_config({"catalog_csv": str(tmp_path / "cli.csv")},
                      env={"FH_CATALOG_CSV": str(tmp_path / "env.csv")}, config_file=cfg_file)
    assert cfg.origins["catalog_csv"] == "cli"


def test_default_config_uses_published_seed_catalog():
    cfg = load_config(env={})
    seed = PIPELINE_DIR.parent / "data" / "seed" / "catalog"
    assert cfg.catalog_csv == (seed / "dishes.csv").resolve()
    assert cfg.catalog_countries_json == (seed / "catalog-meta.json").resolve()
    assert cfg.catalog_csv.is_file() and cfg.catalog_countries_json.is_file()
    assert cfg.staging_dir.parts[-2:] == ("data", "staging")


def test_run_end_to_end(repo):
    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    rep = run(cfg, offline=True)
    s = cfg.staging_dir
    for f in OUT.values():
        assert (s / f).exists(), f
    dishes = _read(s / OUT["catalog"])
    assert len(dishes) == 5
    assert {d["shellfish_status"] for d in dishes} == {"unknown"}
    assert _read(s / OUT["catalog_rejects"])[0]["errors"] == '["dim_out_of_range:chili_heat"]'
    wd = _read(s / OUT["wd"])
    assert json.loads(wd[1]["country_codes"]) == ["CN"]
    countries = {r["iso2"]: r for r in _read(s / OUT["countries"])}
    assert countries["TW"]["display_name"] == "Chinese Taipei"
    labels = {r["raw_label"]: r for r in _read(s / OUT["country_labels"])}
    assert labels["Qing dynasty"]["iso2"] == "CN" and labels["Levant"]["kind"] == "region"

    report = json.loads((s / "dq_report.json").read_text())
    assert report["outputs"][OUT["catalog"]] == 5
    assert report["inputs"]["worldcuisines"]["files_adopted"] == 2
    assert "cat_bread" in report["inputs"]["wikidata"]["missing_offline"]
    assert report["inputs"]["catalog_csv"]["rows"] == 8
    assert (s / "reports" / f"dq_{rep.run_id}.md").exists()
    md = (s / "dq_report.md").read_text()
    assert "| catalog | validate_and_type | 8 | 5 | 3 |" in md
    # manifests were written next to the raw files
    assert json.loads((cfg.wikidata_dir / "manifest.json").read_text())["source"] == "wikidata"


def test_offline_run_fails_clearly_when_raw_missing(repo, fixtures, capsys):
    (repo / "data" / "external" / "worldcuisines" / "food_kb_text.json").unlink()
    assert cli.main(["run", "--offline", "--external-dir", str(repo / "data" / "external"),
                     "--staging-dir", str(repo / "data" / "staging"),
                     "--catalog-csv", str(fixtures / "catalog" / "dishes.csv"),
                     "--catalog-countries", str(fixtures / "catalog" / "fh-data.json")]) == 1
    assert "food_kb_text.json missing" in capsys.readouterr().err


def test_missing_catalog_gives_helpful_error(repo, capsys):
    code = cli.main(["stage", "--external-dir", str(repo / "data" / "external"),
                     "--staging-dir", str(repo / "data" / "staging"),
                     "--catalog-csv", str(repo / "missing.csv")])
    assert code == 1
    assert "FH_CATALOG_CSV" in capsys.readouterr().err


def test_cli_stage_on_fixtures(repo, fixtures, capsys):
    code = cli.main(["stage", "--external-dir", str(repo / "data" / "external"),
                     "--staging-dir", str(repo / "data" / "staging"),
                     "--catalog-csv", str(fixtures / "catalog" / "dishes.csv"),
                     "--catalog-countries", str(fixtures / "catalog" / "fh-data.json")])
    assert code == 0
    assert "Data-quality report" in capsys.readouterr().out


@pytest.mark.parametrize("cmd", ["run", "fetch", "stage", "config"])
def test_cli_parses(cmd):
    assert cli.build_parser().parse_args([cmd]).cmd == cmd
