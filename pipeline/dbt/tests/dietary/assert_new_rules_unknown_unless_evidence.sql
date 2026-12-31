{{ config(severity='error') }}
-- AC-07-08, AC-11-13, AC-11-87 (#391), AC-11-90 and AC-11-91 (#394) [safety]: the twelve rules with lexicon ingredient
-- evidence (shellfish, egg, soy, pork, halal, fish, dairy, vegetarian, vegan, peanut, tree nut, sesame; gluten has its
-- own test, assert_gluten_wheat_evidence_two_way) are checked both ways on the catalog model (int_dietary_derived;
-- hits int_dietary_ingredient_hits) and the draft model (int_dietary_derived_draft; hits recomputed here from the
-- draft grammar with the same macro dietary_ingredient_hits). A required definite match is a grammar item (not
-- explicitly `"optional": true`, never the hidden-ingredient note) whose lexicon match class is `definite` (a term or
-- hidden form outside the rule's exceptions; may_contain never counts) and, for peanut, tree nut and sesame only,
-- that no free-from phrase of that rule stops (the dbt seed nut_sesame_evidence, AC-11-91; lexicon matching rules 1
-- and 2: macros lexicon_norm and phrase_spans; a phrase stops only the matches in its own list item, AC-11-105, #412:
-- macro definite_match_not_stopped, shared with dietary_derived). Lists:
--   1. a row labelled `unknown` with a required definite match that is not `not_compatible` from `ingredients`;
--   1b. a row labelled `omit_on_request` with a required definite match that is not `not_compatible` from
--      `ingredients` (AC-11-94, #399);
--   2. a row from `ingredients` without a required definite match, or whose labelled status is neither `unknown`
--      nor `omit_on_request` (AC-11-87, AC-11-90 rewritten for #399);
--   3. a row labelled `unknown` without a required definite match whose status is not one of: `unknown` (label),
--      `compatible` implied by a definition, or a gated LLM label (#96; checked in detail by
--      assert_llm_labels_applied_safely.sql) or a gated Claude label (#431, AC-11-107; checked in detail by
--      assert_claude_label_input_current, assert_claude_label_batch_approved and assert_claude_label_prerequisites).
-- Select only; Postgres 15 compatible.
with rule_keys (rule, rule_key) as (
    values ('shellfish_free', 'shellfish'), ('egg_free', 'egg'), ('soy_free', 'soy'), ('pork_free', 'pork'),
           ('halal', 'halal'), ('fish_free', 'fish'), ('dairy_free', 'dairy'), ('vegetarian', 'veg'),
           ('vegan', 'vegan'), ('peanut_free', 'peanut'), ('tree_nut_free', 'treenut'), ('sesame_free', 'sesame')
),

-- AC-11-91: free-from phrases apply to these three lexicon keys only (a broken seed row can never silence another rule)
free_from as (
    select rule as rule_key, {{ lexicon_norm('phrase') }} as phrase
    from {{ ref('nut_sesame_evidence') }}
    where kind = 'free_from'
      and rule in ('peanut', 'treenut', 'sesame')
      and coalesce(trim(phrase), '') <> ''
),

draft_dishes as (
    select x.dish_id, x.flavour_grammar_draft as flavour_grammar, d.hidden_ingredient_risks
    from {{ ref('int_composition_draft') }} as x
    join {{ ref('stg_catalog__dishes') }} as d on d.dish_id = x.dish_id
),

draft_hits as (
    {{ dietary_ingredient_hits('draft_dishes') }}
),

definite_hits as (
    select distinct 'catalog'::text as model, dish_id, rule_key, ingredient
    from {{ ref('int_dietary_ingredient_hits') }}
    where origin = 'grammar' and match_class = 'definite' and not is_optional
    union
    select distinct 'draft', dish_id, rule_key, ingredient
    from draft_hits
    where origin = 'grammar' and match_class = 'definite' and not is_optional
),

hit_words as (
    select h.model, h.dish_id, h.rule_key, x.w, {{ list_item_ids('h.ingredient', 'x.w') }} as iw
    from definite_hits as h
    cross join lateral (select string_to_array({{ lexicon_norm('h.ingredient') }}, ' ') as w) as x
),

-- the nine rules: any required definite match; peanut, tree nut, sesame: one that no free-from phrase stops
required_hit as (
    select distinct h.model, h.dish_id, h.rule_key
    from hit_words as h
    where h.rule_key not in ('peanut', 'treenut', 'sesame')
       or {{ definite_match_not_stopped('h.w', 'h.iw', 'h.rule_key', 'free_from') }}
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
       'omit_on_request label with a required definite lexicon match is not not_compatible from ingredients'
from checked
where label = 'omit_on_request' and has_required_hit
  and not (status = 'not_compatible' and source = 'ingredients')

union all

select model, dish_id, rule, status, source, label, has_required_hit,
       'status from ingredients without a required definite lexicon match on an unknown label'
from checked
where source = 'ingredients'
  and (not has_required_hit or label is null or label not in ('unknown', 'omit_on_request'))

union all

select model, dish_id, rule, status, source, label, has_required_hit,
       'unknown label without a required definite lexicon match has an unexpected status or source'
from checked
where label = 'unknown' and not has_required_hit
  and not (
        (status = 'compatible' and source = 'implied')
     or (status in ('compatible', 'not_compatible') and source = 'llm_draft')
     or (status in ('compatible', 'not_compatible') and source = 'claude_label')
     or (status = 'unknown' and source = 'label')
  )
