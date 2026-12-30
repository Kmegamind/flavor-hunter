# Dry run before a pipeline live step

Owner decision 2026-12-28, after PR #362: before a live step that runs the pipeline against live
(`scripts/live/live_run.py`), the main session (the session that runs live steps) first runs the same build on a local copy of live's data. It builds and
checks, never publishes to live, and reports the result to the coordinator chat. Live is touched only by the real step (`docs/process/hooks.md`).

Why: #362's first live run stopped at an error-severity dbt test. The cause was a `raw.dish_popularity` row that
exists only on live, so no fixture or CI run could show it. A dry run on live's own data finds that kind of failure
before live is touched. It does not replace the backup, pre-check, migration-order check or post-check.

## When

- Required before every `live_run.py` step.
- Not needed for a migration-only step (`live_migrate_wt.py`). The migrate tests and the pre-check cover those.
- A step that is rerun after a fix gets a new dry run, made from a new backup.

## Before starting: estimate and pre-flight (owner decision 2026-12-29)

Every check is run once, not retried until it passes. Before starting a dry run, a live step or a CI push, the main
session writes down, in the coordinator's HANDOFF file:

1. **Time estimate against the limit.** CI pytest shards: the projected seconds per shard from
   `pipeline/tests/_sharding.assign` over `pipeline/tests/shards.json` (6 shards of about 1,178 local seconds on
   2026-12-30, against the 30-minute job limit). CI minutes are up to about 0.8 x the projected local seconds / 60
   (PR #398: a 1,508-second shard took 19.6 min), so 1,178 s is about 16 min. A PR that adds or grows a test file
   re-measures it and recomputes before pushing; if any shard would pass 20 min in CI, add a shard or split the file
   first. Dry run about 2 min, live run about 8 min for the build (`flavor-pipeline all`, 577 dbt nodes on 2026-12-29);
   a run that takes three times its estimate is stopped and investigated, not restarted.
2. **Pre-flight, so a run does not fail on setup.** The PR worktree contains `origin/main` (step 5); it holds the
   git-ignored inputs (`data/external/wikidata/`, `worldcuisines/`, `composition_draft/` equal to the main checkout's);
   any snapshot made on the scratch database for comparison lives in a schema and with column names that no dbt test
   scans (no `draft_sha256`, no table named like `%composition_draft%` or `%ingredients_draft%`: the AC-11-55 check
   `int_draft_relations_outside_intermediate` fails on them, as it did in #385's first dry run).
3. **Live's statement timeout on scratch.** Live cancels any statement after 2 minutes (`statement_timeout`
   120000, read on 2026-12-29), so the scratch database gets `alter database <scratch> set statement_timeout = '2min'`
   right after it is created. Live runs up to about 4 times as slow as scratch per node (#394 on 2026-12-30:
   `int_dietary_ingredient_hits` 6.4 s on scratch, 23.0 s on live; the whole build 1m17s on scratch, 7m12s on live).
   Every dry-run node, times 4, must stay under half of live's timeout, that is under 15 s on scratch. A node over
   15 s goes live only if the previous live run's `pipeline/dbt/target/run_results.json` shows it under 60 s there, or
   after it is made faster. A node a PR adds stays under 10 s on the seed catalog. Batch B's first live run (#397, 2026-12-29) stopped on a test that took 139 s on a scratch copy
   without this timeout.

## Steps

All local, with no secret on the command line. Use a scratch database that is created for this run and deleted
afterwards. Every dump, log and copy stays outside the repo or in a git-ignored folder.

**No command in a dry run may load `.env.live`**, and none of the `scripts/live/` helpers except the step 1 backup
may run. `DATABASE_URL` is set for one command at a time, in that command's own shell, to the scratch database.
Pass it to every `flavor-pipeline` command with `--database-url` as well, so the CLI's fallback to the repo's `.env`
never applies.

**Target guard**, before each command that writes (the migrate in step 3, the restore in step 4 and the build in
step 5): check that the `DATABASE_URL` host is `localhost` or `127.0.0.1`. Then check that
`select inet_server_addr(), current_database()` through that URL returns the local container's address and the
scratch database's name. If either check fails, stop and do not run the command.

1. **Backup first.** Make the step's normal backup with `live_backup.py` (fixed form, `docs/process/hooks.md`). For a
   dry run, the table list also includes:
   - every `raw.*` table, not only the ones the PR changes (`load` reloads some of them from files; the rest, such as
     the relabel, popularity and approval deliveries, exist only on live);
   - any `public.*` user table that a dbt model reads (none as of 2026-12-28).

   The same backup counts for the real step's 2-hour window.
2. **Scratch database that matches live.** Live runs Postgres 17 with `jit = off` (read on 2026-12-28 with
   `select current_setting('server_version'), current_setting('jit')` through `live_ro_q.py`). Re-read both before
   each dry run. Use a throwaway local container of the same major version with pgvector (for example
   `pgvector/pgvector:pg17`) and set `jit = off`. Postgres.app 19 on the dev machine does not match.
   CI runs Postgres 15 with JIT on, which is why #362 timed out in CI and not locally.
   Match live's collation as well: read `datlocprovider` and `datcollate` from `pg_database` for live's database
   (ICU, `en-US`, on 2026-12-28) and create the scratch database with the same provider and locale. Re-read both
   before each dry run, like the version and `jit`. A libc-collation scratch database dropped 2 WorldCuisines aliases
   that live keeps, in #369's first dry run, because the dedup order of non-Latin text differs.
3. **Schema as live has it.** Point `DATABASE_URL` at the scratch database only, in the shell of this one command,
   never in `.env.live`. Run `flavor-pipeline migrate` from a checkout of `main` at the last version applied live.
   Then check that `select max(version) from supabase_migrations.schema_migrations` on scratch equals the same query
   on live (pre-check). The ledger is not restored from the dump, because `migrate` writes its own.
4. **Restore live's data.** Run `pg_restore --data-only --disable-triggers` from the dump into the scratch database,
   using the tables listed in step 1.
5. **Run the PR's build.** First check that the PR worktree contains current `origin/main` (coordinator default
   2026-12-29): after `git fetch origin`, `git merge-base --is-ancestor origin/main HEAD` in the worktree must succeed.
   If it fails, stop: merge `main` into the PR, wait for green CI and start the dry run again. Otherwise the live step
   would run pipeline code older than what is already live (#385 branched before #381 merged). The same check applies
   right before `live_migrate_wt.py` and `live_run.py`, which refuse on their own since #389 (`live_guard.py`). The worktree also needs the
   git-ignored inputs of `data/external/` (`wikidata/`, `worldcuisines/`, `composition_draft/` with every owner review
   file and the current sheet), copied from the main checkout. From the PR worktree, against the scratch database, run `flavor-pipeline migrate` (the PR's
   new migrations), then `flavor-pipeline all --offline --skip-fetch --external-dir data/external`, the same command
   `live_run.py` runs. Its publish step writes only to the scratch database.
   **Build `main` first when the draft folder holds a sheet or a review file** (coordinator decision 2026-12-30,
   #420). Before the PR's build, run `flavor-pipeline dbt build` (not `all`) from a checkout of `main` against the
   scratch database. `all` stages before it builds, and on a fresh scratch database the draft models do not exist
   yet, so the composition gate approves nothing there (AC-11-104 (f), undefined-table case). Building `main`'s models
   first makes the PR's gate see the real state; without it the dry run would show 0 approvals instead of the real
   number. Use `dbt build`, not `all`: `main`'s `all` would run its own gate and load its approvals into scratch first,
   which skews the counts the PR's dry run compares.
6. **Check.** Run the step's planned post-check queries against the scratch database. Compare them, the dbt
   PASS/WARN/ERROR counts and the run report with what the PR expects. Any error, any new warn, or any count that
   differs from the PR's expectation is a mismatch.
7. **Report and clean up.** Send the counts, warns and post-check results to the coordinator chat. On a mismatch, stop:
   fix it in the PR (green CI again), then make a new backup and a new dry run. Drop the scratch database or container.
   Delete the restored dump copy if one was made; the backup itself stays in `../live-backups`.

## Limits

- Never restore `raw.composition_owner_reviews` or `raw.composition_refused_wrongs` (AC-11-88) on live from an older
  backup. The restore command that `live_backup.py` prints uses `pg_restore --clean`, which drops the table, and its
  append-only trigger does not stop a drop; the owner's recorded verdicts would be lost (#381 safety review).
- A load that changes only git-ignored inputs (for example an owner-marked review sheet) still needs an open PR with
  green checks, because `live_run.py` runs only from one. Cut it from current `main` and give it a small real change
  that does not alter the build, so the live build is exactly `main` plus those inputs and no unmerged code rides along
  (coordinator default 2026-12-29). It must be a PR whose required checks all run green: a docs-only PR skips the code
  jobs, and the guard rightly refuses skipped checks. Its dry run checks the same counts as any other step.

- Time-sensitive data, such as rows written by users between the backup and the real step, can still differ. The
  live step's own pre-check and post-check remain mandatory.
- Do not script these steps into `scripts/live/`. A future change to `live_backup.py`, for example a dry-run table
  preset, is a reviewed PR like any other change there.
