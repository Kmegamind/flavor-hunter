-- Every dish in dim_dish has exactly 13 dietary rows, one per rule (a missing rule would silently drop a check).
select d.dish_id, count(r.rule) as n_rows, count(distinct r.rule) as n_rules
from {{ ref('dim_dish') }} as d
left join {{ ref('dish_dietary') }} as r on r.dish_id = d.dish_id
group by d.dish_id
having count(r.rule) <> 13 or count(distinct r.rule) <> 13
