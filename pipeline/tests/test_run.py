"""End to end on fixtures: config -> raw (reused, offline) -> staging CSVs -> data-quality report."""

import csv
import json

import pytest

from flavor_pipeline import cli
from flavor_pipeline.config import PIPELINE_DIR, load_config
from flavor_pipeline.countries import display_name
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
    assert len(dishes) == 10
    assert {d["shellfish_status"] for d in dishes} == {"unknown"}
    assert _read(s / OUT["catalog_rejects"])[0]["errors"] == '["dim_out_of_range:chili_heat"]'
    wd = _read(s / OUT["wd"])
    assert json.loads(wd[1]["country_codes"]) == ["CN"]
    countries = {r["iso2"]: r for r in _read(s / OUT["countries"])}
    assert all(r["display_name"] == display_name(code) for code, r in countries.items())
    labels = {r["raw_label"]: r for r in _read(s / OUT["country_labels"])}
    assert labels["Qing dynasty"]["iso2"] == "CN" and labels["Levant"]["kind"] == "region"

    report = json.loads((s / "dq_report.json").read_text())
    assert report["outputs"][OUT["catalog"]] == 10
    assert report["inputs"]["worldcuisines"]["files_adopted"] == 2
    assert "cat_bread" in report["inputs"]["wikidata"]["missing_offline"]
    assert report["inputs"]["catalog_csv"]["rows"] == 13
    assert (s / "reports" / f"dq_{rep.run_id}.md").exists()
    md = (s / "dq_report.md").read_text()
    assert "| catalog | validate_and_type | 13 | 10 | 3 |" in md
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


def test_run_writes_external_match_candidates_and_native_names(repo):
    """Fixture catalog dishes T-8..T-12 cover every tier against the Wikidata / WorldCuisines raw fixtures."""
    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    rep = run(cfg, offline=True)
    cands = _read(cfg.staging_dir / OUT["match_candidates"])
    tiers = {(r["dish_id"], r["source"], r["external_id"]): r["tier"] for r in cands}
    assert tiers[("T-8/ref", "wikidata", "Q1")] == "exact"
    assert tiers[("T-8/ref", "worldcuisines", "0")] == "exact"
    assert tiers[("T-9/ref", "wikidata", "Q2")] == "alias"
    assert tiers[("T-10/ref", "wikidata", "Q4")] == "fuzzy_high"
    assert tiers[("T-11/ref", "wikidata", "Q6")] == "fuzzy_review"  # Kibbeh: Levant only, no country to agree
    assert tiers[("T-12/ref", "wikidata", "Q1")] == "related_contains"
    best_rawon = [r for r in cands if r["dish_id"] == "T-8/ref" and r["source"] == "wikidata"
                  and r["is_best_for_dish"] == "true"]
    assert [r["external_id"] for r in best_rawon] == ["Q1"]  # Q5 "rawon" has the same label, fewer sitelinks
    native_rows = _read(cfg.staging_dir / OUT["wd_native_labels"])
    assert [(r["qid"], r["lang"], r["native_name"]) for r in native_rows] == [
        ("Q1", "jv", "ꦫꦮꦺꦴꦤ꧀"), ("Q2", "zh", "\u5927\u76d8\u9e21")]
    steps = {(s.source, s.step): s for s in rep.steps}
    assert steps[("matching", "external_matches")].notes["counted_dishes"]["wikidata"] == 3


def test_run_writes_native_alt_labels_and_search_name_forms(repo):
    """#175: Wikidata alt labels in the native language, and one form row per name (as written + variants)."""
    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    rep = run(cfg, skip_fetch=True)
    alt = _read(cfg.staging_dir / OUT["wd_native_altlabels"])
    assert [(r["qid"], r["lang"], r["native_name"]) for r in alt] == [("Q2", "zh-hant", "\u5927\u76e4\u96de")]
    forms = _read(cfg.staging_dir / OUT["search_name_forms"])
    by_name = {(r["name"], r["form"]): r for r in forms}
    # the native label (simplified) gets its traditional spelling and pinyin
    assert by_name[("\u5927\u76d8\u9e21", "\u5927\u76d8\u9e21")]["lang"] == "zh"
    assert by_name[("\u5927\u76d8\u9e21", "da pan ji")]["method"] == "pinyin"
    assert by_name[("\u5927\u76d8\u9e21", "\u5927\u76e4\u96de")]["kind"] == "variant"
    # WorldCuisines aliases are forms too, with a tag only when the script matches the language
    assert by_name[("chippy tea", "chippy tea")]["lang"] == "en"
    assert by_name[("fish supper", "fish supper")]["lang"] == ""
    # no LLM drafts in the fixtures: nothing loads, and the report says why
    assert _read(cfg.staging_dir / OUT["native_name_drafts"]) == []
    steps = {(s.source, s.step): s for s in rep.steps}
    assert steps[("llm_draft", "native_name_draft_gate")].notes["status"] == "no_drafts"
    assert steps[("search_names", "forms")].rows_out == len(forms)


