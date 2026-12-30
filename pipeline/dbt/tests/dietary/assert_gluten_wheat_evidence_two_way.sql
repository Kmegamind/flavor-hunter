{{ config(severity='error') }}
-- AC-11-81, AC-11-13 (#327, rewritten for #376, #379: "wheat match" became "gluten evidence match") [safety]: gluten
-- evidence in the gluten status, checked both ways on the catalog model (int_dietary_derived, grammar from
-- stg_catalog__dishes) and the draft model (int_dietary_derived_draft, grammar from int_composition_draft).
-- A grammar item has a gluten evidence match (AC-11-80) when
--   (a) a `term` of the seed `wheat_evidence` occurs in its lexicon-normalised text outside every occurrence of an
--       evidence exception that lies within one list item (macro phrase_hit with list_item_ids, AC-11-105, #412), or
--   (b) it has a soy-sauce match (AC-11-85): a `sauce_term` occurs outside every evidence exception, and either the
--       whole normalised text is that sauce term or a `sauce_context` row occurs in the same text.
-- The evidence exceptions are the seed's `exception` rows plus the `exception` entries of the lexicon's `gluten` rule
-- (raw.ingredient_lexicon). Only items that are not explicitly `"optional": true` count, and the hidden-ingredient
-- note never counts. Lists:
--   1. a `gluten_free` row labelled `unknown` with a non-optional gluten evidence match that is not
--      `not_compatible` from `ingredients`;
--   1b. the same for a row labelled `omit_on_request` (AC-11-94, #399: a required item that gives the evidence
--      turns a labelled `omit_on_request` into `not_compatible`);
--   2. a `gluten_free` row from `ingredients` without a non-optional gluten evidence match, or whose labelled status
--      is neither `unknown` nor `omit_on_request` (AC-11-81 rewritten for #399).
-- Select only; Postgres 15 compatible.
with seed as (
    select kind, phrase
    from {{ ref('wheat_evidence') }}
),

terms as (
    select phrase from seed where kind = 'term'
),

sauce_terms as (
    select phrase from seed where kind = 'sauce_term'
),

sauce_contexts as (
    select phrase from seed where kind = 'sauce_context'
),

exceptions as (
    select coalesce(array_agg(phrase), '{}'::text[]) as exc
    from (
        select phrase from seed where kind = 'exception'
        union
        select term from {{ source('raw', 'ingredient_lexicon') }} where key = 'gluten' and kind = 'exception'
    ) as e
),

grammars as (
    select 'catalog'::text as model, dish_id, flavour_grammar as g
    from {{ ref('stg_catalog__dishes') }}
    union all
    select 'draft', dish_id, flavour_grammar_draft
    from {{ ref('int_composition_draft') }}
),

items as (
    select gr.model, gr.dish_id, x.w, {{ list_item_ids("e.item ->> 'ingredient'", 'x.w') }} as iw
    from grammars as gr
    cross join lateral jsonb_each(case when jsonb_typeof(gr.g) = 'object' then gr.g else '{}'::jsonb end) as p
    cross join lateral jsonb_array_elements(
        case when jsonb_typeof(p.value) = 'array' then p.value else '[]'::jsonb end) as e (item)
    cross join lateral (select string_to_array({{ lexicon_norm("e.item ->> 'ingredient'") }}, ' ') as w) as x
    where jsonb_typeof(e.item -> 'ingredient') = 'string'
      and not coalesce(e.item -> 'optional' = 'true'::jsonb, false)
),

term_match as (
    select distinct i.model, i.dish_id
    from items as i
    cross join exceptions as x
    cross join terms as t
    where {{ phrase_hit('i.w', 't.phrase', 'x.exc', 'i.iw') }}
),

soy_sauce_match as (
    select distinct i.model, i.dish_id
    from items as i
    cross join exceptions as x
    cross join sauce_terms as t
    where {{ phrase_hit('i.w', 't.phrase', 'x.exc', 'i.iw') }}
      and (array_to_string(i.w, ' ') = t.phrase
           or exists (select 1 from sauce_contexts as c
                      where exists (select 1 from {{ phrase_spans('i.w', 'c.phrase') }} as o)))
),

evidence as (
    select model, dish_id from term_match
    union
    select model, dish_id from soy_sauce_match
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
       'unknown gluten label with a required gluten evidence match is not not_compatible from ingredients' as problem
from derived as d
join evidence as w on w.model = d.model and w.dish_id = d.dish_id
where d.labelled_status = 'unknown'
  and not (d.status = 'not_compatible' and d.source = 'ingredients')

union all

select d.model, d.dish_id, d.status, d.source, d.labelled_status,
       'omit_on_request gluten label with a required gluten evidence match is not not_compatible from ingredients'
from derived as d
join evidence as w on w.model = d.model and w.dish_id = d.dish_id
where d.labelled_status = 'omit_on_request'
  and not (d.status = 'not_compatible' and d.source = 'ingredients')

union all

select d.model, d.dish_id, d.status, d.source, d.labelled_status,
       'gluten status from ingredients without a required gluten evidence match on an unknown label'
from derived as d
left join evidence as w on w.model = d.model and w.dish_id = d.dish_id
where d.source = 'ingredients'
  and (w.dish_id is null or d.labelled_status is null
       or d.labelled_status not in ('unknown', 'omit_on_request'))
