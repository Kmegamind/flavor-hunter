-- profiles (issue #30, feature 09): one row per signed-in user, and the template every later user table follows.
--
-- Conventions for every table holding user data (checked by apps/web/tests/db/rls-coverage.test.ts, which finds
-- user tables by their user_id column, and proven by apps/web/tests/db/isolation.test.ts):
--   1. user_id uuid not null references auth.users (id) on delete cascade  (deleting the account deletes the rows)
--   2. row level security enabled, with one policy each for select, insert, update and delete, `to authenticated`,
--      limited to (select auth.uid()) = user_id  (update has it in both USING and WITH CHECK)
--   3. privileges granted to authenticated only; the signed-out anon role gets none
--   4. a table comment containing `fh:user_data reset=delete` (Start over deletes the user's rows) or
--      `fh:user_data reset=keep` (Start over keeps the row; the Start over function resets the fields it names)
--   5. an isolation-test fixture row in apps/web/tests/db/helpers.ts (USER_TABLE_FIXTURES)

create table public.profiles (
    user_id                 uuid primary key references auth.users (id) on delete cascade,
    -- shown in the app; null until the user sets one
    display_name            text check (display_name is null or char_length(btrim(display_name)) between 1 and 80),
    -- the onboarding screen to resume at (feature 01); 1 = first screen
    onboarding_step         smallint not null default 1 check (onboarding_step >= 1),
    -- set when onboarding is finished; null = send the user to onboarding (AC-09-03)
    onboarding_completed_at timestamptz,
    created_at              timestamptz not null default now()
);
comment on table public.profiles is
    'One row per user: display name and onboarding progress. '
    'fh:user_data reset=keep (Start over keeps the row and display_name, and resets onboarding_step to 1 and '
    'onboarding_completed_at to null).';

alter table public.profiles enable row level security;

-- (select auth.uid()) is evaluated once per statement instead of once per row (Supabase RLS performance guidance).
create policy profiles_select_own on public.profiles
    for select to authenticated
    using ((select auth.uid()) = user_id);

create policy profiles_insert_own on public.profiles
    for insert to authenticated
    with check ((select auth.uid()) = user_id);

create policy profiles_update_own on public.profiles
    for update to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

create policy profiles_delete_own on public.profiles
    for delete to authenticated
    using ((select auth.uid()) = user_id);

revoke all on public.profiles from anon, authenticated;
grant select, insert, update, delete on public.profiles to authenticated;
