"""The published seed catalog (data/seed/catalog/) passes catalog staging with no rejects.

These tests read the real 2,237-dish catalog that ships with the repo, so CI checks real data, not only fixtures.
"""

from collections import Counter

import pytest

from flavor_pipeline.config import PIPELINE_DIR
from flavor_pipeline.staging import catalog as st_catalog

SEED = PIPELINE_DIR.parent / "data" / "seed" / "catalog"


@pytest.fixture(scope="module")
def staged():
    raw = st_catalog.load_csv(SEED / "dishes.csv")
    co_by_id = st_catalog.load_country_codes(SEED / "catalog-meta.json")
    rows, rejects, _ = st_catalog.stage(raw, co_by_id)
    return raw, rows, rejects


def test_seed_files_present():
    assert (SEED / "dishes.csv").is_file()
    assert (SEED / "catalog-meta.json").is_file()
    assert (SEED / "README.md").is_file()
    assert (PIPELINE_DIR.parent / "data" / "seed" / "LICENSE").is_file()


def test_seed_catalog_stages_without_rejects(staged):
    raw, rows, rejects = staged
    assert len(raw) == 2237
    assert rejects == []
    assert len(rows) == 2237
    assert Counter(r["meal_role"] for r in rows)["main"] == 1680


def test_seed_catalog_provenance_is_llm_draft(staged):
    _, rows, _ = staged
    assert {r["rating_source"] for r in rows} == {"llm_draft"}
    assert {r["label_version"] for r in rows} == {"v2.0.2-draft"}


def test_seed_catalog_columns_documented():
    """Every column of dishes.csv appears in the README's column dictionary."""
    header = (SEED / "dishes.csv").read_text(encoding="utf-8").splitlines()[0].split(",")
    readme = (SEED / "README.md").read_text(encoding="utf-8")
    assert len(header) == 41
    missing = [c for c in header if f"`{c}`" not in readme]
    assert missing == []
