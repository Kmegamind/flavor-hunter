-- The shared answer scale, version ids, My dishes lists, hidden tags and My version (issue #247;
-- docs/features/03-swipe.md, 04-feedback.md, 05-my-taste.md, 08-ai.md, 11-data-model.md AC-11-48, 12-taste-model.md).
--
-- This migration only ADDS. It deletes no row, rewrites no old value and writes no row for an old one (AC-11-48):
--
--   swipe_actions   new answers crave / would_order / wouldnt_order / no_impression next to the old nope / curious /
--                   want / eat (AC-03-31 to AC-03-33), the `star` input (AC-03-32), reason chips (AC-03-34) and a
--                   nullable version_id (AC-12-02).
--   feedback        a nullable `answer` (crave / would_order / wouldnt_order, AC-04-16) next to the old `rating`,
--                   which becomes nullable: a row has exactly one of the two (old rows: rating; new rows: answer).
--                   The shared reason chips go with answer = wouldnt_order (AC-04-07); the old chips stay with
--                   rating = not_for_me. Plus a nullable version_id.
--   user_signals    the answer kinds crave / would_order / wouldnt_order, a reason `chip` (only with wouldnt_order)
--                   and a nullable version_id. Signals stay append-only: authenticated may still update undone_at
--                   alone (the column grant in 20261218150000_user_onboarding_tables.sql covers no new column).
--   user_dish_lists the three My dishes lists: Liked (crave = the star), Want to eat, Not for me (AC-05-17, AC-05-30).
--   user_hidden_tags taste-profile tags hidden with "Not right" (AC-05-28, AC-12-20).
--   my_versions     a saved recipe tweak, "My version", one per user and version (AC-08-26).
--
-- Old rows keep version_id null; readers resolve a null to the dish's common version at read time
-- (apps/web/src/server/legacy/legacy-answers.ts, AC-11-48). Old values stay accepted by every check.
--
-- version_id on rows written from now on (AC-12-02): old app writers still insert without a version_id until they
-- move to the new scale, so a BEFORE INSERT trigger fills a missing one (coordinator default, pending the owner).
-- For now the version is the row's own dish id (feedback: the meal log's dish id): the catalog has no
-- `is_common_version` column until #258, and every dish id in the catalog today is its own (unsplit) version.
-- When #258 adds versions, these trigger functions should pick the concept's common version instead.
-- The triggers fire on INSERT only, so no existing row is touched.
--
-- New tables follow the five user-table rules in 20261218090100_profiles.sql (user_id with cascade delete, RLS with
-- one own-row policy per command, grants to authenticated only, an fh:user_data comment, an isolation-test fixture in
-- apps/web/tests/db/helpers.ts).
-- Postgres 15 compatible: these migrations also run on plain Postgres in the CI pipeline job.

------------------------------------------------------------------------------------------------------------------
-- swipe_actions (03)
alter table public.swipe_actions
    add column version_id text check (version_id is null or char_length(btrim(version_id)) between 1 and 100),
    -- reason chips, only with Wouldn't order (AC-03-34)
    add column reasons text[] not null default '{}'
        constraint swipe_actions_reasons_check
        check (reasons <@ array['too_spicy', 'too_sweet', 'has_avoided', 'other_version', 'dont_show']
               and array_position(reasons, null) is null
               and (action = 'wouldnt_order' or cardinality(reasons) = 0));

alter table public.swipe_actions drop constraint swipe_actions_action_check;
alter table public.swipe_actions add constraint swipe_actions_action_check check (action in (
    -- the shared scale (AC-03-31) and "I'm eating this now" (AC-03-16)
    'crave', 'would_order', 'wouldnt_order', 'no_impression', 'eat',
    -- old values, kept for rows written before the shared scale (AC-11-48)
    'nope', 'curious', 'want'
));
alter table public.swipe_actions drop constraint swipe_actions_input_check;
alter table public.swipe_actions add constraint swipe_actions_input_check
    check (input in ('gesture', 'button', 'star', 'keyboard', 'sheet'));

comment on column public.swipe_actions.version_id is
    'The answered version (AC-12-02). Null on rows written before #247: read as the dish''s common version (AC-11-48).';

