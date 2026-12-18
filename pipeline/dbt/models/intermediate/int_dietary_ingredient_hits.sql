{{ config(schema='intermediate', materialized='table') }}
-- Which dietary rules each dish's ingredients (and hidden-ingredient-risk note) match in the ingredient lexicon.
-- One row per text and rule that matches. Implements the lexicon's `matching` field
-- (data/seed/ingredient_lexicon.json) in SQL; pipeline/tests/test_dietary_derived.py checks it against the Python
-- matcher (flavor_pipeline.lexicon) on the whole catalog.
--   1. text normalised like the terms (macro lexicon_norm); terms are stored normalised
--   2. a term matches whole words: every run of n consecutive words is compared with the n-word terms, the last
--      word may carry a plural ending ('s' / 'es'; consonant+'y' terms: 'ies' instead)
--   3. a term occurrence lying inside an occurrence of one of the same rule's exceptions does not count
--   4. `definite` = a term or hidden form matched; otherwise `may_contain`
-- Word n-grams joined on equality (instead of one regex per term) keep this fast and make rule 3 exact (spans).
with grammar_items as (
    select
        d.dish_id,
        p.key as grammar_part,
        e.position,
        e.item ->> 'ingredient' as ingredient,
        -- only an explicit `"optional": true` counts as optional; anything else is treated as required
        coalesce(e.item -> 'optional' = 'true'::jsonb, false) as is_optional
    from {{ ref('stg_catalog__dishes') }} as d
    cross join lateral jsonb_each(
        case when jsonb_typeof(d.flavour_grammar) = 'object' then d.flavour_grammar else '{}'::jsonb end) as p
    cross join lateral jsonb_array_elements(
        case when jsonb_typeof(p.value) = 'array' then p.value else '[]'::jsonb end)
        with ordinality as e (item, position)
    where jsonb_typeof(e.item -> 'ingredient') = 'string'
),

texts as (
    select row_number() over () as text_id, *
    from (
        select dish_id, 'grammar' as origin, grammar_part, position, ingredient, is_optional
        from grammar_items
        union all
        select dish_id, 'risks', null, null, hidden_ingredient_risks, false
        from {{ ref('stg_catalog__dishes') }}
        where coalesce(trim(hidden_ingredient_risks), '') <> ''
    ) as t
),

words as (
    select t.text_id, string_to_array({{ lexicon_norm('t.ingredient') }}, ' ') as w
    from texts as t
),

lexicon as (
    select kind, key as rule_key, term,
           term ~ '[^aeiou]y$' as is_y_plural,
           array_length(string_to_array(term, ' '), 1) as n_words
    from {{ source('raw', 'ingredient_lexicon') }}
    where kind in ('term', 'hidden_form', 'may_contain', 'exception')
),

-- every run of n consecutive words (1 <= n <= longest term), as [first, last] word positions
ngrams as (
    select w.text_id, s.first_word, s.first_word + n.n - 1 as last_word,
           array_to_string(w.w[s.first_word:s.first_word + n.n - 2], ' ') as head,  -- words before the last
           w.w[s.first_word + n.n - 1] as last
    from words as w
    cross join generate_series(1, (select max(n_words) from lexicon)) as n (n)
    cross join lateral generate_series(1, coalesce(array_length(w.w, 1), 0) - n.n + 1) as s (first_word)
    where w.w[1] <> ''
),

-- what the run would be without a plural ending on its last word
forms as (
    select text_id, first_word, last_word, head, last as base, '' as ending from ngrams
    union all
    select text_id, first_word, last_word, head, left(last, -1), 's' from ngrams
    where last like '_%s'
    union all
    select text_id, first_word, last_word, head, left(last, -2), 'es' from ngrams
    where last like '_%es'
    union all
    select text_id, first_word, last_word, head, left(last, -3) || 'y', 'ies' from ngrams
    where last like '_%ies'
),

occurrences as (
    select distinct f.text_id, f.first_word, f.last_word, l.kind, l.rule_key, l.term
    from forms as f
    join lexicon as l
      on l.term = case when f.head = '' then f.base else f.head || ' ' || f.base end
     and (f.ending = ''
          or (l.is_y_plural and f.ending = 'ies')
          or (not l.is_y_plural and f.ending in ('s', 'es')))
),

hits as (
    select o.*
    from occurrences as o
    where o.kind in ('term', 'hidden_form', 'may_contain')
      and not exists (
          select 1 from occurrences as x
          where x.kind = 'exception' and x.text_id = o.text_id and x.rule_key = o.rule_key
            and x.first_word <= o.first_word and o.last_word <= x.last_word)
)

select
    t.dish_id,
    t.origin,
    t.grammar_part,
    t.position,
    t.ingredient,
    t.is_optional,
    h.rule_key,
    case when bool_or(h.kind in ('term', 'hidden_form')) then 'definite' else 'may_contain' end as match_class,
    array_agg(distinct h.term order by h.term) as matched_terms
from hits as h
join texts as t using (text_id)
group by t.text_id, t.dish_id, t.origin, t.grammar_part, t.position, t.ingredient, t.is_optional, h.rule_key
