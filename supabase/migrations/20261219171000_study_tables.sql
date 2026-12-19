-- Rating study tables (issue #77, feature 11, AC-11-29 to AC-11-34).
--
--   study_participants  one row per rater who tapped "I agree"; study_id is random (gen_random_uuid)
--   study_ratings       one answer per rater and dish: eaten + Loved it / It was fine / Not for me, or
--                       not eaten + Would you try it? Yes / Maybe / No (AC-11-32)
--   study_annotations   one 0-10 value per rater, dish and dimension in the 40-dish annotation mode (AC-11-34)
--   study_events        the rater's study events (study_started, ...), the app_events envelope keyed by study_id,
--                       written by logEvent() through apps/web/src/server/study/supabase-store.ts
--
-- Raters have no app account, so these are NOT user tables (no user_id) and NOT catalog tables. Study-table rules
-- (checked by apps/web/tests/db/rls-coverage.test.ts for every table whose comment contains `fh:study`):
--   1. a table comment containing `fh:study`
--   2. row level security enabled, with no policies at all
--   3. no privileges for anon or authenticated: only the server, with the service role, reads and writes them
--      (apps/web/src/server/study/), always for the one study id in the rater's cookie
--   4. no user_id column: nothing links a rater to an app account
-- Nothing is stored before "I agree" (AC-11-29). Withdrawing deletes the participant row and every other study row
-- goes with it through `on delete cascade`, so withdrawn raters are gone from any export (AC-11-33). That is why
-- there is no withdrawn_at column: a withdrawn rater has no row left to mark.
-- dish_id is the catalog's text id with no foreign key, as in the user activity tables: the pipeline reloads the
-- catalog, and study answers must survive a dish leaving it.
-- Postgres 15 compatible: these migrations also run on plain Postgres in the CI pipeline job.

-- ------------------------------------------------------------------ study_participants
create table public.study_participants (
    study_id    uuid primary key default gen_random_uuid(),
    -- when the rater tapped "I agree"; the row exists only from then on
    consent_at  timestamptz not null default now()
);
comment on table public.study_participants is
    'Rating study raters: a random study id and when they consented; no name, email or account. '
    'fh:study (server-only: RLS on, no policies, no anon/authenticated grants; withdrawing deletes the row and, '
    'through the cascade, every study row with its id).';

-- ------------------------------------------------------------------ study_ratings (AC-11-32)
create table public.study_ratings (
    study_id    uuid not null references public.study_participants (study_id) on delete cascade,
    dish_id     text not null check (char_length(btrim(dish_id)) between 1 and 100),
    -- "Loved it / It was fine / Not for me" means eaten; "Haven't had it" means not eaten
    eaten       boolean not null,
    rating      text check (rating in ('loved', 'fine', 'not_for_me')),
    -- the "Would you try it?" answer after "Haven't had it"; null until answered
    would_try   text check (would_try in ('yes', 'maybe', 'no')),
    created_at  timestamptz not null default now(),
    primary key (study_id, dish_id),
    constraint study_ratings_answer_shape check (
        (eaten and rating is not null and would_try is null)
        or (not eaten and rating is null)
    )
);
comment on table public.study_ratings is
    'Rating study answers, one per rater and dish (eaten + rating, or not eaten + would_try). '
    'fh:study (server-only; deleted with the participant).';

-- ------------------------------------------------------------------ study_annotations (AC-11-34)
create table public.study_annotations (
    study_id    uuid not null references public.study_participants (study_id) on delete cascade,
    dish_id     text not null check (char_length(btrim(dish_id)) between 1 and 100),
    -- a flavour dimension key, or serving_temperature
    dimension   text not null check (dimension ~ '^[a-z][a-z0-9_]{0,63}$'),
    -- 0-10 on the dimension's scale; serving temperature stores its category index (0-4) here
    value       smallint not null check (value between 0 and 10),
    -- "how sure": 1 (guess) to 3 (sure)
    sure        smallint check (sure between 1 and 3),
    note        text check (note is null or char_length(note) <= 500),
    created_at  timestamptz not null default now(),
    primary key (study_id, dish_id, dimension)
);
comment on table public.study_annotations is
    'Annotation-mode answers: one 0-10 value per rater, dish and dimension, with how sure and a note. '
    'fh:study (server-only; deleted with the participant).';

-- ------------------------------------------------------------------ study_events
create table public.study_events (
    event_id       uuid primary key default gen_random_uuid(),
    study_id       uuid not null references public.study_participants (study_id) on delete cascade,
    event_name     text not null check (event_name ~ '^[a-z][a-z0-9_]{0,63}$'),
    props          jsonb not null default '{}'::jsonb check (jsonb_typeof(props) = 'object'),
    client_ts      timestamptz,
    server_ts      timestamptz not null default now(),
    session_id     uuid not null,
    app_version    text not null check (char_length(app_version) between 1 and 64),
    engine_version text check (engine_version is null or char_length(engine_version) between 1 and 128)
);
comment on table public.study_events is
    'Rating study events (study_started, study_completed, study_rating) with the app_events envelope, keyed by '
    'study id instead of user id. fh:study (server-only; deleted with the participant).';

-- logEvent reads the rater's latest event to decide the session.
create index study_events_study_server_ts_idx on public.study_events (study_id, server_ts desc);

-- ------------------------------------------------------------------ server-only access
alter table public.study_participants enable row level security;
alter table public.study_ratings enable row level security;
alter table public.study_annotations enable row level security;
alter table public.study_events enable row level security;

-- No policies: with RLS on, anon and authenticated could not see a row even if they had a grant. They have none:
-- Supabase's default privileges grant every new public table to them, so take that back.
revoke all on public.study_participants, public.study_ratings, public.study_annotations, public.study_events
    from anon, authenticated;
grant select, insert, update, delete
    on public.study_participants, public.study_ratings, public.study_annotations, public.study_events
    to service_role;
