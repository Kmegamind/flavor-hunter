-- Issue #282: the user's "Not the version I know" picks (docs/features/11-data-model.md AC-11-54; 12 AC-12-05,
-- AC-12-24; 02 AC-02-36; 04 AC-04-17).
--
--   user_version_choices  one row per confirmed version pick: the concept and the version the user knows. The live
--                         choice of a concept is its newest row with undone_at null; Today and Swipe show that version
--                         when it passes the user's rules (AC-12-24). Undo sets undone_at (PRD rule 4); the row is
--                         kept, so the version chosen before is the choice again.
--
-- The server checks every pick before it writes (apps/web/src/server/picker/picker.ts): the version must be another
-- version of the same concept and pass the shared eligibility function (AC-12-30). Dish and concept ids are text and
-- point at the catalog without a foreign key, as every user table does (the catalog is reloaded as a whole).
--
-- Follows the five user-table rules in 20261218090100_profiles.sql: user_id with cascade delete, RLS with one own-row
-- policy per command, grants to authenticated only, an fh:user_data comment (Start over deletes the rows, AC-09-12),
-- and an isolation-test fixture in apps/web/tests/db/helpers.ts.
-- Postgres 15 compatible: these migrations also run on plain Postgres in the CI pipeline job.

create table public.user_version_choices (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references auth.users (id) on delete cascade,
    concept_id  text not null check (char_length(btrim(concept_id)) between 1 and 100),
    version_id  text not null check (char_length(btrim(version_id)) between 1 and 100),
    created_at  timestamptz not null default now(),
    -- set by Undo (PRD rule 4); the row is kept
    undone_at   timestamptz check (undone_at is null or undone_at >= created_at)
);
comment on table public.user_version_choices is
    'The version of a concept the user knows ("Not the version I know", AC-11-54, AC-12-05): the newest live row of a '
    'concept is its version_choice; Undo sets undone_at. '
    'fh:user_data reset=delete (Start over deletes the rows).';

create index user_version_choices_user_concept_idx
    on public.user_version_choices (user_id, concept_id, created_at desc);

-- Undo is stamped by the database clock, not the caller's (a server clock behind the database's would otherwise
-- write an undone_at before created_at), and the first undo wins: undoing again keeps the original time
-- (as user_signals_stamp_undo in 20261218150000_user_onboarding_tables.sql).
create function public.user_version_choices_stamp_undo() returns trigger
    language plpgsql
    set search_path = ''
as $$
begin
    if new.undone_at is not null then
        new.undone_at := coalesce(old.undone_at, now());
    end if;
    return new;
end;
$$;
revoke all on function public.user_version_choices_stamp_undo() from public, anon, authenticated;

create trigger user_version_choices_stamp_undo
    before update of undone_at on public.user_version_choices
    for each row execute function public.user_version_choices_stamp_undo();

-- Row level security: one policy per command, own rows only (rules 2 and 3 in 20261218090100_profiles.sql).
-- (select auth.uid()) is evaluated once per statement instead of once per row.
alter table public.user_version_choices enable row level security;
create policy user_version_choices_select_own on public.user_version_choices
    for select to authenticated using ((select auth.uid()) = user_id);
create policy user_version_choices_insert_own on public.user_version_choices
    for insert to authenticated with check ((select auth.uid()) = user_id);
create policy user_version_choices_update_own on public.user_version_choices
    for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy user_version_choices_delete_own on public.user_version_choices
    for delete to authenticated using ((select auth.uid()) = user_id);
revoke all on public.user_version_choices from anon, authenticated;
grant select, insert, delete on public.user_version_choices to authenticated;
-- A user may update undone_at only (AC-11-54), as user_signals does.
grant update (undone_at) on public.user_version_choices to authenticated;
