{#- AC-11-112 (#428) [safety]: checks (1) to (3) of a row of the seed relabel_ingredient_removals, on lexicon_norm
    words (AC-11-51). Returns null for a row that only leaves words out, else the first problem:
    (1) `remove` does not occur in `item` (or is blank);
    (3) `remove` still occurs in `corrected_item`;
    (2) the words of `corrected_item` are not the words of `item` with exactly one contiguous run left out, where the
        run holds one occurrence of `remove` and otherwise only the separator words and, or, with, plus (AC-11-103).
    Read by the error test assert_ingredient_removal_valid and by stg_relabel__dishes, which applies only rows this
    returns null for (the stricter direction: an invalid row leaves the delivered text). Check (4), the exact item in
    that tier of the delivered grammar, is in the test; staging replaces only exact matches. Postgres 15 compatible. -#}
{% macro ingredient_removal_problem(item, remove, corrected) -%}
(select case
     when cardinality(w.rw) = 0 or not ({{ removal_words_contain('w.iw', 'w.rw') }}) then '(1) remove not in item'
     when {{ removal_words_contain('w.cw', 'w.rw') }} then '(3) remove still in corrected_item'
     when not exists (
         select 1
         from generate_series(0, cardinality(w.cw)) as i
         cross join lateral (select w.iw[i + 1:i + cardinality(w.iw) - cardinality(w.cw)] as run) as r
         cross join lateral generate_series(1, cardinality(r.run) - cardinality(w.rw) + 1) as j
         where cardinality(w.iw) > cardinality(w.cw)
           and w.iw[1:i] = w.cw[1:i]
           and w.iw[i + cardinality(w.iw) - cardinality(w.cw) + 1:cardinality(w.iw)] = w.cw[i + 1:cardinality(w.cw)]
           and r.run[j:j + cardinality(w.rw) - 1] = w.rw
           and not exists (
               select 1
               from unnest(r.run[1:j - 1] || r.run[j + cardinality(w.rw):cardinality(r.run)]) as s (word)
               where s.word not in ('and', 'or', 'with', 'plus')
           )
     ) then '(2) corrected_item is not item with one run of remove and separator words left out'
 end
 from (
     select coalesce(string_to_array({{ lexicon_norm(item) }}, ' '), '{}'::text[]) as iw,
            coalesce(string_to_array({{ lexicon_norm(corrected) }}, ' '), '{}'::text[]) as cw,
            coalesce(string_to_array({{ lexicon_norm(remove) }}, ' '), '{}'::text[]) as rw
 ) as w)
{%- endmacro %}

{#- The word array `needle` (non-empty) occurs as a contiguous run in the word array `hay`. -#}
{% macro removal_words_contain(hay, needle) -%}
exists (
    select 1
    from generate_series(1, cardinality({{ hay }}) - cardinality({{ needle }}) + 1) as g
    where cardinality({{ needle }}) > 0
      and {{ hay }}[g:g + cardinality({{ needle }}) - 1] = {{ needle }}
)
{%- endmacro %}
