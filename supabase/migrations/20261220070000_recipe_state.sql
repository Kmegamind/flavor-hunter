-- recipe_state (issue #101, feature 08 AC-08-18, AC-08-19): what the user did on a Recipe screen, per dish per day.
--
-- One row per user, dish and local day: the servings chosen on the stepper, the ticked ingredients and steps, and the
-- applied recipe changes (the "Change anything..." chips of issue #102; an empty array until then). Ticks persist for
-- that dish for the day (AC-08-19): a new day starts with no ticks. `day` is the user's local date, sent by the app.
-- Tick keys are `i:<n>` (ingredient n) and `s:<n>` (step n) of the recipe as shown.
--
-- A user table: it follows the five rules in 20261218090100_profiles.sql (user_id with cascade delete, RLS with one
-- policy per command limited to the owner, grants to authenticated only, an fh:user_data comment, an isolation-test
-- fixture in apps/web/tests/db/helpers.ts). dish_id is the catalog's text id with no foreign key, as in the activity
-- tables (20261218160000_user_activity_tables.sql). Postgres 15 compatible.

create table public.recipe_state (
    user_id     uuid not null references auth.users (id) on delete cascade,
    dish_id     text not null check (char_length(btrim(dish_id)) between 1 and 100),
    day         date not null,
    servings    smallint not null default 2 check (servings between 1 and 12),
    ticks       text[] not null default '{}'
                check (cardinality(ticks) <= 60 and array_to_string(ticks, ',') ~ '^([is]:[0-9]{1,2}(,[is]:[0-9]{1,2})*)?$'),
    adjustments jsonb not null default '[]'::jsonb check (jsonb_typeof(adjustments) = 'array'),
    updated_at  timestamptz not null default now(),
    primary key (user_id, dish_id, day)
);
comment on table public.recipe_state is
    'Recipe screen state per user, dish and local day: servings, ticked ingredients and steps, applied changes. '
    'fh:user_data reset=delete (Start over deletes it with the rest of the taste history).';

alter table public.recipe_state enable row level security;

create policy recipe_state_select_own on public.recipe_state
    for select to authenticated
    using ((select auth.uid()) = user_id);

create policy recipe_state_insert_own on public.recipe_state
    for insert to authenticated
    with check ((select auth.uid()) = user_id);

create policy recipe_state_update_own on public.recipe_state
    for update to authenticated
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

create policy recipe_state_delete_own on public.recipe_state
    for delete to authenticated
    using ((select auth.uid()) = user_id);

revoke all on public.recipe_state from anon, authenticated;
grant select, insert, update, delete on public.recipe_state to authenticated;