------------------------------------------------------------------------------------------------------------------
-- feedback (04)
alter table public.feedback
    add column version_id text check (version_id is null or char_length(btrim(version_id)) between 1 and 100),
    add column answer text check (answer in ('crave', 'would_order', 'wouldnt_order'));

alter table public.feedback alter column rating drop not null;
-- Exactly one of the two: old rows carry rating, new rows carry answer (No impression is never a feedback answer:
-- the user has eaten the dish, AC-04-01).
alter table public.feedback add constraint feedback_rating_or_answer check ((rating is null) <> (answer is null));

-- The old reasons check (named feedback_check by Postgres: it reads two columns) is replaced by one that also knows
-- the answer column.
alter table public.feedback drop constraint feedback_check;
alter table public.feedback add constraint feedback_reasons_check check (
    cardinality(reasons) <= 5
    and array_position(reasons, null) is null
    and case
        -- the shared chips, only with Wouldn't order (AC-04-07)
        when answer is not null then
            reasons <@ array['too_spicy', 'too_sweet', 'has_avoided', 'other_version', 'dont_show']
            and (answer = 'wouldnt_order' or cardinality(reasons) = 0)
        -- the old chips, only with Not for me (rows written before the shared scale, AC-11-48)
        else
            reasons <@ array['too_spicy', 'too_mild', 'too_heavy', 'too_sour', 'not_my_thing']
            and (rating = 'not_for_me' or cardinality(reasons) = 0)
    end
);

comment on column public.feedback.version_id is
    'The answered version (AC-12-02). Null on rows written before #247: read as the dish''s common version (AC-11-48).';
comment on column public.feedback.answer is
    'The answer on the shared scale (AC-04-16). Null on old rows, which keep rating and are read through AC-11-48.';

------------------------------------------------------------------------------------------------------------------
-- user_signals (04 engine)
alter table public.user_signals
    add column version_id text check (version_id is null or version_id ~ '^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$'),
    -- a reason chip, only on a Wouldn't order signal (04 data dependencies). Named explicitly: user_signals_check is
    -- already the undone_at check, so Postgres would call this one user_signals_check1.
    add column chip text constraint user_signals_chip_check check (
        chip is null
        or (chip in ('too_spicy', 'too_sweet', 'has_avoided', 'other_version', 'dont_show') and kind = 'wouldnt_order')
    );

alter table public.user_signals drop constraint user_signals_kind_check;
alter table public.user_signals add constraint user_signals_kind_check check (kind in (
    -- the shared scale (04, 12)
    'crave', 'would_order', 'wouldnt_order',
    -- the old kinds, kept for rows written before the shared scale and still written by old writers (AC-11-48)
    'positive', 'neutral', 'negative', 'too_much', 'too_little'
));

comment on column public.user_signals.version_id is
    'The version the signal is about (AC-12-02). Null on rows written before #247: read as the dish''s common '
    'version (AC-11-48).';

------------------------------------------------------------------------------------------------------------------
-- version_id on new rows (AC-12-02; coordinator default, pending the owner). Until #258 adds is_common_version, the
-- dish id is its own version.
create function public.fill_version_id_from_dish() returns trigger
    language plpgsql
    set search_path = ''
as $$
begin
    if new.version_id is null then
        new.version_id := new.dish_id;
    end if;
    return new;
end;
$$;
revoke all on function public.fill_version_id_from_dish() from public, anon, authenticated;

create trigger swipe_actions_fill_version_id
    before insert on public.swipe_actions
    for each row execute function public.fill_version_id_from_dish();
create trigger user_signals_fill_version_id
    before insert on public.user_signals
    for each row execute function public.fill_version_id_from_dish();

-- Feedback has no dish id of its own: the version is the meal log's dish. Runs as the caller, so row level security
-- only lets it read the caller's own meal log; a meal log it cannot see is refused by the foreign key anyway.
create function public.feedback_fill_version_id() returns trigger
    language plpgsql
    set search_path = ''
as $$
begin
    if new.version_id is null then
        select m.dish_id into new.version_id
          from public.meal_logs m
         where m.id = new.meal_log_id and m.user_id = new.user_id;
    end if;
    return new;
end;
$$;
revoke all on function public.feedback_fill_version_id() from public, anon, authenticated;

create trigger feedback_fill_version_id
    before insert on public.feedback
    for each row execute function public.feedback_fill_version_id();