def test_run_without_native_labels_file_still_matches(repo):
    (repo / "data" / "external" / "wikidata" / "native_labels.json").unlink()
    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    rep = run(cfg, skip_fetch=True)
    assert _read(cfg.staging_dir / OUT["wd_native_labels"]) == []
    assert {(s.source, s.step): s for s in rep.steps}[("wikidata", "native_labels")].rows_in == 0


# ---------------------------------------------------------------- fetch failures (issue #129)

def _all_fail(req, timeout):
    raise OSError("HTTP 504")


@pytest.fixture
def failing_network(monkeypatch):
    """Every HTTP request fails; retries and pauses do not really sleep."""
    import flavor_pipeline.run as run_mod

    monkeypatch.setattr(run_mod, "urllib_transport", _all_fail)
    monkeypatch.setattr(run_mod.time, "sleep", lambda s: None)


def _cli_args(cmd, repo, fixtures, *extra):
    return [cmd, *extra, "--external-dir", str(repo / "data" / "external"),
            "--staging-dir", str(repo / "data" / "staging"),
            "--catalog-csv", str(fixtures / "catalog" / "dishes.csv"),
            "--catalog-countries", str(fixtures / "catalog" / "fh-data.json")]


def _fill_missing_wikidata_files(repo):
    from flavor_pipeline.fetch.wikidata import QUERIES

    for n in QUERIES:
        p = repo / "data" / "external" / "wikidata" / f"{n}.json"
        if not p.exists():
            p.write_text("[]", encoding="utf-8")


def test_failed_groups_do_not_stop_staging_and_are_reported(repo, failing_network):
    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    rep = run(cfg, refresh=True)
    for f in OUT.values():
        assert (cfg.staging_dir / f).exists(), f  # every source staged despite the failures
    assert len(_read(cfg.staging_dir / OUT["wc"])) > 0
    fails = {(f["source"], f["group"]): f["fallback"] for f in rep.fetch_failures}
    assert fails[("worldcuisines", "food_kb")] == "previous_file"
    assert fails[("wikidata", "materials")] == "previous_file"
    assert fails[("wikidata", "cat_bread")] == "none"  # not in the fixtures: nothing to fall back to
    report = json.loads((cfg.staging_dir / "dq_report.json").read_text())
    assert len(report["fetch_failures"]) == len(rep.fetch_failures)
    md = (cfg.staging_dir / "dq_report.md").read_text()
    assert "## Fetch failures" in md and "| wikidata | materials | previous_file |" in md
    assert rep.incomplete_sources == ["wikidata"]


def test_cli_run_exits_1_when_a_failed_group_has_no_fallback(repo, fixtures, failing_network, capsys):
    assert cli.main(_cli_args("run", repo, fixtures)) == 1
    err = capsys.readouterr().err
    assert (repo / "data" / "staging" / OUT["wd"]).exists()  # staging was still written
    assert "cat_bread" in err and "no previous file" in err


def test_cli_run_succeeds_when_every_failed_group_falls_back(repo, fixtures, failing_network, capsys):
    _fill_missing_wikidata_files(repo)
    assert cli.main(_cli_args("run", repo, fixtures, "--refresh")) == 0
    assert "previous file kept" in capsys.readouterr().err


def test_cli_all_stops_before_the_database_when_staging_is_incomplete(repo, fixtures, failing_network, capsys):
    code = cli.main(_cli_args("all", repo, fixtures, "--database-url", "postgresql://nobody@127.0.0.1:1/none"))
    assert code == 1
    assert "== 2/4 migrate" not in capsys.readouterr().out


def test_run_applies_the_origins_seed_and_loads_approved_origin_drafts(repo):
    """#210: the seed moves a dish to the place it was created (same dish id) and fixes its kind; drafts load only
    behind their spot check; every inspired-by place becomes a row of the countries table."""
    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    rep = run(cfg, offline=True)
    cat = {r["dish_id"]: r for r in _read(cfg.staging_dir / OUT["catalog"])}
    # no place_code in the seed row: the catalog place (none) stays; the subregion is the seed's
    assert (cat["T-6/ref"]["country_code"], cat["T-6/ref"]["subregion"]) == ("", "Testtown")
    rows = _read(cfg.staging_dir / OUT["dish_origins"])
    got = {(r["dish_id"], r["source"]): (r["origin_kind"], json.loads(r["inspired_by"])) for r in rows}
    assert got[("T-6/ref", "curated")] == ("shared", ["CN", "TR"])
    assert got[("T-6/ref", "llm_draft")] == ("modern", [])  # kept in raw; dbt uses its text only if kinds agree
    assert got[("T-3/ref", "llm_draft")] == ("fusion", ["KR"])
    assert got[("T-1/ref", "llm_draft")] == ("traditional", [])
    assert "KR" in {r["iso2"] for r in _read(cfg.staging_dir / OUT["countries"])}
    steps = {(s.source, s.step): s for s in rep.steps}
    assert steps[("llm_draft", "origin_draft_gate")].notes["status"] == "approved"


def test_run_loads_no_origin_drafts_without_the_spot_check(repo):
    (repo / "data" / "external" / "llm_origins" / "spot_check.csv").unlink()
    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    run(cfg, offline=True)
    sources = {r["source"] for r in _read(cfg.staging_dir / OUT["dish_origins"])}
    assert sources == {"curated"}
