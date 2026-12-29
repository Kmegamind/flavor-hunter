-- Idle-in-transaction timeout for the database (issue #393; coordinator default 2026-12-29, owner yes).
--
-- A session left open inside a transaction (for example a crashed pipeline step or an abandoned psql session)
-- holds its locks until someone ends it; a later `load`, `publish` or migration then waits on it. With this setting
-- Postgres ends such a session after 5 minutes idle inside a transaction, so its locks are released.
--
-- This migration changes no schema and no row: it only sets a database-level default
-- (ALTER DATABASE ... SET idle_in_transaction_session_timeout = '5min') on the current database, named through
-- current_database() so the same file works locally, in CI and on live. New sessions pick it up; a role- or
-- session-level setting still wins. Idempotent: running it again sets the same value.
-- Postgres 15 compatible.

do $$
begin
    execute format('alter database %I set idle_in_transaction_session_timeout = %L',
                   current_database(), '5min');
end;
$$;
