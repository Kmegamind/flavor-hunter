{{ config(severity='error') }}
-- AC-07-08, AC-11-13, AC-11-87 (#391) [safety]: the nine rules with lexicon ingredient evidence (shellfish, egg, soy,
-- pork, halal, fish, dairy, vegetarian, vegan; gluten has its own test, assert_gluten_wheat_evidence_two_way) are
-- checked both ways on the catalog model (int_dietary_derived; hits int_dietary_ingredient_hits) and the draft model
-- (int_dietary_derived_draft; hits recomputed here from the draft grammar with the same macro
-- dietary_ingredient_hits). A required definite match is a grammar item (not explicitly `"optional": true`, never
-- the hidden-ingredient note) whose lexicon match class is `definite` (a term or hidden form outside the rule's
-- exceptions; may_contain never counts). Lists:
--   1. a row labelled `unknown` with a required definite match that is not `not_compatible` from `ingredients`;
--   2. a row from `ingredients` without a required definite match, or whose labelled status is not `unknown`;
--   3. a row labelled `unknown` without a required definite match whose status is not one of: `unknown` (label),
--      `compatible` implied by a definition, or a gated LLM label (#96; checked in detail by
--      assert_llm_labels_applied_safely.sql).
-- Select only; Postgres 15 compatible.
with rule_keys (rule, rule_key) as (
    values ('shellfish_free', 'shellfish'), ('egg_free', 'egg'), ('soy_free', 'soy'), ('pork_free', 'pork'),
           ('halal', 'halal'), ('fish_free', 'fish'), ('dairy_free', 'dairy'), ('vegetarian', 'veg'),
           ('vegan', 'vegan')
),

draft_dishes as (
    select x.dish_id, x.flavour_grammar_draft as flavour_grammar, d.hidden_ingredient_risks
    from {{ ref('int_composition_draft') }} as x
    join {{ ref('stg_catalog__dishes') }} as d on d.dish_id = x.dish_id
),

draft_hits as (
    {{ dietary_ingredient_hits('draft_dishes') }}
),

required_hit as (
    select distinct 'catalog'::text as model, dish_id, rule_key
    from {{ ref('int_dietary_ingredient_hits') }}
    where origin = 'grammar' and match_class = 'definite' and not is_optional
    union
    select distinct 'draft', dish_id, rule_key
    from draft_hits
    where origin = 'grammar' and match_class = 'definite' and not is_optional
),

derived as (
    select 'catalog'::text as model, d.dish_id, d.rule, d.status::text as status, d.source,
           d.labelled_status::text as label, k.rule_key
    from {{ ref('int_dietary_derived') }} as d
    join rule_keys as k on k.rule = d.rule
    union all
    select 'draft', d.dish_id, d.rule, d.status::text, d.source, d.labelled_status::text, k.rule_key
    from {{ ref('int_dietary_derived_draft') }} as d
    join rule_keys as k on k.rule = d.rule
),

checked as (
    select n.*, (r.dish_id is not null) as has_required_hit
    from derived as n
    left join required_hit as r on r.model = n.model and r.dish_id = n.dish_id and r.rule_key = n.rule_key
)

select model, dish_id, rule, status, source, label, has_required_hit,
       'unknown label with a required definite lexicon match is not not_compatible from ingredients' as problem
from checked
where label = 'unknown' and has_required_hit
  and not (status = 'not_compatible' and source = 'ingredients')

union all

select model, dish_id, rule, status, source, label, has_required_hit,
       'status from ingredients without a required definite lexicon match on an unknown label'
from checked
where source = 'ingredients' and (not has_required_hit or label is distinct from 'unknown')

union all

select model, dish_id, rule, status, source, label, has_required_hit,
       'unknown label without a required definite lexicon match has an unexpected status or source'
from checked
where label = 'unknown' and not has_required_hit
  and not (
        (status = 'compatible' and source = 'implied')
     or (status in ('compatible', 'not_compatible') and source = 'llm_draft')
     or (status = 'unknown' and source = 'label')
  )
