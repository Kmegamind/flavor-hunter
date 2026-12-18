{{ config(schema='intermediate', materialized='view') }}
-- Country disagreements between our catalog and a counted external match (#23, AC-11-06): one row per dish and
-- source whose best match (is_best_for_dish, which already prefers an agreeing country among equally strong
-- tiers) is counted (exact, alias, fuzzy_high) and names only other countries. fuzzy_review and
-- related_contains never raise a conflict. The catalog country is carried unchanged: the external countries are
-- a second opinion for a human (review_queue), never a correction.
with best as (
    select *
    from {{ ref('int_dish_external_matches') }}
    where is_best_for_dish and is_counted and country_agree = 'different'
),

external_countries as (
    select 'wikidata' as source, qid as external_id, country_codes from {{ ref('stg_wd__items') }}
    union all
    select 'worldcuisines', row_idx::text, country_codes from {{ ref('stg_wc__dishes') }}
)

select
    b.source || ':' || b.dish_id  as conflict_key,
    b.dish_id,
    d.canonical_name,
    b.source,
    b.external_id,
    b.external_name,
    b.tier                        as match_tier,
    d.country_code,
    e.country_codes               as external_country_codes
from best as b
join {{ ref('stg_catalog__dishes') }} as d using (dish_id)
join external_countries as e on e.source = b.source and e.external_id = b.external_id
