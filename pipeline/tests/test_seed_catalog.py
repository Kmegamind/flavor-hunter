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
    # v2.0.3-draft marks the rows relabelled in #128; v2.0.4-draft the plain soy sauce rows corrected in Batch B
    # (AC-11-85 Labelled rows, D6, coordinator confirmation 2026-12-29); every other row keeps the original v2.0.2-draft
    assert {r["label_version"] for r in rows} == {"v2.0.2-draft", "v2.0.3-draft", "v2.0.4-draft"}
    assert sorted(r["dish_id"] for r in rows if r["label_version"] == "v2.0.4-draft") == ["SEA-PH-026/ref"]


# #128: labels that contradicted the dish's own required ingredients (found by #14 / #16), relabelled.
# dish_id -> {catalog status column: new status}
RELABELLED_128 = {
    "SEU-FR-039/ref": {"dairy_status": "not_compatible"},    # Soupe au pistou: parmesan in the pistou
    "SEU-FR-040/ref": {"gluten_status": "not_compatible"},   # Bourride: croutons
    "AM-AND-014/ref": {"treenut_status": "not_compatible"},  # Tallarines verdes: pesto
    "EA-JP-029/ref": {"sesame_status": "not_compatible"},    # Tonjiru: shichimi
    "NEU-UK-039/ref": {"veg_status": "not_compatible"},      # Christmas pudding: suet
    "ME-TR-036/ref": {"veg_status": "not_compatible"},       # Kumpir: sausage topping
    "AF-NA-053/ref": {"vegan_status": "not_compatible"},     # Chebakia: honey
    "AF-NA-065/ref": {"vegan_status": "not_compatible"},     # Makroudh: honey
    "AM-BSC-057/ref": {"vegan_status": "not_compatible"},    # Acai bowl: honey
    "EA-JP-043/ref": {"fish_status": "not_compatible"},      # Doria: chicken or seafood
    "EA-CN-014/ref": {"fish_status": "not_compatible"},      # Mala xiang guo: seafood
    "SEA-TH-037/ref": {"fish_status": "not_compatible"},     # Moo kratha: seafood
}


def test_issue_128_relabelled_cells(staged):
    raw, _, _ = staged
    by_id = {r["dish_id"]: r for r in raw}
    for dish_id, cells in RELABELLED_128.items():
        row = by_id[dish_id]
        for col, status in cells.items():
            assert row[col] == status, (dish_id, col, row[col])
        assert row["label_version"] == "v2.0.3-draft", dish_id
    assert sorted(r["dish_id"] for r in raw if r["label_version"] == "v2.0.3-draft") == sorted(RELABELLED_128)


def test_seed_catalog_columns_documented():
    """Every column of dishes.csv appears in the README's column dictionary."""
    header = (SEED / "dishes.csv").read_text(encoding="utf-8").splitlines()[0].split(",")
    readme = (SEED / "README.md").read_text(encoding="utf-8")
    assert len(header) == 41
    missing = [c for c in header if f"`{c}`" not in readme]
    assert missing == []
