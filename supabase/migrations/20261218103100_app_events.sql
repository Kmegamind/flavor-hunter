-- app_events and the My Taste badge flag (issue #31).
--
-- app_events: one row per product event, with the envelope from docs/features/README.md. Rows are written by
-- logEvent() (apps/web/src/server/events/) with the signed-in user's server client, so RLS checks the user_id.
-- Props carry ids, codes, counts and flags only: never an email, a name or free text (logEvent refuses them).
-- Follows the five user-table rules in 20261218090100_profiles.sql.

create table public.app_events (
    event_id       uuid primary key default gen_random_uuid(),
    user_id        uuid not null references auth.users (id) on delete cascade,
    -- snake_case name from a feature PRD's "Analytics events" table
    event_name     text not null check (event_name ~ '^[a-z][a-z0-9_]{0,63}$'),
    props          jsonb not null default '{}'::jsonb check (jsonb_typeof(props) = 'object'),
    -- when the browser says it happened; null for events raised on the server
    client_ts      timestamptz,
    -- when the server logged it
    server_ts      timestamptz not null default now(),
    -- a new session starts after 30 minutes without an event (SESSION_IDLE_MS in log-event.ts)
    session_id     uuid not null,
    app_version    text not null check (char_length(app_version) between 1 and 64),
    -- engine_config version behind the picks the event is about; null when no engine is involved
    engine_version text check (engine_version is null or char_length(engine_version) between 1 and 128)
);
comment on table public.app_events is
    'Product events (envelope in docs/features/README.md): ids, codes and counts only, no email, name or free text. '
    'fh:user_data reset=keep (Start over keeps the history; deleting the account deletes it through the cascade).';

-- logEvent reads the user's latest event to decide the session; analysis reads a user's events in order.
create index app_events_user_server_ts_idx on public.app_events (user_id, server_ts desc);

alter table public.app_events enable row level security;

create policy app_events_select_own on public.app_events
    for select to authenticated
    using ((select auth.uid()) = user_id);

create policy app_events_insert_own on public.app_events
    for insert to authenticated
    with check ((select auth.uid()) = user_id);

create policy app_events_update_own on public.app_events
    for update to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

create policy app_events_delete_own on public.app_events
    for delete to authenticated
    using ((select auth.uid()) = user_id);

revoke all on public.app_events from anon, authenticated;
grant select, insert, update, delete on public.app_events to authenticated;

-- The My Taste tab's dot badge (AC-03-19, AC-05-24, AC-06-05): set by a new stamp or Picks Refreshed, cleared
-- when My Taste is opened. apps/web/src/server/badge/ sets, clears and reads it.
alter table public.profiles
    add column my_taste_badge boolean not null default false;

comment on table public.profiles is
    'One row per user: display name, onboarding progress and the My Taste badge. '
    'fh:user_data reset=keep (Start over keeps the row and display_name, and resets onboarding_step to 1, '
    'onboarding_completed_at to null and my_taste_badge to false).';
