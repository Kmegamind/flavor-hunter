{{ config(severity='error') }}
-- AC-11-42 (#259): every catalog dish has pop_global and pop_source (no data -> 0.05, pop_source `none`).
-- depends_on: {{ ref('stg_popularity__dishes') }}
select dish_id, pop_global, pop_source
from {{ ref('dim_dish') }}
where pop_global is null or pop_source is null
