-- #16 safety stance: derivation never changes a catalog status other than `unknown` (conflicts go to
-- int_dietary_contradictions for the owner), and every dish keeps exactly one row per catalog rule.
-- AC-11-94 (#399): the one exception is a labelled `omit_on_request` that becomes `not_compatible` with source
-- `ingredients` (whether a required item really gives that evidence is checked both ways by
-- assert_new_rules_unknown_unless_evidence and assert_gluten_wheat_evidence_two_way). Any other change of a labelled
-- status still fails.
select coalesce(d.dish_id, l.dish_id) as dish_id, coalesce(d.rule, l.rule) as rule,
       l.status as label, d.status as derived
from {{ ref('int_dietary_derived') }} as d
full join {{ ref('stg_catalog__dietary') }} as l on l.dish_id = d.dish_id and l.rule = d.rule
where d.dish_id is null or l.dish_id is null
   or (l.status <> 'unknown'
       and (d.status is distinct from l.status or d.source <> 'label')
       and not (l.status = 'omit_on_request' and d.status = 'not_compatible' and d.source = 'ingredients'))
union all
select dish_id, rule, null, null
from {{ ref('int_dietary_derived') }}
group by dish_id, rule
having count(*) > 1
