{{ config(schema='intermediate', materialized='view') }}
-- Course disagreements between our meal_role and the course of a counted external match (#23): one row per dish
-- and source, from the dish's best match when it is counted (exact, alias, fuzzy_high).
-- External course: Wikidata course_group (category tree), WorldCuisines course_guess (coarse categories).
-- Only the main / not-main boundary is checked, because that is what decides whether a dish can be picked:
--   catalog_main_external_not_main  our main; Wikidata sweet, bread_pastry, side_snack or drink_sauce;
--                                   WorldCuisines sweet or other (bread, pastry, snack, side, salad, ...)
--   catalog_not_main_external_main  our dessert, side or snack; external main_like
-- Not checked: small plate and seasonal (either can be a meal), Wikidata maybe_main and unclassified, and
-- sweet vs bread/snack (neither is a main). The catalog meal_role is carried unchanged.
with best as (
    select *
    from {{ ref('int_dish_external_matches') }}
    where is_best_for_dish and is_counted
),

external_courses as (
    select 'wikidata' as source, qid as external_id, course_group as external_course
    from {{ ref('stg_wd__items') }}
    union all
    select 'worldcuisines', row_idx::text, course_guess from {{ ref('stg_wc__dishes') }}
),

classified as (
    select
        b.dish_id,
        b.source,
        b.external_id,
        b.external_name,
        b.tier,
        d.canonical_name,
        d.meal_role,
        e.external_course,
        case
            when d.meal_role = 'main'
                 and e.external_course in ('sweet', 'bread_pastry', 'side_snack', 'drink_sauce', 'other')
                then 'catalog_main_external_not_main'
            when d.meal_role in ('dessert', 'side', 'snack') and e.external_course = 'main_like'
                then 'catalog_not_main_external_main'
        end as kind
    from best as b
    join {{ ref('stg_catalog__dishes') }} as d using (dish_id)
    join external_courses as e on e.source = b.source and e.external_id = b.external_id
)

select
    source || ':' || dish_id as conflict_key,
    dish_id,
    canonical_name,
    source,
    external_id,
    external_name,
    tier                     as match_tier,
    meal_role,
    external_course,
    kind
from classified
where kind is not null
