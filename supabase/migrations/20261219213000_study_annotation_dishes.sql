-- Annotation mode of the study: one row per rater and annotated dish (issue #95, feature 11, AC-11-21, AC-11-34).
--
--   study_annotation_dishes  the per-dish answers of the 40-dish annotation study: whether the rater has eaten the
--                            dish ("I haven't eaten this" saves eaten = false and nothing else), "how sure" 1-3, the
--                            free-text note, and the rubric version the rater saw. A row marks the dish as saved, so
--                            the session resumes at the first dish without one.
--
-- The 0-10 values stay in study_annotations (20261219171000_study_tables.sql), one row per dimension, plus a
-- `serving_temperature` row holding the category index 0-4; a dimension the rater could not judge has no row. "How
-- sure" and the note are per dish, so they live here and study_annotations.sure / note stay null for this mode.
-- The rater's dish order is a shuffle seeded from their study id (apps/web/src/features/study/annotation/order.ts),
-- so it needs no column: the analysis recomputes it from the study id.
--
-- Raters have no app account, so this follows the study-table rules of 20261219171000_study_tables.sql (`fh:study`,
-- checked by apps/web/tests/db/rls-coverage.test.ts): RLS on with no policies, no grants for anon or authenticated,
-- no user_id column; only the server (service role, apps/web/src/server/study/) reads and writes it, always for the
-- one study id in the rater's cookie. Withdrawing deletes the participant, and the cascade deletes these rows.
-- dish_id is the catalog's text id with no foreign key, as in study_ratings. Postgres 15 compatible.

create table public.study_annotation_dishes (
    study_id        uuid not null references public.study_participants (study_id) on delete cascade,
    dish_id         text not null check (char_length(btrim(dish_id)) between 1 and 100),
    -- false for "I haven't eaten this": then there is no how sure, no note and no value
    eaten           boolean not null,
    -- "how sure": 1 (guessing) to 3 (sure)
    sure            smallint check (sure between 1 and 3),
    note            text check (note is null or char_length(note) between 1 and 500),
    -- the rubric (definitions, anchors, descriptions) the rater saw, e.g. annotation-rubric-v1
    rubric_version  text not null check (rubric_version ~ '^annotation-rubric-v[0-9][a-z0-9.-]{0,40}$'),
    created_at      timestamptz not null default now(),
    primary key (study_id, dish_id),
    constraint study_annotation_dishes_answer_shape check (
        (eaten and sure is not null) or (not eaten and sure is null and note is null)
    )
);
comment on table public.study_annotation_dishes is
    'Annotation-mode answers per rater and dish: eaten or not, how sure (1-3), a note and the rubric version; the '
    '0-10 values are in study_annotations. fh:study (server-only: RLS on, no policies, no anon/authenticated grants; '
    'deleted with the participant).';

alter table public.study_annotation_dishes enable row level security;
revoke all on public.study_annotation_dishes from anon, authenticated;
grant select, insert, update, delete on public.study_annotation_dishes to service_role;
