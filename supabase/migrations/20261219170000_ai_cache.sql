-- AI result cache (issue #76, feature 08, AC-08-06), read and written by apps/web/src/server/ai/cache.ts via
-- runAiCall. Two tables, because the two kinds of result have different owners:
--
--   ai_cache       results that do not depend on the user (lookup by normalised text, enrichment), shared across
--                  users. No user id. Server-only: row level security on with NO policies and no privileges for
--                  anon or authenticated, so only the server's secret-key client (service_role) reads or writes it.
--                  A signed-in user therefore cannot plant a row that other users would be served.
--                  Marked `fh:server_only` (checked by apps/web/tests/db/server-only-tables.test.ts).
--   ai_user_cache  per-user results (reasons per user and dish, recipes per user, dish and adjustment set). A user
--                  table: it follows the five rules in 20261218090100_profiles.sql. A user can only read or change
--                  their own rows; the app re-validates every cached row against the output schema on read and
--                  applies the same checks as to a fresh answer, so editing one's own row harms no one else.
--
-- Only a sha-256 hash of the request key is stored (key_hash), never typed text, prompt text or the user id in the
-- key. Rows expire at expires_at; the app ignores expired rows and the next fresh answer replaces them (upsert).
-- Postgres 15 compatible: these migrations also run on plain Postgres in the CI pipeline job.

-- ------------------------------------------------------------------ ai_cache (shared, server-only)
create table public.ai_cache (
    kind        text not null check (kind in ('lookup', 'enrich')),
    -- sha-256 hex of kind, model, prompt instructions and the request key (apps/web/src/server/ai/cache.ts)
    key_hash    text not null check (key_hash ~ '^[0-9a-f]{64}$'),
    -- model id that produced the output
    model       text not null check (char_length(btrim(model)) between 1 and 100),
    -- the schema-valid model output
    output      jsonb not null,
    created_at  timestamptz not null default now(),
    expires_at  timestamptz not null,
    primary key (kind, key_hash),
    check (expires_at > created_at)
);
comment on table public.ai_cache is
    'Shared AI results that do not depend on the user (lookup, enrich), keyed by a hash. No user id. '
    'fh:server_only (RLS on, no policies, no client privileges: only the server secret key reads or writes it).';

alter table public.ai_cache enable row level security;

revoke all on public.ai_cache from anon, authenticated, service_role;
grant select, insert, update, delete on public.ai_cache to service_role;

-- ------------------------------------------------------------------ ai_user_cache (per user)
create table public.ai_user_cache (
    user_id     uuid not null references auth.users (id) on delete cascade,
    kind        text not null check (kind in ('reasons', 'recipe', 'recipe_revise')),
    -- sha-256 hex of kind, model, prompt instructions and the request key (dish id, adjustment set, ...)
    key_hash    text not null check (key_hash ~ '^[0-9a-f]{64}$'),
    model       text not null check (char_length(btrim(model)) between 1 and 100),
    output      jsonb not null,
    created_at  timestamptz not null default now(),
    expires_at  timestamptz not null,
    primary key (user_id, kind, key_hash),
    check (expires_at > created_at)
);
comment on table public.ai_user_cache is
    'Per-user AI results (reasons, recipes), keyed by a hash of dish and adjustments. '
    'fh:user_data reset=delete (Start over deletes them: reasons cite the taste history being reset).';

alter table public.ai_user_cache enable row level security;

create policy ai_user_cache_select_own on public.ai_user_cache
    for select to authenticated
    using ((select auth.uid()) = user_id);

create policy ai_user_cache_insert_own on public.ai_user_cache
    for insert to authenticated
    with check ((select auth.uid()) = user_id);

create policy ai_user_cache_update_own on public.ai_user_cache
    for update to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

create policy ai_user_cache_delete_own on public.ai_user_cache
    for delete to authenticated
    using ((select auth.uid()) = user_id);

revoke all on public.ai_user_cache from anon, authenticated;
grant select, insert, update, delete on public.ai_user_cache to authenticated;

-- The rate limits (AC-08-02) read a user's ai_calls rows of the last day; ai_calls_user_created_idx (in
-- 20261218120000_ai_calls.sql) already serves that query, so no new index is needed.
