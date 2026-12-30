{{ config(severity='warn') }}
-- AC-11-85 Labelled rows (#379) [safety]: `soy` is not a gluten term of the lexicon, so the AC-11-09 gate does not
-- see a soy-sauce match, and ingredient evidence never changes a labelled `compatible` status (AC-11-13). Lists every
-- catalog `gluten_free` row whose labelled status is `compatible` or `omit_on_request` and that has a non-optional
-- soy-sauce match (dish id, status, label_version, the matched item text). Changes no status; the rows go to the
-- coordinator (AC-11-89 3 (c)); a confirmed plain soy sauce is corrected in data/seed/catalog/dishes.csv.
-- AC-11-85 rewritten for #399: since AC-11-94 a labelled `omit_on_request` with a non-optional soy-sauce match is
-- published `not_compatible` from `ingredients`, so only rows whose derived (published) status is `compatible` are
-- listed.
-- Soy-sauce match (AC-11-85): a `sauce_term` of the seed `wheat_evidence` occurs in the item's lexicon-normalised
-- text outside every evidence exception (the seed's `exception` rows plus the lexicon's `gluten` exceptions; an
-- exception occurrence applies only within one list item, AC-11-105, #412), and
-- either the whole normalised text is that sauce term or a `sauce_context` row occurs in the same text. Select only;
-- Postgres 15 compatible.
with seed as (
    select kind, phrase
    from {{ ref('wheat_evidence') }}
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

-- Speed only (same rows): an occurrence of a sauce term starts with its first word, written exactly or (one-word
-- phrase) with its plural ending, so an item holding none of these words cannot match and is skipped before the
-- matcher runs.
sauce_first_words as (
    select coalesce(array_agg(distinct f.word), '{}'::text[]) as words
    from sauce_terms as t
    cross join lateral (
        select split_part(t.phrase, ' ', 1) as word
        union all
        select v from unnest(array[t.phrase || 's', t.phrase || 'es', left(t.phrase, -1) || 'ies']) as v
        where t.phrase not like '% %'
    ) as f
),

all_items as (
    select
        s.dish_id,
        s.label_version,
        e.item ->> 'ingredient' as ingredient,
        string_to_array({{ lexicon_norm("e.item ->> 'ingredient'") }}, ' ') as w
    from {{ ref('stg_catalog__dishes') }} as s
    cross join lateral jsonb_each(
        case when jsonb_typeof(s.flavour_grammar) = 'object' then s.flavour_grammar else '{}'::jsonb end) as p
    cross join lateral jsonb_array_elements(
        case when jsonb_typeof(p.value) = 'array' then p.value else '[]'::jsonb end) as e (item)
    where jsonb_typeof(e.item -> 'ingredient') = 'string'
      and not coalesce(e.item -> 'optional' = 'true'::jsonb, false)
),

items as materialized (
    select i.*, {{ list_item_ids('i.ingredient', 'i.w') }} as iw
    from all_items as i
    cross join sauce_first_words as f
    where i.w && f.words
),

matches as (
    select distinct i.dish_id, i.label_version, i.ingredient
    from items as i
    cross join exceptions as x
    cross join sauce_terms as t
    where {{ phrase_hit('i.w', 't.phrase', 'x.exc', 'i.iw') }}
      and (array_to_string(i.w, ' ') = t.phrase
           or exists (select 1 from sauce_contexts as c
                      where exists (select 1 from {{ phrase_spans('i.w', 'c.phrase') }} as o)))
)

select d.dish_id, d.labelled_status::text as status, m.label_version, m.ingredient
from {{ ref('int_dietary_derived') }} as d
join matches as m on m.dish_id = d.dish_id
where d.rule = 'gluten_free'
  and d.labelled_status in ('compatible', 'omit_on_request')
  and d.status = 'compatible'
