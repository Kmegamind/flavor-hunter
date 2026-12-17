import shutil
from pathlib import Path

import pytest

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
def fixtures() -> Path:
    return FIXTURES


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    """A throwaway repo layout: raw files copied from fixtures, plus a config.toml pointing at them."""
    ext = tmp_path / "data" / "external"
    shutil.copytree(FIXTURES / "worldcuisines", ext / "worldcuisines")
    shutil.copytree(FIXTURES / "wikidata", ext / "wikidata")
    (tmp_path / "pipeline").mkdir()
    (tmp_path / "pipeline" / "config.toml").write_text(
        "[catalog]\n"
        f'csv = "{(FIXTURES / "catalog" / "dishes.csv").as_posix()}"\n'
        f'countries_json = "{(FIXTURES / "catalog" / "fh-data.json").as_posix()}"\n'
        "[paths]\n"
        'external = "data/external"\n'
        'staging = "data/staging"\n',
        encoding="utf-8",
    )
    return tmp_path
