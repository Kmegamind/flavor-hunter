-- reason_reports (issue #83, feature 08 AC-08-14): "Report this reason" from the Today card menu.
--
-- One row per report: the dish and the exact reason text the user saw, for review. The app never shows that text
-- for that dish to that user again (apps/web/src/server/ai/reasons/reasons.ts).
--
-- A user table: it follows the five rules in 20261218090100_profiles.sql (user_id with cascade delete, RLS with one
-- policy per command limited to the owner, grants to authenticated only, an fh:user_data comment, an isolation-test
-- fixture in apps/web/tests/db/helpers.ts). dish_id is the catalog's text id with no foreign key, as in the activity
-- tables (20261218160000_user_activity_tables.sql). Postgres 15 compatible.

create table public.reason_reports (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references auth.users (id) on delete cascade,
    dish_id     text not null check (char_length(btrim(dish_id)) between 1 and 100),
    -- the reason as shown (template or generated), at most 1000 characters
    text        text not null check (char_length(btrim(text)) between 1 and 1000),
    created_at  timestamptz not null default now()
);
comment on table public.reason_reports is
    'Reasons a user reported from the Today card menu (dish id and text), for review; never shown to them again. '
    'fh:user_data reset=delete (Start over deletes them with the rest of the taste history).';

create index reason_reports_user_dish_idx on public.reason_reports (user_id, dish_id);

alter table public.reason_reports enable row level security;

create policy reason_reports_select_own on public.reason_reports
    for select to authenticated
    using ((select auth.uid()) = user_id);

create policy reason_reports_insert_own on public.reason_reports
    for insert to authenticated
    with check ((select auth.uid()) = user_id);

create policy reason_reports_update_own on public.reason_reports
    for update to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

create policy reason_reports_delete_own on public.reason_reports
    for delete to authenticated
    using ((select auth.uid()) = user_id);

revoke all on public.reason_reports from anon, authenticated;
grant select, insert, update, delete on public.reason_reports to authenticated;
