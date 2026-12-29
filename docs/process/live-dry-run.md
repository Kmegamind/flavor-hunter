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
   right before `live_migrate_wt.py` and `live_run.py`; #389 moves it into `live_guard.py`. The worktree also needs the
   git-ignored inputs of `data/external/` (`wikidata/`, `worldcuisines/`, `composition_draft/` with every owner review
   file and the current sheet), copied from the main checkout. From the PR worktree, against the scratch database, run `flavor-pipeline migrate` (the PR's
   new migrations), then `flavor-pipeline all --offline --skip-fetch --external-dir data/external`, the same command
   `live_run.py` runs. Its publish step writes only to the scratch database.
6. **Check.** Run the step's planned post-check queries against the scratch database. Compare them, the dbt
   PASS/WARN/ERROR counts and the run report with what the PR expects. Any error, any new warn, or any count that
   differs from the PR's expectation is a mismatch.
7. **Report and clean up.** Send the counts, warns and post-check results to the coordinator chat. On a mismatch, stop:
   fix it in the PR (green CI again), then make a new backup and a new dry run. Drop the scratch database or container.
   Delete the restored dump copy if one was made; the backup itself stays in `../live-backups`.

## Limits

- Never restore `raw.composition_owner_reviews` on live from an older backup. The restore command that
  `live_backup.py` prints uses `pg_restore --clean`, which drops the table, and its append-only trigger does not stop
  a drop; the owner's recorded verdicts would be lost (#381 safety review).

- Time-sensitive data, such as rows written by users between the backup and the real step, can still differ. The
  live step's own pre-check and post-check remain mandatory.
- Do not script these steps into `scripts/live/`. A future change to `live_backup.py`, for example a dry-run table
  preset, is a reviewed PR like any other change there.
