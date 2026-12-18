-- User activity tables (issue #33): what users do on Today (02), Swipe (03), Eat this and the Passport (06) and the
-- "How was it?" prompt (04). Schema only; each feature adds its behaviour.
--
--   today_sessions  one row per time picks are shown (Show my picks or Refresh picks), with the six picks
--   swaps           a swap chip applied to one pick of a session, and its Back
--   swipe_batches   one Swipe batch of up to 10 dishes, in order; completed_at is set when the batch is applied
--   swipe_actions   one swipe per card position; Undo sets undone_at
--   meal_logs       one row per Eat this (the only way to log a meal, PRD §6.5); Undo sets undone_at
--   stamps          view over meal_logs: one stamp per eaten dish with its count (not a table, so it cannot drift)
--   feedback        the answer to "How was it?" for one meal log; Undo sets undone_at
--
-- Every table follows the five user-table rules in 20261218090100_profiles.sql (user_id with cascade delete, RLS
-- with one policy per command limited to the owner, grants to authenticated only, an fh:user_data comment, an
-- isolation-test fixture in apps/web/tests/db/helpers.ts). In addition:
--   * A child row (swap, swipe action, feedback) points at its parent through (parent id, user_id), so it can only
--     belong to a parent row of the same user, and it is deleted with its parent. Start over (AC-09-12) and account
--     deletion can therefore delete these tables in any order.
--   * dish_id is the catalog's text id (e.g. 'EA-JP-044/ref'). It has no foreign key to the catalog: the pipeline
--     reloads the catalog tables, and a user's history must survive a dish leaving the catalog.
--   * Undo keeps the row and sets undone_at (PRD §6.4, signals are replayed from history, AC-04-15); readers ignore
--     rows with undone_at set.
-- Postgres 15 compatible: these migrations also run on plain Postgres in the CI pipeline job.

-- ------------------------------------------------------------------ today_sessions (02)
create table public.today_sessions (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references auth.users (id) on delete cascade,
    -- the hunger level the picks were built for (AC-02-01)
    hunger      text not null check (hunger in ('peckish', 'hungry', 'starving')),
    -- the Cook at home / Eat out segment selected when the picks were shown (AC-02-09)
    mode        text not null check (mode in ('cook', 'eat_out')),
    -- false for "Show my picks", true for "Refresh picks" (AC-02-03)
    is_refresh  boolean not null default false,
    -- the picks in slot order, at most 6 (AC-02-04): [{"slot", "segment", "dish_id", "tag"}], tag one of
    -- taste_of_home / loved / new_for_you or null (AC-02-14); empty when nothing fits the user's rules (AC-02-30)
    picks       jsonb not null default '[]'::jsonb
                check (jsonb_typeof(picks) = 'array' and jsonb_array_length(picks) <= 6),
    created_at  timestamptz not null default now(),
    unique (id, user_id)
);
comment on table public.today_sessions is
    'One row per time Today shows picks: hunger level, segment, and the picks with slot, segment and tag. '
    'fh:user_data reset=delete (Start over deletes them: they were built from the old taste profile).';

-- "No dish from the last refresh of the same day" (AC-02-04) reads a user's latest sessions.
create index today_sessions_user_created_idx on public.today_sessions (user_id, created_at desc);

-- ------------------------------------------------------------------ swaps (02)
create table public.swaps (
    id            uuid primary key default gen_random_uuid(),
    user_id       uuid not null references auth.users (id) on delete cascade,
    session_id    uuid not null,
    -- the pick's slot in today_sessions.picks
    slot          smallint not null check (slot between 1 and 6),
    from_dish_id  text not null check (char_length(btrim(from_dish_id)) between 1 and 100),
    -- the swap chip (AC-02-20)
    kind          text not null
                  check (kind in ('spicier', 'milder', 'lighter', 'heartier', 'quicker', 'veggie', 'something_new')),
    to_dish_id    text not null check (char_length(btrim(to_dish_id)) between 1 and 100),
    created_at    timestamptz not null default now(),
    -- set when "Back to {original}" is tapped or another chip replaces this swap (AC-02-21)
    reverted_at   timestamptz,
    foreign key (session_id, user_id) references public.today_sessions (id, user_id) on delete cascade
);
comment on table public.swaps is
    'Swap chips applied to a Today pick, and when each was reverted. '
    'fh:user_data reset=delete (Start over deletes them with their Today sessions).';

create index swaps_session_idx on public.swaps (session_id, slot);

-- ------------------------------------------------------------------ swipe_batches (03)
create table public.swipe_batches (
    id            uuid primary key default gen_random_uuid(),
    user_id       uuid not null references auth.users (id) on delete cascade,
    -- the cards in order, up to 10 (AC-03-01, AC-03-04); a card removed by a new rule leaves the list (AC-03-24)
    dish_ids      text[] not null
                  check (cardinality(dish_ids) between 1 and 10 and array_position(dish_ids, null) is null),
    started_at    timestamptz not null default now(),
    -- set when the 10th action is applied to the profile (AC-03-17); null = in progress
    completed_at  timestamptz,
    unique (id, user_id)
);
comment on table public.swipe_batches is
    'Swipe batches: the dishes in order, when the batch started and when it was applied. '
    'fh:user_data reset=delete (Start over deletes swipe batches, AC-09-12).';

-- One batch in progress per user, so Swipe resumes it (AC-03-05).
create unique index swipe_batches_one_open_idx on public.swipe_batches (user_id) where completed_at is null;

-- ------------------------------------------------------------------ swipe_actions (03)
create table public.swipe_actions (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references auth.users (id) on delete cascade,
    batch_id    uuid not null,
    -- the card's position in the batch, 1 to 10 (AC-03-12)
    position    smallint not null check (position between 1 and 10),
    dish_id     text not null check (char_length(btrim(dish_id)) between 1 and 100),
    -- Nope, Curious, Want to try, or "I'm eating this now" from the detail sheet (AC-03-07, AC-03-16)
    action      text not null check (action in ('nope', 'curious', 'want', 'eat')),
    input       text not null check (input in ('gesture', 'button', 'keyboard', 'sheet')),
    created_at  timestamptz not null default now(),
    -- set by Undo (AC-03-13); the position can then be swiped again
    undone_at   timestamptz,
    foreign key (batch_id, user_id) references public.swipe_batches (id, user_id) on delete cascade
);
comment on table public.swipe_actions is
    'One swipe per card position of a batch, with how it was made; Undo sets undone_at. '
    'fh:user_data reset=delete (Start over deletes them with their batches).';

-- One live action per card position (AC-03-11, AC-03-13).
create unique index swipe_actions_one_live_idx on public.swipe_actions (batch_id, position) where undone_at is null;

-- ------------------------------------------------------------------ meal_logs (06, 04)
create table public.meal_logs (
    id              uuid primary key default gen_random_uuid(),
    user_id         uuid not null references auth.users (id) on delete cascade,
    dish_id         text not null check (char_length(btrim(dish_id)) between 1 and 100),
    -- the meal time (AC-06-01)
    eaten_at        timestamptz not null default now(),
    -- where Eat this was tapped (AC-06-01)
    source          text not null check (source in ('today', 'recipe', 'swipe', 'want_to_try')),
    -- set by Undo on the Eat this toast (AC-02-24, AC-06-03)
    undone_at       timestamptz,
    -- the "How was it?" prompt: pending until shown once (AC-04-03), then shown / answered / dismissed, or
    -- expired after 7 days (AC-04-04)
    feedback_state  text not null default 'pending'
                    check (feedback_state in ('pending', 'shown', 'answered', 'dismissed', 'expired')),
    unique (id, user_id)
);
comment on table public.meal_logs is
    'One row per Eat this: dish, meal time, where it was tapped, Undo and the feedback prompt state. '
    'fh:user_data reset=delete (Start over deletes meal logs and with them the stamps, AC-09-12).';

create index meal_logs_user_eaten_idx on public.meal_logs (user_id, eaten_at desc);
-- The feedback prompt looks for the oldest pending meal (AC-04-02).
create index meal_logs_pending_feedback_idx on public.meal_logs (user_id, eaten_at)
    where feedback_state = 'pending' and undone_at is null;

-- ------------------------------------------------------------------ stamps (06)
-- One stamp per dish the user has eaten, with its count (AC-06-02); undone meals do not count (AC-06-03).
-- security_invoker: the view runs with the caller's rights, so meal_logs' RLS shows a user only their own stamps.
create view public.stamps
    with (security_invoker = true)
as
select user_id,
       dish_id,
       min(eaten_at)    as first_eaten_at,
       max(eaten_at)    as last_eaten_at,
       count(*)::integer as eat_count
  from public.meal_logs
 where undone_at is null
 group by user_id, dish_id;
comment on view public.stamps is
    'Passport stamps, derived from meal_logs that were not undone: one row per user and dish with first and last '
    'meal time and the count. Deleting meal logs (Start over, account deletion) removes the stamps.';

revoke all on public.stamps from anon, authenticated;
grant select on public.stamps to authenticated;

-- ------------------------------------------------------------------ feedback (04)
create table public.feedback (
    id           uuid primary key default gen_random_uuid(),
    user_id      uuid not null references auth.users (id) on delete cascade,
    meal_log_id  uuid not null,
    rating       text not null check (rating in ('loved', 'fine', 'not_for_me')),
    -- the optional "What didn't work?" chips, only with Not for me (AC-04-07)
    reasons      text[] not null default '{}'
                 check (reasons <@ array['too_spicy', 'too_mild', 'too_heavy', 'too_sour', 'not_my_thing']
                        and cardinality(reasons) <= 5
                        and (rating = 'not_for_me' or cardinality(reasons) = 0)),
    answered_at  timestamptz not null default now(),
    -- set by Undo on the feedback toast (AC-04-09)
    undone_at    timestamptz,
    foreign key (meal_log_id, user_id) references public.meal_logs (id, user_id) on delete cascade
);
comment on table public.feedback is
    'Answers to "How was it?" for a meal log: rating and optional reasons; Undo sets undone_at. '
    'fh:user_data reset=delete (Start over deletes feedback, AC-09-12).';

-- One live answer per meal log.
create unique index feedback_one_live_idx on public.feedback (meal_log_id) where undone_at is null;

-- ------------------------------------------------------------------ RLS and grants
-- (select auth.uid()) is evaluated once per statement instead of once per row (Supabase RLS performance guidance).
do $$
declare
    t text;
begin
    foreach t in array array['today_sessions', 'swaps', 'swipe_batches', 'swipe_actions', 'meal_logs', 'feedback']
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
