{{ config(severity='warn') }}
-- AC-11-51 (#258): delivered catalog dishes whose relabelled version name (the delivered variant_label and the
-- <variant> part of the id) names an ingredient lexicon term that is absent from the dish's catalog composition.
-- Warn only: it never stops the dbt build; the owner reviews the list before the live load. Select only.
-- Output: one row per listed dish and term: dish_id, label (the delivered variant_label, null when empty or blank),
-- matched_term (the normalised lexicon term).
-- Terms: raw.ingredient_lexicon (data/seed/ingredient_lexicon.json, AC-11-17), every rule's terms, hidden forms and
-- may-contain terms, the skip synonyms and the numbing terms, matched like int_dietary_ingredient_hits (the
-- lexicon_norm macro, whole words, a plural ending on the last word; a rule term lying inside one of the same rule's
-- exceptions does not count, where that exception occurrence lies within one list item, AC-11-105, #412).
-- Composition: dish_ingredients (built from the catalog flavour_grammar), matched the same way. Terms are compared
-- strictly: a label naming `prawn` on a dish whose composition says only `shrimp` is listed (coordinator default
-- 2026-12-24, the owner reviews the list). The relabel grammar is display only and never read here (AC-11-43).
-- relabel_pending dishes are skipped: their labels are checked when #264 derives their composition (522ab2c).
with delivered as (
    select r.dish_id, {{ blank_to_null('r.variant_label') }} as label
    from {{ ref('stg_relabel__dishes') }} as r
    join {{ ref('dim_dish') }} as d on d.dish_id = r.dish_id
    where d.source = 'catalog'
),

texts as (
    select row_number() over () as text_id, *
    from (
        select dish_id, 'name' as side, label as txt from delivered where label is not null
        union all
        select dish_id, 'name', split_part(dish_id, '/', 2) from delivered
        union all
        select i.dish_id, 'composition', i.ingredient
        from {{ ref('dish_ingredients') }} as i
        where i.dish_id in (select dish_id from delivered)
    ) as t
),

words as (
    select t.text_id, x.w, {{ list_item_ids('t.txt', 'x.w') }} as iw
    from texts as t
    cross join lateral (select string_to_array({{ lexicon_norm('t.txt') }}, ' ') as w) as x
),

lexicon as (
    select kind, key as rule_key, term,
           term ~ '[^aeiou]y$' as is_y_plural,
           array_length(string_to_array(term, ' '), 1) as n_words
    from {{ source('raw', 'ingredient_lexicon') }}
),

-- every run of n consecutive words (1 <= n <= longest term), as [first, last] word positions
ngrams as (
    select w.text_id, s.first_word, s.first_word + n.n - 1 as last_word,
           array_to_string(w.w[s.first_word:s.first_word + n.n - 2], ' ') as head,  -- words before the last
           w.w[s.first_word + n.n - 1] as last,
           w.iw[s.first_word] = w.iw[s.first_word + n.n - 1] as one_item  -- its words lie in one list item
    from words as w
    cross join generate_series(1, (select max(n_words) from lexicon)) as n (n)
    cross join lateral generate_series(1, coalesce(array_length(w.w, 1), 0) - n.n + 1) as s (first_word)
    where w.w[1] <> ''
),

-- what the run would be without a plural ending on its last word
forms as (
    select text_id, first_word, last_word, one_item, head, last as base, '' as ending from ngrams
    union all
    select text_id, first_word, last_word, one_item, head, left(last, -1), 's' from ngrams
    where last like '_%s'
    union all
    select text_id, first_word, last_word, one_item, head, left(last, -2), 'es' from ngrams
    where last like '_%es'
    union all
    select text_id, first_word, last_word, one_item, head, left(last, -3) || 'y', 'ies' from ngrams
    where last like '_%ies'
),

occurrences as (
    select distinct f.text_id, f.first_word, f.last_word, f.one_item, l.kind, l.rule_key, l.term
    from forms as f
    join lexicon as l
      on l.term = case when f.head = '' then f.base else f.head || ' ' || f.base end
     and (f.ending = '' or (l.is_y_plural and f.ending = 'ies')
          or (not l.is_y_plural and f.ending in ('s', 'es')))
),

hits as (
    select distinct t.dish_id, t.side, o.term
    from occurrences as o
    join texts as t using (text_id)
    where o.kind <> 'exception'
      and not exists (
          select 1 from occurrences as x
          where x.kind = 'exception' and x.one_item and x.text_id = o.text_id and x.rule_key = o.rule_key
            and x.first_word <= o.first_word and o.last_word <= x.last_word)
)

select distinct h.dish_id, d.label, h.term as matched_term
from hits as h
join delivered as d using (dish_id)
where h.side = 'name'
  and not exists (
      select 1 from hits as c
      where c.side = 'composition' and c.dish_id = h.dish_id and c.term = h.term)
