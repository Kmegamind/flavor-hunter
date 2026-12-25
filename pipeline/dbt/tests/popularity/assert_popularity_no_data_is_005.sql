{{ config(severity='error') }}
-- AC-11-42 (#259): no data means pop_global = 0.05 with pop_source `none` (owner decision 2026-12-24).
with rows as (
    select 'stg_popularity__dishes' as model, dish_id, pop_global::numeric as pop_global,
           pop_source::text as pop_source
    from {{ ref('stg_popularity__dishes') }}
    union all
    select 'dim_dish', dish_id, pop_global::numeric, pop_source::text
    from {{ ref('dim_dish') }}
)

select model, dish_id, pop_global, pop_source
from rows
where pop_source = 'none' and pop_global is distinct from 0.05
