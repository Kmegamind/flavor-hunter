-- AC-11-15 [safety] (#96): a gated LLM label (source `llm_draft`) only fills a shellfish / egg / soy status that is
-- still `unknown` after the catalog label, ingredient evidence and definitions; it equals the gated label row; a
-- `compatible` one has no lexicon hit at all (term, hidden form or may-contain, optional or not, risk note
-- included); and int_dietary_labels has one row per dish and rule.
-- (Which `compatible` labels reach int_dietary_labels at all is the spot-check gate in
-- flavor_pipeline/label/dietary.py, tested in pipeline/tests/test_label.py.)
select d.dish_id, d.rule, d.status::text as status, 'llm_draft_applied_unsafely' as problem
from {{ ref('int_dietary_derived') }} as d
left join {{ ref('int_dietary_labels') }} as l on l.dish_id = d.dish_id and l.rule = d.rule
where d.source = 'llm_draft'
  and (l.dish_id is null
       or l.status is distinct from d.status
       or d.derived_from is distinct from l.label_version
       or d.rule not in ('shellfish_free', 'egg_free', 'soy_free')
       or d.labelled_status <> 'unknown'
       or d.implied_from is not null
       or d.required_hits is not null
       or (d.status = 'compatible' and d.has_any_lexicon_hit)
       -- a rule whose definition covers this one is omit_on_request or compatible: the definition decides
       or exists (
           select 1
           from {{ ref('stg_catalog__dietary') }} as c
           join (values ('dairy_free', 'vegan'), ('egg_free', 'vegan'), ('shellfish_free', 'vegan'),
                        ('shellfish_free', 'vegetarian'), ('shellfish_free', 'fish_free'))
                as i (rule, source_rule) on i.source_rule = c.rule
           where c.dish_id = d.dish_id and i.rule = d.rule and c.status in ('omit_on_request', 'compatible')))
union all
select dish_id, rule, null, 'duplicate_label'
from {{ ref('int_dietary_labels') }}
group by dish_id, rule
having count(*) > 1
