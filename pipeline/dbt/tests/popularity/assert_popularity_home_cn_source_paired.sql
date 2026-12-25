{{ config(severity='error') }}
-- AC-11-42 (#259): pop_home_CN_source is null exactly when pop_home_CN is null (an empty source counts as null).
with rows as (
    select 'stg_popularity__dishes' as model, dish_id, pop_home_cn::numeric as pop_home_cn,
           nullif(btrim(pop_home_cn_source::text), '') as pop_home_cn_source
    from {{ ref('stg_popularity__dishes') }}
    union all
    select 'dim_dish', dish_id, pop_home_cn::numeric, nullif(btrim(pop_home_cn_source::text), '')
    from {{ ref('dim_dish') }}
)

select model, dish_id, pop_home_cn, pop_home_cn_source
from rows
where (pop_home_cn is null) <> (pop_home_cn_source is null)
