-- [safety] The mart never changes a status: each row equals the derived status (#16) for that dish and rule.
select coalesce(m.dish_id, d.dish_id) as dish_id, coalesce(m.rule, d.rule) as rule,
       m.status as mart_status, d.status as derived_status
from {{ ref('dish_dietary') }} as m
full outer join {{ ref('int_dietary_derived') }} as d on d.dish_id = m.dish_id and d.rule = m.rule
where m.status is distinct from d.status or m.status_source is distinct from d.source
