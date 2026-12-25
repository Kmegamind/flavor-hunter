{{ config(severity='error') }}
-- AC-11-42 (#259): pop_global and pop_home_CN are in [0, 1]; a value outside is refused, never truncated.
-- Checked on the loaded rows and on the catalog.
with scores as (
    select 'stg_popularity__dishes' as model, p.dish_id, v.field, v.value
    from {{ ref('stg_popularity__dishes') }} as p
    cross join lateral (values
        ('pop_global', p.pop_global::numeric), ('pop_home_cn', p.pop_home_cn::numeric)
    ) as v (field, value)
    union all
    select 'dim_dish', d.dish_id, v.field, v.value
    from {{ ref('dim_dish') }} as d
    cross join lateral (values
        ('pop_global', d.pop_global::numeric), ('pop_home_cn', d.pop_home_cn::numeric)
    ) as v (field, value)
)

select model, dish_id, field, value
from scores
where value is not null and (value < 0 or value > 1 or value = 'NaN'::numeric)
