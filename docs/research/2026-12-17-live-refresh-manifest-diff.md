# First live `--refresh` run: manifest comparison (issue #19)

Date: 2026-12-17. Pipeline at `origin/main` (`flavor-pipeline` 0.1.0, User-Agent
`flavor-hunter-pipeline/0.1.0 (research project)`).

## Why

Until now the fetchers had only been tested against fake HTTP responses (see the known issue
"fetchers only tested against fake responses"). This run calls the real sources once and compares the
new manifests (rows and sha256 per file) with the ones already on disk.

## Method

1. **Before:** a read-only copy of the existing `data/external/` (files fetched earlier on 2026-12-17 by
   the analysis scripts and adopted by the pipeline, every entry `origin: adopted`). Staged offline
   (`flavor-pipeline run --offline`) into a scratch folder as the baseline.
2. **After:** `flavor-pipeline run --refresh` with `FH_EXTERNAL_DIR` and `FH_STAGING_DIR` pointing at an
   empty scratch folder, so the committed checkout's `data/external/` was not touched.
3. The run failed on two Wikidata groups (below), so the documented resume path was tried once:
   `flavor-pipeline run` (no `--refresh`), which re-fetches only the groups whose files are missing.
4. Manifests compared file by file; where the hash changed, rows were compared as sets to separate
   "order changed" from "content changed".

Fetched data stayed in the scratch folder; none of it is committed.

## Results

### Run outcomes

| Run | Wall time | Exit | WorldCuisines | Wikidata groups fetched | Wikidata groups failed |
|---|---:|---:|---|---:|---|
| 1: `run --refresh` | 47 min 30 s | 1 | 1/1 ok | 46/48 | `country`, `materials` (4/4 attempts each) |
| 2: `run` (resume) | 6 min 16 s | 1 | reused | 1/2 (`country`) | `materials` (4/4 attempts) |

Every failed attempt had the same cause: the WDQS response body was cut off partway through, between 1.0
and 4.5 MB (`IncompleteRead`, or `json` errors such as "Invalid control character", "Unterminated
string"). This fits WDQS stopping a large streamed result at its server-side time limit. The same
`materials` query succeeded earlier on 2026-12-17, so the failure depends on server load and is not
a query bug. Total: `materials` failed 8 of 8 attempts and `country` failed 5 of 6 (it succeeded on the
second attempt of run 2); 13 of 14 attempts at these two queries were truncated.

### Rows per source (before vs after resume)

| Source | Files | Rows before | Rows after | Delta | Same sha256 |
|---|---:|---:|---:|---:|---:|
| WorldCuisines | 2 | 4,828 | 4,828 | 0 | 2 / 2 |
| Wikidata (47 files fetched) | 47 | 173,515 | 173,559 | +44 | 3 / 47 |
| Wikidata `materials.json` | 1 | 35,325 | not fetched | n/a | n/a |

WorldCuisines is byte-identical (`food_kb_text.json` sha256 `701e07d2baef…`, `food_kb_text.csv`
`8c6ef304dfe3…`, 2,414 rows each).

### Wikidata: why 44 of 47 hashes changed

| Kind of change | Files | Detail |
|---|---:|---|
| Identical bytes | 3 | `cat_appetizer`, `cat_kebab`, `cat_main_course` |
| Same rows, different order only | 37 | e.g. `cat_dessert` 2,335 = 2,335 rows; the set of rows is equal |
| Same distinct rows, more duplicates | 1 | `country.json`: +2 duplicate rows, no new distinct row |
| Real content change | 6 | see below |

Files with a row-count or content change (all small and consistent with normal Wikidata edits during one
afternoon):

| File | Rows before | Rows after | Rows removed | Rows added |
|---|---:|---:|---:|---:|
| `cat_drink.json` | 35,238 | 35,269 | 0 | 31 |
| `direct_classes.json` | 46,727 | 46,733 | 0 | 2 distinct (+6 rows incl. duplicates) |
| `cuisine.json` | 5,099 | 5,101 | 0 | 1 distinct (+2 rows incl. duplicates) |
| `country.json` | 13,588 | 13,590 | 0 | 0 distinct (+2 duplicate rows) |
| `labels.json` | 20,191 | 20,192 | 4 | 4 (sitelink count +1 on 4 items, e.g. tonkotsu ramen 14 → 15) |
| `cat_condiment.json`, `cat_sauce.json` | 1,666 / 681 | 1,667 / 682 | 0 | 1 each |
### Staging

Baseline staging (before) wrote: catalog 2,237; WorldCuisines dishes 2,414, aliases 4,499; Wikidata
items 14,231, aliases 7,546, dropped 1,629; countries 210; country labels 613. No "after" staging
exists: `run` stops at the fetch error, so a single failed group blocks staging for all sources.

## Findings (proposed known issues)

1. **Large WDQS queries fail under load.** `materials` (about 35k rows, about 1.7 MB as saved; larger
   on the wire) and `country` were truncated in 13 of 14 attempts. Retries with linear back-off are not
   enough. Options: page the query (`LIMIT`/`OFFSET` with `ORDER BY`), split by property (`P186` and
   `P527` separately), or fall back to the previous file with a warning.
2. **Hashes are not stable across fetches.** The SPARQL queries have no `ORDER BY`, so 37 files got a
   new sha256 with identical content. Sorting rows before writing would make the hash a real change
   signal.
3. **A failed `--refresh` drops the old file from the manifest.** On failure `sync_source` keeps the old
   file on disk but writes no manifest entry for it; the next run re-records it as `adopted`. The
   manifest then no longer shows where that file came from.
4. **One failed group blocks all staging.** `run` raises before staging, so WorldCuisines and the 46
   good Wikidata files are not staged either. A refresh of the real `data/external/` would leave the
   previous `materials.json` in place, so staging could continue on old data with a warning.

## Reproduce

```bash
export FH_EXTERNAL_DIR=/path/to/scratch/external FH_STAGING_DIR=/path/to/scratch/staging
uv run --project pipeline flavor-pipeline run --refresh   # about 48 min, needs network
uv run --project pipeline flavor-pipeline run             # resume: re-fetch only missing groups
```
