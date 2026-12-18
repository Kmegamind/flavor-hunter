-- ai_calls (issue #37, feature 08, AC-08-03): one row per AI call, written by apps/web/src/server/ai/run.ts.
-- Holds what reliability review and the per-user rate limits (AC-08-02) need: kind, outcome, latency, model id,
-- token counts. Never prompt text or generated text (AC-08-04).
-- Follows the user-table conventions in 20261218090100_profiles.sql (RLS, one policy per command, cascade delete).

create table public.ai_calls (
    id          bigint generated always as identity primary key,
    user_id     uuid not null references auth.users (id) on delete cascade,
    kind        text not null check (kind in ('lookup', 'reasons', 'recipe', 'recipe_revise', 'enrich')),
    outcome     text not null
                check (outcome in ('ok', 'invalid', 'banned_term', 'timeout', 'error', 'rate_limited')),
    latency_ms  integer not null check (latency_ms >= 0),
    -- model id the API reported (or the pinned id when the call failed before a response)
    model       text not null check (char_length(btrim(model)) between 1 and 100),
    tokens_in   integer check (tokens_in >= 0),
    tokens_out  integer check (tokens_out >= 0),
    -- true when the result came from ai_cache (AC-08-06) instead of a new call
    cached      boolean not null default false,
    created_at  timestamptz not null default now()
);
comment on table public.ai_calls is
    'One row per AI call: kind, outcome, latency, model id, tokens. No prompt or output text. '
    'fh:user_data reset=keep (Start over keeps the rows: they are call history for reliability review and rate '
    'limits, not taste data; deleting the account deletes them).';

-- Rate limits count a user's recent calls.
create index ai_calls_user_created_idx on public.ai_calls (user_id, created_at desc);

alter table public.ai_calls enable row level security;

create policy ai_calls_select_own on public.ai_calls
    for select to authenticated
    using ((select auth.uid()) = user_id);

create policy ai_calls_insert_own on public.ai_calls
    for insert to authenticated
    with check ((select auth.uid()) = user_id);

create policy ai_calls_update_own on public.ai_calls
    for update to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

create policy ai_calls_delete_own on public.ai_calls
    for delete to authenticated
    using ((select auth.uid()) = user_id);

revoke all on public.ai_calls from anon, authenticated;
grant select, insert, update, delete on public.ai_calls to authenticated;
