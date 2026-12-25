{{ config(severity='error') }}
-- AC-11-42 (#259): pop_home_CN, pop_home_CN_source and china_tier belong to dishes of China (by the row's own region
-- field, also for a version row); they are null for every other dish, never filled.
-- depends_on: {{ ref('stg_popularity__dishes') }}
select dish_id, region, pop_home_cn, pop_home_cn_source, china_tier
from {{ ref('dim_dish') }}
where (pop_home_cn is not null or pop_home_cn_source is not null or china_tier is not null)
  and region is distinct from 'China'
