-- Every catalog dish appears exactly once in dim_dish, and dim_dish has no dish the catalog does not have.
with c as (select dish_id, count(*) as n from {{ ref('stg_catalog__dishes') }} group by dish_id),
     m as (select dish_id, count(*) as n from {{ ref('dim_dish') }} group by dish_id)
select coalesce(c.dish_id, m.dish_id) as dish_id, c.n as n_catalog, m.n as n_mart
from c
full outer join m on m.dish_id = c.dish_id
where c.n is distinct from 1 or m.n is distinct from 1
