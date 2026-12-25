{{ config(severity='error') }}
-- AC-11-42 (#259): pop_source is `wikimedia`, `wikimedia_parent_x0.8` or `none`, never empty.
with rows as (
    select 'stg_popularity__dishes' as model, dish_id, pop_source::text as pop_source
    from {{ ref('stg_popularity__dishes') }}
    union all
    select 'dim_dish', dish_id, pop_source::text
    from {{ ref('dim_dish') }}
)

select model, dish_id, pop_source
from rows
where pop_source is null or pop_source not in ('wikimedia', 'wikimedia_parent_x0.8', 'none')
