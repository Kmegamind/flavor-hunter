{{ config(severity='error') }}
-- AC-11-42 (#259, owner decision 2026-12-24): a version row (`<concept>/<variant>`, AC-11-44) inherits its concept's
-- pop_global and pop_source, and (when it is a dish of China) its pop_home_CN and pop_home_CN_source: every catalog
-- row of one concept has the same values.
-- depends_on: {{ ref('stg_popularity__dishes') }}
select concept_id, 'pop_global, pop_source' as fields, count(*) as n_rows
from {{ ref('dim_dish') }}
group by concept_id
having count(distinct (pop_global::numeric, pop_source::text)) > 1

union all

select concept_id, 'pop_home_cn, pop_home_cn_source', count(*)
from {{ ref('dim_dish') }}
where pop_home_cn is not null
group by concept_id
having count(distinct (pop_home_cn::numeric, pop_home_cn_source::text)) > 1
