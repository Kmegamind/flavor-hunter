{{ config(severity='error') }}
-- #259: the loaded popularity has exactly one row per dish id, and every dish id is a catalog dish (dim_dish).
select dish_id, 'more than one row' as problem
from {{ ref('stg_popularity__dishes') }}
group by dish_id
having count(*) > 1

union all

select p.dish_id, 'not a catalog dish'
from {{ ref('stg_popularity__dishes') }} as p
where not exists (select 1 from {{ ref('dim_dish') }} as d where d.dish_id = p.dish_id)
