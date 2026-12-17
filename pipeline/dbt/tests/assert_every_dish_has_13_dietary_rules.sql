-- Every dish has exactly one status for each of the 13 dietary rules (no dish silently missing a rule).
select d.dish_id, count(r.rule) as n_rules
from {{ ref('stg_catalog__dishes') }} as d
left join {{ ref('stg_catalog__dietary') }} as r on r.dish_id = d.dish_id
group by d.dish_id
having count(r.rule) <> 13
