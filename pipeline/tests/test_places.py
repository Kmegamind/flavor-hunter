"""Places: one override file shared by the Python pipeline and dbt, and unmapped labels in the run report."""

import csv
import json

import pycountry

from flavor_pipeline import countries
from flavor_pipeline.config import load_config
from flavor_pipeline.run import run


def _override_rows():
    with countries.PLACE_OVERRIDES_CSV.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def test_override_file_is_the_seed_dbt_loads():
    assert countries.PLACE_OVERRIDES_CSV.parts[-3:] == ("seed", "places", "place_overrides.csv")
    assert countries.PLACE_OVERRIDES_CSV.is_file()
    assert list(_override_rows()[0]) == ["iso2", "display_name", "alt_names", "flag", "note"]


def test_override_rows_are_valid_iso_codes_and_unique():
    codes = [r["iso2"] for r in _override_rows()]
    assert len(codes) == len(set(codes))
    for c in codes:
        assert pycountry.countries.get(alpha_2=c) is not None, c


def test_display_overrides_come_from_the_seed_file():
    from_file = {r["iso2"]: r["display_name"] for r in _override_rows() if r["display_name"]}
    assert from_file == countries.DISPLAY_OVERRIDES
    # AC-06-12: every override in the file is the name shown, exactly as written there
    for code, name in from_file.items():
        assert countries.display_name(code) == name
        assert countries.display_name(code.lower()) == name


def test_flag_column_is_empty_or_none():
    # empty = the flag for the code; "none" = no flag (dim_place.flag_emoji is null, the app shows a location icon)
    assert {r["flag"] for r in _override_rows()} <= {"", "none"}


def test_alt_names_cover_common_search_terms():
    alt = {r["iso2"]: r["alt_names"].split(";") for r in _override_rows() if r["alt_names"]}
    assert "Korea" in alt["KR"]
    assert "Holland" in alt["NL"]
    assert all(a.strip() == a and a for names in alt.values() for a in names)


def test_run_report_lists_unmapped_place_labels(repo):
    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    rep = run(cfg, offline=True)
    unmapped = {(u["source"], u["raw_label"]): u["rows"] for u in rep.unmapped_places}
    assert unmapped == {("wikidata", "Kosovo"): 1, ("worldcuisines", "Atlantis"): 1}
    md = rep.to_markdown()
    assert "## Unmapped place labels" in md and "| wikidata | Kosovo | 1 |" in md
    saved = json.loads((cfg.staging_dir / "dq_report.json").read_text())
    assert len(saved["unmapped_places"]) == 2
