"""The committed staging fixtures (loaded by CI) must equal what phase 1 builds from the raw fixtures.

If this fails after a change to the staging code, regenerate them (see tests/fixtures/staging/README.md).
"""

from flavor_pipeline.config import load_config
from flavor_pipeline.run import OUT, run


def test_staging_fixtures_are_up_to_date(repo, staging_fixtures):
    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    run(cfg, skip_fetch=True)
    for f in OUT.values():
        fresh = (cfg.staging_dir / f).read_text(encoding="utf-8")
        committed = (staging_fixtures / f).read_text(encoding="utf-8")
        assert fresh == committed, f"{f} is stale: regenerate tests/fixtures/staging"
