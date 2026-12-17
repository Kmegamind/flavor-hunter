# pipeline

Data pipeline: Python 3.12 (uv) for fetching, matching, labelling and validation; later a dbt project
(raw → staging → marts, with tests) and Dagster definitions. It must re-run from scratch with one command.

**Phase 1 (this folder today): no database.** Fetch the external sources, read our catalog, and write clean,
typed, tested staging CSVs plus a data-quality report. Phase 2 loads these into Postgres and dbt.

## One command

From the repo root:

```bash
uv run --project pipeline flavor-pipeline run
```

- Re-uses raw files already in `data/external/<source>/`; downloads only what is missing.
  `--refresh` re-downloads everything; `--offline` never touches the network.
- `flavor-pipeline fetch [--source worldcuisines|wikidata]` fetches only; `flavor-pipeline stage` builds staging
  from files on disk; `flavor-pipeline config` prints the resolved paths and where each came from.

Checks:

```bash
uv run --project pipeline pytest pipeline/tests
```

```bash
uv run --project pipeline ruff check pipeline
```

## Inputs and configuration

| Input | Where it comes from | Setting (env var / `pipeline/config.toml`) |
|---|---|---|
| Our catalog (master data), 2,237 dishes | outside the repo (publishing it is an open owner decision) | `FH_CATALOG_CSV` / `[catalog].csv` |
| Per-dish ISO country code (`co`) | prototype data file, outside the repo | `FH_CATALOG_COUNTRIES_JSON` / `[catalog].countries_json` |
| WorldCuisines food-kb (text columns) | Hugging Face datasets-server API | fetched into `FH_EXTERNAL_DIR/worldcuisines/` |
| Wikidata dishes (48 SPARQL queries) | query.wikidata.org | fetched into `FH_EXTERNAL_DIR/wikidata/` |

Precedence: CLI flag > environment variable > `pipeline/config.toml`. Relative paths in the config file are
resolved from the repo root. The default catalog path assumes the backup folder sits next to the repo
(`../_backup_2026-12-17/`); from a git worktree or another machine, set the two `FH_CATALOG_*` variables.
The catalog is never copied: the report records its path and sha256 instead.

Each fetch writes `manifest.json` next to the raw files: source URL, licence, User-Agent, and per file the
row count, size, sha256, fetch time and origin (`fetched`, `reused`, or `adopted` = found on disk without a
manifest, fetch time taken from the file's modification time). Requests send a generic User-Agent
(`flavor-hunter-pipeline/0.1 (research project)`).

## Outputs (`data/staging/`, git-ignored)

| File | One row per | Notes |
|---|---|---|
| `catalog_dishes.csv` | dish | typed; 17 dims checked in [0, 1]; 13 dietary statuses checked against the enum (shellfish, egg, soy added as `unknown`); ISO `country_code` + display name |
| `catalog_rejects.csv` | rejected catalog row | every error found for that row (empty when the catalog is clean) |
| `worldcuisines_dishes.csv` | WC dish | aliases, ISO country codes, course guess; **no** `text_description` (licence) |
| `worldcuisines_aliases.csv` | WC alias | placeholders and junk records removed |
| `wikidata_items.csv` | Wikidata item (QID) | non-dishes removed; course group; ISO country codes and region hints |
| `wikidata_aliases.csv` | Wikidata alias | |
| `wikidata_dropped.csv` | removed non-dish | brand, video-game recipe, pasta shape, ... |
| `countries.csv` | ISO code used anywhere | display name (Olympic usage for HK, MO, TW) and use counts per source |
| `country_label_map.csv` | raw country label per source | how each label was mapped: country / region / global / unmapped |
| `dq_report.md`, `dq_report.json` | run | rows in/out per step, drops and why, duplicates; history in `reports/` |

List-valued cells are JSON arrays (Postgres can cast them to `jsonb`). Booleans are `true`/`false`.

## Layout

```
pipeline/
  config.toml                 default paths
  src/flavor_pipeline/
    cli.py run.py config.py   command line, orchestration, settings
    normalize.py countries.py name keys (same rules as analysis/ matchers), ISO mapping + display names
    quality.py io.py          data-quality report, file helpers (atomic writes, sha256, manifests)
    fetch/                    worldcuisines.py, wikidata.py (+ http.py: User-Agent, retries)
    staging/                  catalog.py, worldcuisines.py, wikidata.py (pure functions)
  tests/                      pytest with small fixtures; no network
```
