-- Minimal stand-ins for the Supabase pieces that user tables reference (issue #30), created ONLY on a plain
-- Postgres that lacks them: the CI `pipeline` job (pgvector/pgvector pg15), Postgres.app and throwaway test
-- databases, where `flavor-pipeline migrate` applies every migration. On Supabase (the real project and the local
-- stack) `auth.users` already exists, so this file changes nothing there.
--
-- What a plain Postgres gets:
--   roles anon, authenticated, service_role (nologin), as named in RLS policies and grants;
--   schema auth with table auth.users (id only), the target of every user_id foreign key;
--   auth.uid(), reading the request's JWT subject the way Supabase's version does (null outside a request).
-- RLS is only exercised against the Supabase stack (apps/web/tests/db/); these stand-ins exist so the same
-- migrations also apply cleanly where the data pipeline runs.

do $$
begin
    if to_regclass('auth.users') is not null then
        return; -- Supabase: the real auth schema is in place
    end if;

    if not exists (select 1 from pg_roles where rolname = 'anon') then
        create role anon nologin noinherit;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then
        create role authenticated nologin noinherit;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then
        create role service_role nologin noinherit bypassrls;
    end if;

    create schema if not exists auth;
    create table auth.users (id uuid primary key);
    comment on table auth.users is
        'Stand-in for Supabase Auth users on plain Postgres (20261218090000_auth_stub_for_plain_postgres.sql).';

    create function auth.uid() returns uuid
        language sql stable
        as $fn$
            select coalesce(
                nullif(current_setting('request.jwt.claim.sub', true), ''),
                nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
            )::uuid
        $fn$;
    comment on function auth.uid() is
        'Stand-in for Supabase auth.uid() on plain Postgres: the JWT subject of the current request, else null.';
end
$$;
