-- Rating study: a rater's onboarding answers and their dish sample (issue #78, feature 11, AC-11-30 to AC-11-32).
--
--   study_profiles  one row per rater: the onboarding answers (home, 3 favourites, rules, skip terms, heat) given
--                   with the same components as onboarding 01, the step to resume at, and the ~30-dish sample with
--                   the seed it was shuffled with (AC-11-31), so the rating step resumes on the same dishes.
--
-- Raters have no app account, so this follows the study-table rules of 20261219171000_study_tables.sql (`fh:study`,
-- checked by apps/web/tests/db/rls-coverage.test.ts): RLS on with no policies, no grants for anon or authenticated,
-- no user_id column; only the server (service role, apps/web/src/server/study/) reads and writes it, always for the
-- one study id in the rater's cookie. Withdrawing deletes the participant, and the cascade deletes this row.
-- Favourites and sample dish ids are the catalog's text ids with no foreign key, as in study_ratings.
-- Postgres 15 compatible.

create table public.study_profiles (
    study_id        uuid primary key references public.study_participants (study_id) on delete cascade,
    -- the onboarding step to resume at (1-4); onboarding_done_at set means the rating step is next
    onboarding_step smallint not null default 1 check (onboarding_step between 1 and 4),
    -- home places, ISO 3166-1 alpha-2, in the rater's order
    homes           text[] not null default '{}'
                    check (cardinality(homes) <= 10 and array_to_string(homes, ',') ~ '^([A-Z]{2}(,[A-Z]{2})*)?$'),
    -- up to three catalog dish ids (raters have no custom dishes)
    favourites      text[] not null default '{}' check (cardinality(favourites) <= 3),
    -- dietary rules, exactly as selected
    rules           text[] not null default '{}' check (rules <@ array[
                        'vegetarian', 'vegan', 'halal', 'pork_free', 'dairy_free', 'egg_free', 'fish_free',
                        'shellfish_free', 'tree_nut_free', 'peanut_free', 'gluten_free', 'soy_free', 'sesame_free'
                    ]::text[]),
    skip_terms      text[] not null default '{}' check (cardinality(skip_terms) <= 50),
    -- null until the heat step is saved; the eligibility check then reads the strictest setting (fails closed)
    heat            text check (heat in ('not_spicy', 'mild', 'medium', 'hot', 'extra_hot')),
    numbing         text check (numbing in ('no_numbing', 'a_little', 'bring_the_tingle')),
    onboarding_done_at timestamptz,
    -- the rating sample (AC-11-31): [{"dish_id": "...", "group": "home" | "known" | "random"}, ...] in the order
    -- shown, and the seed of the shuffle that produced it
    sample          jsonb check (sample is null or jsonb_typeof(sample) = 'array'),
    sample_seed     bigint,
    sampled_at      timestamptz,
    -- set once, when the last dish of the sample is answered (study_completed)
    completed_at    timestamptz,
    updated_at      timestamptz not null default now(),
    constraint study_profiles_sample_has_seed check ((sample is null) = (sample_seed is null))
);
comment on table public.study_profiles is
    'Rating study: a rater''s onboarding answers (home, favourites, rules, heat) and their dish sample with its '
    'seed. fh:study (server-only: RLS on, no policies, no anon/authenticated grants; deleted with the participant).';

alter table public.study_profiles enable row level security;
revoke all on public.study_profiles from anon, authenticated;
grant select, insert, update, delete on public.study_profiles to service_role;
