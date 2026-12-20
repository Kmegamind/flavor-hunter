-- Band-and-rank annotation study (owner decision 2026-12-20, feature 11, AC-11-34).
--
-- The annotation study changes method: the rater first marks which of the study dishes they have NOT eaten (once),
-- then works one dimension at a time over the dishes they have eaten: each dish goes in a band (None 0, A little 1-3,
-- Clear 4-6, Strong 7-9, Extreme 10), then the dishes inside A little, Clear and Strong are ordered from most to
-- least. Serving temperature keeps its 5 categories. Three tables, all new, so the 0-10 rows of the first method in
-- study_annotations and study_annotation_dishes stay exactly as they are:
--
--   study_band_rank_dishes      one row per rater and study dish: eaten or not ("I haven't eaten this", answered once
--                               on the first screen). The rows existing mark that screen as done.
--   study_band_rank_answers     one row per rater, dish and dimension: the raw answer (band, strict position in the
--                               band with 0 = most, dishes in the band) and the derived 0-10 score; for serving_temperature the
--                               category index 0-4 and no band. "Can't judge" saves no row.
--   study_band_rank_dimensions  one row per rater and finished dimension, with "how sure" (1-3) and the optional
--                               note, both asked once per dimension at the end of its screen. The session resumes at
--                               the first dimension without a row (a dimension where every dish was "can't judge" has
--                               no answers and no how sure, but is done).
--
-- Derived score (apps/web/src/features/study/annotation/band-rank.ts, deriveScore): band range lo-hi with n ordered
-- dishes, position i gets hi - i * (hi - lo) / (n - 1); n = 1 gets (lo + hi) / 2; None 0, Extreme 10. Each row also
-- carries the method (band-rank-v1) and the rubric version the rater saw (annotation-rubric-v1, unchanged).
--
-- Raters have no app account, so these follow the study-table rules of 20261219171000_study_tables.sql (`fh:study`,
-- checked by apps/web/tests/db/rls-coverage.test.ts): RLS on with no policies, no grants for anon or authenticated,
-- no user_id column; only the server (service role, apps/web/src/server/study/) reads and writes them, always for the
-- one study id in the rater's cookie. Withdrawing deletes the participant, and the cascade deletes these rows.
-- dish_id is the catalog's text id with no foreign key, as in study_ratings. Postgres 15 compatible.

-- ------------------------------------------------------------------ study_band_rank_dishes
create table public.study_band_rank_dishes (
    study_id        uuid not null references public.study_participants (study_id) on delete cascade,
    dish_id         text not null check (char_length(btrim(dish_id)) between 1 and 100),
    -- false for "I haven't eaten this": the dish is left out of every dimension screen
    eaten           boolean not null,
    method          text not null check (method ~ '^band-rank-v[0-9]+$'),
    created_at      timestamptz not null default now(),
    primary key (study_id, dish_id)
);
comment on table public.study_band_rank_dishes is
    'Band-and-rank annotation: whether the rater has eaten each study dish (answered once, before the dimensions). '
    'fh:study (server-only: RLS on, no policies, no anon/authenticated grants; deleted with the participant).';

-- ------------------------------------------------------------------ study_band_rank_answers
create table public.study_band_rank_answers (
    study_id        uuid not null references public.study_participants (study_id) on delete cascade,
    dish_id         text not null check (char_length(btrim(dish_id)) between 1 and 100),
    -- a flavour dimension key, or serving_temperature
    dimension       text not null check (dimension ~ '^[a-z][a-z0-9_]{0,63}$'),
    -- the raw answer: the band, and for A little / Clear / Strong the position (0 = most) among band_size dishes
    band            text check (band in ('none', 'little', 'clear', 'strong', 'extreme')),
    position        smallint,
    band_size       smallint,
    -- serving_temperature only: the category index (0 frozen ... 4 hot)
    category        smallint check (category between 0 and 4),
    -- the derived 0-10 score (null for serving_temperature); the order inside a band is strict (no ties)
    score           double precision check (score between 0 and 10),
    method          text not null check (method ~ '^band-rank-v[0-9]+$'),
    rubric_version  text not null check (rubric_version ~ '^annotation-rubric-v[0-9][a-z0-9.-]{0,40}$'),
    created_at      timestamptz not null default now(),
    primary key (study_id, dish_id, dimension),
    constraint study_band_rank_answers_shape check (
        (dimension = 'serving_temperature'
            and category is not null and band is null and position is null and band_size is null and score is null)
        or (dimension <> 'serving_temperature' and category is null and band is not null and score is not null
            and (
                (band in ('none', 'extreme') and position is null and band_size is null)
                or (band in ('little', 'clear', 'strong') and position is not null and band_size is not null
                    and band_size between 1 and 100
                    and position between 0 and band_size - 1)
            ))
    )
);
comment on table public.study_band_rank_answers is
    'Band-and-rank annotation answers per rater, dish and dimension: band, position and band size (raw) and the '
    'derived 0-10 score, or the serving temperature category. fh:study (server-only; deleted with the participant).';

-- Strict order: no two dishes share a position in the same band of the same dimension.
create unique index study_band_rank_answers_position_uq
    on public.study_band_rank_answers (study_id, dimension, band, position)
    where position is not null;

-- ------------------------------------------------------------------ study_band_rank_dimensions
create table public.study_band_rank_dimensions (
    study_id        uuid not null references public.study_participants (study_id) on delete cascade,
    dimension       text not null check (dimension ~ '^[a-z][a-z0-9_]{0,63}$'),
    method          text not null check (method ~ '^band-rank-v[0-9]+$'),
    -- "how sure", for the whole dimension: 1 (guessing) to 3 (sure); null only when no dish was judged
    sure            smallint check (sure between 1 and 3),
    note            text check (note is null or char_length(note) between 1 and 500),
    rubric_version  text not null check (rubric_version ~ '^annotation-rubric-v[0-9][a-z0-9.-]{0,40}$'),
    completed_at    timestamptz not null default now(),
    primary key (study_id, dimension)
);
comment on table public.study_band_rank_dimensions is
    'Band-and-rank annotation progress: the dimensions a rater has finished, with how sure (1-3) and a note per '
    'dimension (the session resumes at the first one missing). fh:study (server-only; deleted with the participant).';

-- ------------------------------------------------------------------ server-only access
alter table public.study_band_rank_dishes enable row level security;
alter table public.study_band_rank_answers enable row level security;
alter table public.study_band_rank_dimensions enable row level security;

-- No policies, and Supabase's default grants to the browser roles are taken back.
revoke all on public.study_band_rank_dishes, public.study_band_rank_answers, public.study_band_rank_dimensions
    from anon, authenticated;
grant select, insert, update, delete
    on public.study_band_rank_dishes, public.study_band_rank_answers, public.study_band_rank_dimensions
    to service_role;
