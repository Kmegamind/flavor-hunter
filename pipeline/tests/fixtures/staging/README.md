# Staging fixtures

Small staging CSVs built by phase 1 from the raw fixtures next to this folder (`../catalog`, `../worldcuisines`,
`../wikidata`). CI loads them into a throwaway Postgres (`FH_STAGING_DIR=pipeline/tests/fixtures/staging`) and runs
`dbt build` on them. CI also runs the real seed catalog (`data/seed/catalog/`) with these raw fixtures for the
external sources, because CI does not fetch WorldCuisines or Wikidata (see `pipeline/README.md`, CI).
`tests/test_fixture_staging.py` fails when they no longer match what the staging code produces.

Regenerate from the repo root:

```bash
FH_CATALOG_CSV=pipeline/tests/fixtures/catalog/dishes.csv \
FH_CATALOG_COUNTRIES_JSON=pipeline/tests/fixtures/catalog/fh-data.json \
uv run --project pipeline flavor-pipeline stage --external-dir pipeline/tests/fixtures --staging-dir /tmp/fh-fixture-staging
cp /tmp/fh-fixture-staging/*.csv pipeline/tests/fixtures/staging/
```
