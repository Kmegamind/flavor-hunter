{{ config(severity='error') }}
-- AC-11-81, AC-11-13 (#327) [safety]: wheat evidence in the gluten status, checked both ways on the catalog model
-- (int_dietary_derived, grammar from stg_catalog__dishes) and the draft model (int_dietary_derived_draft, grammar
-- from int_composition_draft). A grammar item has a wheat match when a `term` of the seed `wheat_evidence` occurs in
-- its lexicon-normalised text outside every `exception` occurrence (AC-11-80, macro phrase_hit); only items that are
-- not explicitly `"optional": true` count, and the hidden-ingredient note never counts. Lists:
--   1. a `gluten_free` row labelled `unknown` with a non-optional wheat match that is not `not_compatible` from
--      `ingredients`;
--   2. a `gluten_free` row from `ingredients` without a non-optional wheat match, or whose labelled status is not
--      `unknown`.
-- Select only; Postgres 15 compatible.
with seed as (
    select kind, phrase
    from {{ ref('wheat_evidence') }}
),

terms as (
    select phrase from seed where kind = 'term'
),

exceptions as (
    select coalesce(array_agg(phrase), '{}'::text[]) as exc
    from seed
    where kind = 'exception'
),

grammars as (
    select 'catalog'::text as model, dish_id, flavour_grammar as g
    from {{ ref('stg_catalog__dishes') }}
    union all
    select 'draft', dish_id, flavour_grammar_draft
    from {{ ref('int_composition_draft') }}
),

items as (
    select gr.model, gr.dish_id, string_to_array({{ lexicon_norm("e.item ->> 'ingredient'") }}, ' ') as w
    from grammars as gr
    cross join lateral jsonb_each(case when jsonb_typeof(gr.g) = 'object' then gr.g else '{}'::jsonb end) as p
    cross join lateral jsonb_array_elements(
        case when jsonb_typeof(p.value) = 'array' then p.value else '[]'::jsonb end) as e (item)
    where jsonb_typeof(e.item -> 'ingredient') = 'string'
      and not coalesce(e.item -> 'optional' = 'true'::jsonb, false)
),

wheat as (
    select distinct i.model, i.dish_id
    from items as i
    cross join exceptions as x
    cross join terms as t
    where {{ phrase_hit('i.w', 't.phrase', 'x.exc') }}
),

derived as (
    select 'catalog'::text as model, dish_id, status::text as status, source, labelled_status::text as labelled_status
    from {{ ref('int_dietary_derived') }}
    where rule = 'gluten_free'
    union all
    select 'draft', dish_id, status::text, source, labelled_status::text
    from {{ ref('int_dietary_derived_draft') }}
    where rule = 'gluten_free'
)

select d.model, d.dish_id, d.status, d.source, d.labelled_status,
       'unknown gluten label with a required wheat match is not not_compatible from ingredients' as problem
from derived as d
join wheat as w on w.model = d.model and w.dish_id = d.dish_id
where d.labelled_status = 'unknown'
  and not (d.status = 'not_compatible' and d.source = 'ingredients')

union all

select d.model, d.dish_id, d.status, d.source, d.labelled_status,
       'gluten status from ingredients without a required wheat match on an unknown label'
from derived as d
left join wheat as w on w.model = d.model and w.dish_id = d.dish_id
where d.source = 'ingredients'
  and (w.dish_id is null or d.labelled_status is distinct from 'unknown')
