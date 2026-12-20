-- AC-07-08, AC-11-13 [safety]: shellfish / egg / soy are `unknown`, except `not_compatible` where a required grammar
-- ingredient matches the rule's lexicon, `compatible` implied by a definition, and a gated LLM label without a
-- required hit (#96; checked in detail by assert_llm_labels_applied_safely.sql).
-- Fails both ways: a value without that evidence, and a matching required ingredient that did not set
-- `not_compatible`.
with new_rules as (
    select d.dish_id, d.rule, d.status, d.source, left(l.source_column, -7) as rule_key, l.status as label
    from {{ ref('int_dietary_derived') }} as d
    join {{ ref('stg_catalog__dietary') }} as l using (dish_id, rule)
    where d.rule in ('shellfish_free', 'egg_free', 'soy_free')
),
required_hit as (
    select distinct dish_id, rule_key
    from {{ ref('int_dietary_ingredient_hits') }}
    where origin = 'grammar' and match_class = 'definite' and not is_optional
)
select n.dish_id, n.rule, n.status, n.source, (r.dish_id is not null) as has_required_hit
from new_rules as n
left join required_hit as r on r.dish_id = n.dish_id and r.rule_key = n.rule_key
where n.label = 'unknown'
  and not (
        (n.status = 'not_compatible' and n.source = 'ingredients' and r.dish_id is not null)
     or (n.status = 'compatible' and n.source = 'implied' and r.dish_id is null)
     or (n.status in ('compatible', 'not_compatible') and n.source = 'llm_draft' and r.dish_id is null)
     or (n.status = 'unknown' and n.source = 'label' and r.dish_id is null)
  )
