# supabase

Every database change is a SQL file in `migrations/`, named like the Supabase CLI expects:
`YYYYMMDDHHMMSS_description.sql` (UTC timestamp, lower-case description). Never edit the live database by hand,
and never edit a migration that has already been applied anywhere: add a new one.
RLS is enabled on every user table.

Apply them with `uv run --project pipeline flavor-pipeline migrate` (local Postgres or any `DATABASE_URL`): each
pending file runs once, in order, in its own transaction, and is recorded in
`supabase_migrations.schema_migrations`, the same table the Supabase CLI uses. See `pipeline/README.md`.

Every migration must run on Postgres 15 (the oldest Supabase major we target); CI checks this on a
`pgvector/pgvector:0.8.7-pg15` container.

| Migration | What it creates |
|---|---|
| `20261217120000_enable_pgvector.sql` | schema `extensions`, extension `vector` |
| `20261217120100_raw_schema.sql` | type `public.dietary_status`; schema `raw` with one table per pipeline staging CSV |
