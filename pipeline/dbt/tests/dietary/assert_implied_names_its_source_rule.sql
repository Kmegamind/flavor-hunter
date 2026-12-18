-- AC-11-14 [safety]: every implied row names the rule(s) it came from, each is an allowed implication for the
-- target rule (Q26), and each source rule is labelled `compatible` for the dish.
--   vegan => dairy_free, egg_free, shellfish_free; vegetarian => shellfish_free; fish_free (legacy) => shellfish_free
with allowed (rule, source_rule) as (
    values ('dairy_free', 'vegan'), ('egg_free', 'vegan'), ('shellfish_free', 'vegan'),
           ('shellfish_free', 'vegetarian'), ('shellfish_free', 'fish_free')
),
implied as (
    select d.dish_id, d.rule, d.derived_from, trim(s.source_rule) as source_rule
    from {{ ref('int_dietary_derived') }} as d
    cross join lateral unnest(string_to_array(coalesce(d.derived_from, ''), ',')) as s (source_rule)
    where d.source = 'implied'
)
select i.dish_id, i.rule, i.derived_from, i.source_rule
from implied as i
left join allowed as a on a.rule = i.rule and a.source_rule = i.source_rule
left join {{ ref('stg_catalog__dietary') }} as l on l.dish_id = i.dish_id and l.rule = i.source_rule
where a.rule is null or l.status is distinct from 'compatible'
union all
select dish_id, rule, derived_from, null
from {{ ref('int_dietary_derived') }}
where source = 'implied' and coalesce(trim(derived_from), '') = ''
