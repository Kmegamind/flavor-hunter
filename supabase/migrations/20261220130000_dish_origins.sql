-- Dish origins: kind, inspired-by places, origin story and card blurb (issue #210, AC-11-35 to AC-11-38,
-- AC-02-33, AC-02-34, AC-03-25, AC-06-17).
--
-- raw.dish_origins: written by `flavor-pipeline run` / `stage` as the staging CSV dish_origins.csv and refilled by
-- `flavor-pipeline load` with the other raw tables (raw has no foreign keys; dbt tests the relationships). One row
-- per dish and source:
--   curated    the reviewed seed data/seed/catalog/dish_origins.csv (kind and inspired-by places; no text)
--   llm_draft  the one-time LLM draft (flavor_pipeline/origin_draft.py), present only after the owner's 100-row
--              spot check passed
-- dbt (int_dish_origins) merges them per dish, the seed winning, and marts.dim_dish carries the result.
--
-- public.dishes (<- marts.dim_dish) gains four columns at the end, in the mart's order (contract:
-- pipeline/dbt/models/marts/README.md):
--   origin_kind   null = not yet labelled; traditional | fusion | diaspora | modern | shared
--   inspired_by   place codes (public.places.iso2) the dish draws on; empty for traditional and when unlabelled;
--                 for shared, the places it is eaten across (at least 2)
--   origin_story  1-3 factual sentences for the detail sheet's Origin block; null when none
--   origin_blurb  the one-line card description of a non-traditional dish; null keeps the card's usual text
-- The checks repeat the mart's error-severity dbt tests that can be written as row checks; "every inspired-by code
-- is a place" is a dbt test (arrays cannot carry foreign keys). Nothing else about the catalog tables changes.

-- ---------------------------------------------------------------- raw
create table raw.dish_origins (
    dish_id        text not null check (dish_id <> ''),
    source         text not null check (source in ('curated', 'llm_draft')),
    origin_kind    text not null check (origin_kind in ('traditional', 'fusion', 'diaspora', 'modern', 'shared')),
    inspired_by    jsonb not null check (jsonb_typeof(inspired_by) = 'array'),
    origin_story   text check (origin_story <> ''),
    origin_blurb   text check (origin_blurb <> ''),
    version        text,
    model          text,
    prompt_version text,
    _loaded_at     timestamptz not null default now(),
    primary key (dish_id, source),
    check ((source = 'llm_draft') = (model is not null and prompt_version is not null))
);
comment on table raw.dish_origins is
    'Dish origin rows per dish and source: the reviewed seed (curated) and LLM drafts that passed the owner''s '
    'spot check (llm_draft) (staging file dish_origins.csv).';

-- ---------------------------------------------------------------- public.dishes
alter table public.dishes
    add column origin_kind  text check (origin_kind in ('traditional', 'fusion', 'diaspora', 'modern', 'shared')),
    add column inspired_by  text[] not null default '{}'
                            check (array_to_string(inspired_by, ',') ~ '^([A-Z]{2}(,[A-Z]{2})*)?$'),
    add column origin_story text check (origin_story <> ''),
    add column origin_blurb text check (origin_blurb <> ''),
    add constraint dishes_origin_unlabelled_is_empty check (
        origin_kind is not null
        or (cardinality(inspired_by) = 0 and origin_story is null and origin_blurb is null)),
    add constraint dishes_origin_traditional_has_no_inspiration check (
        origin_kind is distinct from 'traditional' or (cardinality(inspired_by) = 0 and origin_blurb is null)),
    add constraint dishes_origin_shared_has_two_places check (
        origin_kind is distinct from 'shared' or cardinality(inspired_by) >= 2);

comment on column public.dishes.origin_kind is
    'traditional | fusion | diaspora | modern | shared; null = not yet labelled (AC-11-35).';
comment on column public.dishes.inspired_by is
    'Place codes (places.iso2) the dish draws on; for shared, the places it is eaten across. Never stamps (AC-06-17).';
comment on column public.dishes.origin_story is '1-3 factual sentences for the Origin block (AC-03-25); null when none.';
comment on column public.dishes.origin_blurb is
    'One-line card description of a non-traditional dish; takes precedence over other descriptions (AC-02-34).';
