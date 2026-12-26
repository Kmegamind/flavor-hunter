{{ config(schema='intermediate', materialized='table') }}
-- #264 (AC-11-55 [safety]): the draft dietary rows of the relabel_pending dishes, 13 per dish, the same columns and
-- the same steps as int_dietary_derived (the shared macros dietary_ingredient_hits and dietary_derived), built from
-- the draft grammar and the dish's hidden-ingredient note (the fixed note of AC-11-49):
--   labels: the dish's all-`unknown` catalog labels (stg_catalog__dietary, AC-11-49);
--   then ingredient evidence (AC-11-13), definitions (AC-11-14) and gated LLM labels (AC-11-15).
-- A draft dish has no catalog label and no LLM label, so its statuses can only be `unknown` or `not_compatible`
-- (tests/draft/assert_dietary_draft_never_permissive.sql). Intermediate only: never published.
with draft_dishes as (
    select x.dish_id, x.flavour_grammar_draft as flavour_grammar, d.hidden_ingredient_risks
    from {{ ref('int_composition_draft') }} as x
    join {{ ref('stg_catalog__dishes') }} as d on d.dish_id = x.dish_id
),

draft_labels as (
    select l.*
    from {{ ref('stg_catalog__dietary') }} as l
    where l.dish_id in (select dish_id from draft_dishes)
),

draft_hits as (
    {{ dietary_ingredient_hits('draft_dishes') }}
),

draft_llm as (
    select l.*
    from {{ ref('int_dietary_labels') }} as l
    where l.dish_id in (select dish_id from draft_dishes)
)

select derived.*
from (
    {{ dietary_derived('draft_labels', 'draft_dishes', 'draft_hits', 'draft_llm') }}
) as derived