------------------------------------------------------------------------------------------------------------------
-- user_dish_lists (05)
create table public.user_dish_lists (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references auth.users (id) on delete cascade,
    -- Liked, Want to eat, Not for me; there is no No impression list (AC-05-17)
    list        text not null check (list in ('liked', 'want_to_eat', 'not_for_me')),
    dish_id     text not null check (char_length(btrim(dish_id)) between 1 and 100),
    version_id  text not null check (char_length(btrim(version_id)) between 1 and 100),
    -- the star: Crave, only on Liked (AC-05-17)
    crave       boolean not null default false check (not crave or list = 'liked'),
    -- where the entry was made
    source      text not null check (source in ('swipe', 'feedback', 'card', 'my_taste')),
    created_at  timestamptz not null default now(),
    -- set when the dish is removed from the list or moved to another (PRD rule 4: the row is kept)
    removed_at  timestamptz check (removed_at is null or removed_at >= created_at)
);
comment on table public.user_dish_lists is
    'My dishes lists (05): Liked (crave = the star), Want to eat, Not for me; a removal or move sets removed_at. '
    'Old rows from before the shared scale are read into the lists at read time and get no row here (AC-11-48). '
    'fh:user_data reset=delete (Start over deletes the rows).';

-- A dish (version) is on at most one live list per user (AC-12-08).
create unique index user_dish_lists_one_live_idx on public.user_dish_lists (user_id, version_id) where removed_at is null;
create index user_dish_lists_user_list_idx on public.user_dish_lists (user_id, list, created_at desc);

------------------------------------------------------------------------------------------------------------------
-- user_hidden_tags (05, 12)
create table public.user_hidden_tags (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references auth.users (id) on delete cascade,
    -- the engine's tag id, e.g. 'slot:broth_noodle'
    tag_id      text not null check (char_length(btrim(tag_id)) between 1 and 100),
    created_at  timestamptz not null default now(),
    -- set by Undo (PRD rule 4); the row is kept
    undone_at   timestamptz check (undone_at is null or undone_at >= created_at)
);
comment on table public.user_hidden_tags is
    'Taste-profile tags the user hid with "Not right" (AC-05-28, AC-12-20); Undo sets undone_at. '
    'fh:user_data reset=delete (Start over deletes the rows).';

-- A tag is hidden at most once while live.
create unique index user_hidden_tags_one_live_idx on public.user_hidden_tags (user_id, tag_id) where undone_at is null;

------------------------------------------------------------------------------------------------------------------
-- my_versions (08)
create table public.my_versions (
    id           uuid primary key default gen_random_uuid(),
    user_id      uuid not null references auth.users (id) on delete cascade,
    version_id   text not null check (char_length(btrim(version_id)) between 1 and 100),
    -- the recipe adjustments the user chose (AC-08-26)
    adjustments  jsonb not null default '{}'::jsonb check (jsonb_typeof(adjustments) = 'object'),
    -- the saved recipe
    recipe       jsonb not null check (jsonb_typeof(recipe) = 'object'),
    saved_at     timestamptz not null default now(),
    unique (user_id, version_id)
);
comment on table public.my_versions is
    'A saved recipe tweak, "My version" (AC-08-26): one per user and version. '
    'fh:user_data reset=delete (Start over deletes the rows with the other cached recipes, AC-09-12).';

------------------------------------------------------------------------------------------------------------------
-- Row level security: one policy per command, own rows only (rules 2 and 3 in 20261218090100_profiles.sql).
-- (select auth.uid()) is evaluated once per statement instead of once per row.
do $$
declare
    t text;
begin
    foreach t in array array['user_dish_lists', 'user_hidden_tags', 'my_versions']
    loop
        execute format('alter table public.%I enable row level security', t);
        execute format(
            'create policy %I on public.%I for select to authenticated using ((select auth.uid()) = user_id)',
            t || '_select_own', t);
        execute format(
            'create policy %I on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)',
            t || '_insert_own', t);
        execute format(
            'create policy %I on public.%I for update to authenticated '
            'using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)',
            t || '_update_own', t);
        execute format(
            'create policy %I on public.%I for delete to authenticated using ((select auth.uid()) = user_id)',
            t || '_delete_own', t);
        execute format('revoke all on public.%I from anon, authenticated', t);
        execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    end loop;
end
$$;
