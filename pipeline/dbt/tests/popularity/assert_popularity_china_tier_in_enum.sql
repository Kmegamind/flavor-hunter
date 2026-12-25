{{ config(severity='error') }}
-- AC-11-42 (#259): china_tier (the China home_tier) is `everyday`, `well_known`, `regional` or `rare`, or null.
with rows as (
    select 'stg_popularity__dishes' as model, dish_id, china_tier::text as china_tier
    from {{ ref('stg_popularity__dishes') }}
    union all
    select 'dim_dish', dish_id, china_tier::text
    from {{ ref('dim_dish') }}
)

select model, dish_id, china_tier
from rows
where china_tier is not null and china_tier not in ('everyday', 'well_known', 'regional', 'rare')
