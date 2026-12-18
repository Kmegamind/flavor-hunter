-- #16 safety stance: derivation never changes a catalog status other than `unknown` (conflicts go to
-- int_dietary_contradictions for the owner), and every dish keeps exactly one row per catalog rule.
select coalesce(d.dish_id, l.dish_id) as dish_id, coalesce(d.rule, l.rule) as rule,
       l.status as label, d.status as derived
from {{ ref('int_dietary_derived') }} as d
full join {{ ref('stg_catalog__dietary') }} as l on l.dish_id = d.dish_id and l.rule = d.rule
where d.dish_id is null or l.dish_id is null
   or (l.status <> 'unknown' and (d.status is distinct from l.status or d.source <> 'label'))
union all
select dish_id, rule, null, null
from {{ ref('int_dietary_derived') }}
group by dish_id, rule
having count(*) > 1
