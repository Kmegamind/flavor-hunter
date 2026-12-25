-- Popularity and the China home tier, pop-v1 (issue #259; docs/features/11-data-model.md field table rows
-- home_tier, china_tier, pop_global, pop_source, pop_home_CN, pop_home_CN_source; AC-11-42, AC-12-09).
--
-- This migration only ADDS: one raw table and seven columns on public.dishes. It deletes no row and rewrites no
-- value; dietary statuses, allergens, composition and hidden_ingredient_risks are untouched. Popularity is a
-- ranking input only and reaches no dietary table.
--
-- raw.dish_popularity: written only by `flavor-pipeline load-popularity` (flavor_pipeline/popularity.py) from the
-- research session's dish_popularity.csv, passed as a path argument from outside the repo after its sha256 matched
-- the delivery's manifest. Not part of `flavor-pipeline load` (that one truncates and refills its own tables):
-- rows are kept across runs and upserted by dish_id; a later file never deletes a row it lacks. Only the seven
-- fields and the join key are loaded: p_eaten_owner (one tester's personal value), xcf_recipes, the Wikidata id,
-- sitelinks, the pv60d_* pageview counts, match_via and breadth are never sent to the database. Postgres folds the
-- delivered pop_home_CN / pop_home_CN_source to lower case. Like every raw table: no foreign keys, not exposed
-- through the Supabase API, no grants to app roles.
--
-- public.dishes (<- marts.dim_dish) gains, at the end and in the mart's order (contract:
-- pipeline/dbt/models/marts/README.md):
--   pop_global          0-1 composite; no data -> 0.05 with pop_source `none` (also the value of every existing
--                       row until the first popularity publish)
--   pop_source          `wikimedia`, `wikimedia_parent_x0.8` or `none`
--   pop_home_cn         0-1, dishes of China only (the row's own region); null elsewhere, never 0 for "no data"
--   pop_home_cn_source  null exactly when pop_home_cn is null
--   china_tier          the China home_tier: `everyday`, `well_known`, `regional` or `rare`; null outside China
--   pop_version, pop_computed_at  provenance of the delivered row (version, computed_at); null without a row
-- A version row (`<concept>/<variant>`) the file does not list inherits its concept's values (dbt, dim_dish).
-- Postgres 15 compatible.

------------------------------------------------------------------------------------------------------------------
-- raw.dish_popularity
create table raw.dish_popularity (
    dish_id            text primary key check (dish_id <> ''),
    pop_global         numeric not null constraint dish_popularity_pop_global_check
                       check (pop_global between 0 and 1),
    pop_source         text not null constraint dish_popularity_pop_source_check
                       check (pop_source in ('wikimedia', 'wikimedia_parent_x0.8', 'none')),
    pop_home_cn        numeric constraint dish_popularity_pop_home_cn_check check (pop_home_cn between 0 and 1),
    pop_home_cn_source text constraint dish_popularity_pop_home_cn_source_check check (pop_home_cn_source <> ''),
    china_tier         text constraint dish_popularity_china_tier_check
                       check (china_tier in ('everyday', 'well_known', 'regional', 'rare')),
    version            text not null check (version <> ''),
    computed_at        date not null,
    _loaded_at         timestamptz not null default now(),
    constraint dish_popularity_pop_home_cn_paired
        check ((pop_home_cn is null) = (pop_home_cn_source is null)),
    constraint dish_popularity_none_is_005
        check (pop_source <> 'none' or pop_global = 0.05)
);
comment on table raw.dish_popularity is
    'Popularity and China home tier (pop-v1), one row per dish id, upserted by flavor-pipeline load-popularity '
    '(dish_popularity.csv; only the seven fields and the join key are loaded).';

------------------------------------------------------------------------------------------------------------------
-- public.dishes: popularity, the China home tier and their provenance
alter table public.dishes
    add column pop_global         float8 not null default 0.05
        constraint dishes_pop_global_check check (pop_global between 0 and 1),
    add column pop_source         text not null default 'none'
        constraint dishes_pop_source_check check (pop_source in ('wikimedia', 'wikimedia_parent_x0.8', 'none')),
    add column pop_home_cn        float8 constraint dishes_pop_home_cn_check check (pop_home_cn between 0 and 1),
    add column pop_home_cn_source text constraint dishes_pop_home_cn_source_check check (pop_home_cn_source <> ''),
    add column china_tier         text constraint dishes_china_tier_check
        check (china_tier in ('everyday', 'well_known', 'regional', 'rare')),
    add column pop_version        text,
    add column pop_computed_at    date,
    add constraint dishes_pop_home_cn_paired check ((pop_home_cn is null) = (pop_home_cn_source is null)),
    add constraint dishes_pop_none_is_005 check (pop_source <> 'none' or pop_global = 0.05);

comment on column public.dishes.pop_global is
    'Popularity 0-1 (AC-11-42); no data = 0.05 with pop_source none. A version row inherits its concept''s value.';
comment on column public.dishes.pop_source is
    'Where pop_global comes from: wikimedia, wikimedia_parent_x0.8 or none (no data).';
comment on column public.dishes.pop_home_cn is
    'Popularity among people from China, 0-1; dishes of China only (own region), null elsewhere (never 0).';
comment on column public.dishes.pop_home_cn_source is
    'Where pop_home_cn comes from; null exactly when pop_home_cn is null.';
comment on column public.dishes.china_tier is
    'The China home_tier: everyday, well_known, regional or rare; null outside China (AC-11-42, AC-12-09).';
comment on column public.dishes.pop_version is
    'Version of the popularity delivery the values come from (e.g. pop-v1); null when the dish has none.';
comment on column public.dishes.pop_computed_at is
    'Date the popularity values were computed; null when the dish has none.';
