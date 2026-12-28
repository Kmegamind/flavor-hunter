{{ config(meta={'dagster': {'ref': {'name': 'dim_dish'}}}) }}
-- meta.dagster.ref: Dagster shows this multi-model test as an asset check on that model (test_dagster_defs.py).
-- AC-11-63 (#365): dim_dish.native_name_none is never null (allowed null rate 0), and a dish with native_name_none
-- true has no native row in dish_search_names. One row per problem.
select dish_id, 'native_name_none is null' as problem
from {{ ref('dim_dish') }}
where native_name_none is null

union all
select d.dish_id, 'native_name_none dish has a native name'
from {{ ref('dim_dish') }} as d
where d.native_name_none
  and exists (select 1 from {{ ref('dish_search_names') }} as s where s.dish_id = d.dish_id and s.kind = 'native')
