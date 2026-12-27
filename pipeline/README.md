# pipeline

Data pipeline: Python 3.12 (uv) for fetching, matching, labelling and validation, a dbt project
(raw → staging → marts, with tests), and Dagster definitions that show every step as an asset graph. It re-runs from scratch with one command.

- **Phase 1: files.** Fetch the external sources, read our catalog, write clean, typed, tested staging CSVs plus a
  data-quality report to `data/staging/`.
- **Phase 2: database.** Apply the SQL migrations in `supabase/migrations/`, load every staging CSV into the `raw`
  schema of a Postgres database, and build + test the dbt staging models (schema `staging`).

## One command, end to end

From the repo root, with `DATABASE_URL` set (see [Database](#database-local-postgres)):

```bash
uv run --project pipeline flavor-pipeline all
```

It runs fetch → stage → migrate → load → `dbt build` → data-quality report and mart exports
(`data/staging/marts/*.csv`, byte-identical for the same inputs) → publish → run report (`data/staging/run_report.md`
and `.json`: input manifests, output hashes, dbt exit code, publish counts, one fingerprint). It stops at the first
failure (a failed build never publishes). Flags: `--offline` (never
touch the network), `--refresh` (re-download raw files), `--skip-fetch` (build staging from raw files on disk),
`--no-migrate` (never change the schema: before any step, stop and write nothing if a file in
`supabase/migrations/` is not yet applied to the database, listing the pending files).

The weekly GitHub Actions run (`.github/workflows/pipeline-weekly.yml`, cron + manual trigger) runs
`flavor-pipeline all --no-migrate` against the `DATABASE_URL` repository secret: it refreshes data only, and
migrations reach that database only through an owner-approved manual run.

The steps one by one:

| Command | What it does |
|---|---|
| `flavor-pipeline run` | fetch (or reuse) raw sources, write staging CSVs + data-quality report (`--offline`, `--refresh`) |
| `flavor-pipeline fetch [--source worldcuisines\|wikidata]` | fetch only |
| `flavor-pipeline stage` | build staging from raw files already on disk (no network) |
| `flavor-pipeline config` | print the resolved paths and where each came from |
| `flavor-pipeline migrate` | apply pending `supabase/migrations/*.sql`, each once, each in its own transaction |
| `flavor-pipeline load` | truncate + COPY every staging CSV into its `raw.*` table in **one** transaction; prints row counts and fails (rolling everything back) if any table count differs from its CSV |
| `flavor-pipeline load-relabel --dishes <csv> --sources <csv> --manifest <file>` | #258, owner-gated, not part of `all`: check the relabel delivery (paths outside the repo, sha256 against the delivery's manifest, rubric `v2.3`/`v2.4` only, one row per dish id) and upsert it into `raw.relabel_dishes` + `raw.relabel_flavour_sources` by dish id + rubric version, in **one** transaction (a bad value keeps the previous load). Prints the rows per table and how many dishes are new after the load and will be published as `relabel_pending` (hidden from every user, AC-11-49; `publish` logs the published count). The next `dbt build` runs the relabel gates (`dbt/tests/relabel/`) and merges the relabel into the catalog; `publish` then serves it |
| `flavor-pipeline load-popularity --file <csv> --manifest <file>` | #259, owner-gated, not part of `all`, load only: check the popularity delivery pop-v1 (paths outside the repo, sha256 against the delivery's manifest, whose paths are relative to its own folder; scores in [0, 1], refused never clamped; enums; pop_home_CN and its source paired; one row per dish id; every dish id a catalog or relabelled dish) and upsert the seven fields into `raw.dish_popularity` by dish id, in **one** transaction (a bad value keeps the previous load; rows the file lacks are kept). p_eaten_owner, xcf_recipes, the Wikidata columns, pv60d_*, match_via and breadth are never loaded. The next `dbt build` runs the popularity gates (`dbt/tests/popularity/`) and places the values on `dim_dish` (no data → 0.05 / `none`; a version row inherits its concept); `publish` then serves them |
| `flavor-pipeline dbt build` | run dbt in `pipeline/dbt/` against `DATABASE_URL` (any dbt arguments work: `dbt test --select stg_countries`, `dbt docs generate`, ...) |
| `flavor-pipeline publish` | run the error-severity dbt tests, then copy the marts into the app catalog tables and make `data/seed/engine_config.json` the active engine configuration, in **one** transaction; nothing is written if a test fails |
| `flavor-pipeline all` | all of the above in order, plus the data-quality report before publish |

Prefix every command with `uv run --project pipeline`.

Checks:

```bash
uv run --project pipeline pytest pipeline/tests
```

```bash
uv run --project pipeline ruff check pipeline
```

Database tests create a throwaway database (`fh_test_<random>`) on the server in `DATABASE_URL` (or
`FH_TEST_DATABASE_URL`) and drop it afterwards; your loaded data is never touched. Without a database they are
skipped (in CI, `FH_REQUIRE_DB_TESTS=1` makes them fail instead).

## Dagster: the same steps as an asset graph

`pipeline/dagster_defs/` declares every step of `flavor-pipeline all` as a Dagster asset, so the lineage from the raw
sources to the app catalog is visible in one graph (AC-11-05):

`raw_files` (fetch) → `staging_csvs` (stage) → `raw/<table>` (load, after `migrations`) → one asset per dbt model
and seed (via dagster-dbt; the dbt tests become asset checks) → `dq_report` + `mart_exports` → `published_catalog`
(runs the publish gates itself, then publishes) → `run_report`.

Each asset calls the same function as the CLI, and a failed step skips everything after it, so a failed `dbt build`
never publishes. To see and run the graph (from `pipeline/`, with `DATABASE_URL` set in the environment or the
repo's `.env`):

```bash
mkdir -p ~/.dagster && cd pipeline && DAGSTER_HOME=~/.dagster uv run dagster dev
```

Open http://localhost:3000 → Assets → "View lineage", or Jobs → `full_pipeline` → Materialize all. The settings
(`offline`, `refresh`, `skip_fetch`, paths) are the `settings` resource in the launchpad. `DAGSTER_HOME` (outside the repo)
keeps the run history between sessions; without it Dagster keeps its run history in a temporary `.tmp_dagster_home_*` folder that is removed on exit.
The dbt manifest is written with `dbt parse` when the dbt project changed; nothing to do by hand.
`dagster dev` is for looking and running by hand: CI and the weekly run keep using `flavor-pipeline all`, and
`tests/test_dagster_defs.py` materialises every asset on the fixtures.

## Inputs and configuration

| Input | Where it comes from | Setting (env var / `pipeline/config.toml`) |
|---|---|---|
| Our catalog (master data), 2,237 dishes | `data/seed/catalog/dishes.csv`, published in the repo (CC BY 4.0) | `FH_CATALOG_CSV` / `[catalog].csv` |
| Per-dish ISO country code (`co`) | `data/seed/catalog/catalog-meta.json` (prototype data, in the repo) | `FH_CATALOG_COUNTRIES_JSON` / `[catalog].countries_json` |
| WorldCuisines food-kb (text columns) | Hugging Face datasets-server API | fetched into `FH_EXTERNAL_DIR/worldcuisines/` |
| Wikidata dishes (48 SPARQL queries) | query.wikidata.org | fetched into `FH_EXTERNAL_DIR/wikidata/` |

`DATABASE_URL` (Postgres connection string) comes from `--database-url` > environment > the repo root's
git-ignored `.env` file.

Precedence: CLI flag > environment variable > `pipeline/config.toml`. Relative paths in the config file are
resolved from the repo root. By default the catalog is the published copy in `data/seed/catalog/`
(see its [README](../data/seed/catalog/README.md)), so a fresh clone needs no private files; set the two
`FH_CATALOG_*` variables to run against another catalog. The report records the catalog's path and sha256.

Each fetch writes `manifest.json` next to the raw files: source URL, licence, User-Agent, and per file the
row count, size, sha256, fetch time and origin (`fetched`, `reused`, or `adopted` = found on disk without a
manifest, fetch time taken from the file's modification time). Requests send a generic User-Agent
(`flavor-hunter-pipeline/0.1 (research project)`).

Wikidata fetches are built to survive a busy query service (issue #129). The large queries (`country`,
`materials`, `direct_classes`, `native_labels`) run as 10 smaller shards, split by the last digit of the
item's QID. Queries run one at a time with a pause, and a `Retry-After` from the server is honoured. Rows are
de-duplicated and sorted before writing, so a file's sha256 changes only when its content does. When a group
still fails, the run does not stop. If a previous file exists, it is kept and staged, its manifest entry
keeps its original provenance plus `refresh_failed_at`, and the run exits 0 with a warning. With no previous
file, the remaining sources are still staged, but `run`/`fetch` exit 1 and `all` stops before the database.
Either way the data-quality report lists every failed group under "Fetch failures".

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
| `countries.csv` | ISO code used anywhere | display name (ISO short name, or the override in `data/seed/places/place_overrides.csv`) and use counts per source |
| `country_label_map.csv` | raw country label per source | how each label was mapped: country / region / global / unmapped (labels pycountry does not resolve go through `data/seed/places/place_labels.csv`) |
| `dq_report.md`, `dq_report.json` | run | rows in/out per step, drops and why, duplicates; history in `reports/` |

List-valued cells are JSON arrays (Postgres can cast them to `jsonb`). Booleans are `true`/`false`.

## Database (local Postgres)

Production will be Supabase (Postgres 15/17); every migration and model must run on **Postgres 15**. Locally we
practise on Postgres.app (it includes pgvector):

```bash
createdb flavor_hunter                                    # once (Postgres.app's bin folder must be on PATH)
echo 'DATABASE_URL=postgresql://<your-mac-user>@localhost:5432/flavor_hunter' > .env   # repo root, git-ignored
uv run --project pipeline flavor-pipeline all --offline
```

What ends up in the database:

| Schema | Made by | Contents |
|---|---|---|
| `raw` | migrations + `load` | one table per staging CSV: `catalog_dishes`, `catalog_rejects`, `wc_dishes`, `wc_aliases`, `wd_items`, `wd_aliases`, `wd_dropped`, `countries`, `country_label_map`; list cells as `jsonb`; every row has `_loaded_at` |
| `staging` | dbt (views) | `stg_catalog__dishes`, `stg_catalog__dietary` (long: dish_id, rule, status), `stg_wc__dishes`, `stg_wc__aliases`, `stg_wd__items`, `stg_wd__aliases`, `stg_countries`, `stg_places`; list columns as `text[]` |
| `seeds` | dbt seed | `place_overrides` (from `data/seed/places/place_overrides.csv`: display-name overrides and search aliases; `countries.py` reads the same file); `region_hues` (from `data/seed/places/region_hues.csv`: one tile hue 0-359 per cuisine region, #235 AC-11-41) |
| `marts` | dbt (tables) | `dim_place` (one row per ISO code: display name, flag, cuisine region, search aliases), `region_priors` (mean/SD per cuisine region × meal group × dimension; regions under 10 dishes borrow from the parent area, then from all dishes) |
| `supabase_migrations` | `migrate` | `schema_migrations`: which migration files have run (same table the Supabase CLI uses) |
| `extensions` | migration | `vector` (pgvector) |
| `public` | migration | type `dietary_status` (`not_compatible`, `variant_only`, `unknown`, `omit_on_request`, `compatible`) |

Rules the database enforces on load (a bad row fails the whole load): the 17 dims are `numeric` between 0 and 1,
the 13 statuses use the `dietary_status` enum, `meal_role`, `course_guess`, `course_group` and country codes have
CHECK constraints, list columns must be JSON arrays. dbt then tests keys, relationships between sources and to
`stg_countries`, accepted values, the 0–1 range, 13 rules per dish, and that shellfish/egg/soy are still `unknown`
for every dish (remove that test when labelling starts).

### dbt directly

`pipeline/dbt/profiles.yml` reads only environment variables (`PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`,
`DBT_ENV_SECRET_PGPASSWORD`, `PGSSLMODE`); `flavor-pipeline dbt ...` fills them from `DATABASE_URL`. To call dbt
yourself, export them and run `uv run --project pipeline dbt build --project-dir pipeline/dbt --profiles-dir pipeline/dbt`.

### Adding a migration

New file `supabase/migrations/<YYYYMMDDHHMMSS>_<what_it_does>.sql` (UTC timestamp, lower-case name), newer than
every existing one. Never edit a migration that has been applied anywhere; write a new one. `migrate` refuses a
pending file older than the last applied one.

### CI

The `pipeline` job in `.github/workflows/ci.yml` runs ruff, pytest (database tests included), `migrate` (twice;
the second run must apply nothing), `load` and `dbt build` against a throwaway `pgvector/pgvector:0.8.7-pg15`
container, twice:

1. on the committed fixture staging CSVs (`FH_STAGING_DIR=pipeline/tests/fixtures/staging`, see the README there);
2. on the real seed catalog: `stage --external-dir pipeline/tests/fixtures` (no network; WorldCuisines and Wikidata
   still come from the raw fixtures, because CI does not fetch them), then `load`, a row-count check (all 2,237
   dishes loaded, 0 rejects) and `dbt build`.

`pytest` also stages the seed catalog (`tests/test_seed_catalog.py`: 2,237 dishes, 1,680 mains, 0 rejects).

## Look at the data in psql (beginner's guide)

`psql` is Postgres's command-line client. Open it on the local database:

```bash
psql flavor_hunter          # or: psql "$DATABASE_URL"
```

Inside psql, lines starting with a backslash are psql commands; everything else is SQL and must end with `;`.

| Type this | To |
|---|---|
| `\dn` | list schemas (`raw`, `staging`, ...) |
| `\dt raw.*` | list the raw tables |
| `\dv staging.*` | list the dbt staging views |
| `\d+ raw.catalog_dishes` | show a table's columns, types and CHECK constraints |
| `\dT+ dietary_status` | show the enum values |
| `\x auto` | show wide rows vertically (try it before selecting from `catalog_dishes`) |
| `\q` | quit |

Queries to start with:

```sql
-- How many rows did the last load bring in?
select count(*) from raw.catalog_dishes;

-- Ten dishes, a few columns
select dish_id, canonical_name, country_name, meal_role, chili_heat
from staging.stg_catalog__dishes
order by canonical_name
limit 10;

-- Dishes per meal role
select meal_role, count(*) as dishes
from staging.stg_catalog__dishes
group by meal_role
order by dishes desc;

-- The five spiciest Thai mains
select canonical_name, chili_heat
from staging.stg_catalog__dishes
where country_code = 'TH' and meal_role = 'main'
order by chili_heat desc
limit 5;

-- Dietary status counts per rule (long form makes this one GROUP BY)
select rule, status, count(*)
from staging.stg_catalog__dietary
group by rule, status
order by rule, status;

-- Vegan mains (status `compatible`; `unknown` never counts as compatible)
select d.canonical_name, d.country_name
from staging.stg_catalog__dishes d
join staging.stg_catalog__dietary r on r.dish_id = d.dish_id
where r.rule = 'vegan' and r.status = 'compatible' and d.meal_role = 'main'
limit 20;

-- Countries with the most catalog dishes (join to the country dimension)
select c.display_name, count(*) as dishes
from staging.stg_catalog__dishes d
join staging.stg_countries c on c.country_code = d.country_code
group by c.display_name
order by dishes desc
limit 10;

-- Wikidata items for Japan (text[] column: use = any(...))
select label, course_group, sitelinks
from staging.stg_wd__items
where 'JP' = any(country_codes)
order by sitelinks desc
limit 10;

-- Which migrations have run?
select version, name from supabase_migrations.schema_migrations order by version;
```

Reading is always safe. Do not `update`/`delete` by hand: the next `flavor-pipeline load` replaces the raw tables
anyway, and schema changes go through a new migration file.

## Layout

```
pipeline/
  config.toml                 default paths
  src/flavor_pipeline/
    cli.py run.py config.py   command line, orchestration, settings
    database.py               DATABASE_URL resolution (flag > env > .env), split into dbt's env vars
    migrate.py load.py dbt.py apply supabase/migrations, COPY staging CSVs into raw.*, run dbt
    normalize.py countries.py name keys (same rules as analysis/ matchers), ISO mapping + display names
    quality.py io.py          data-quality report, file helpers (atomic writes, sha256, manifests)
    fetch/                    worldcuisines.py, wikidata.py (+ http.py: User-Agent, retries)
    staging/                  catalog.py, worldcuisines.py, wikidata.py (pure functions)
  dagster_defs/               Dagster assets for every step (assets.py), dbt models as assets (dbt_layer.py)
  dbt/                        dbt project: models/staging (8 views), models/marts (dim_place, region_priors), tests/, macros/
  tests/                      pytest with small fixtures; no network; fixtures/staging = what CI loads
```
