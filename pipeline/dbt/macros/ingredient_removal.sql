{#- AC-11-112 (#428) [safety]: checks (1) to (3), (5) and (6) of a row of the seed relabel_ingredient_removals
    (lexicon_norm words, AC-11-51). Returns null for a row that only cuts one run out of `item`, else the first problem:
    (1) `remove` does not occur in `item` (or is blank);
    (3) `remove` still occurs in `corrected_item`;
    (2) the words of `corrected_item` are not the words of `item` with exactly one contiguous run left out, where the
        run holds one occurrence of `remove` and otherwise only the separator words and, or, with, plus (AC-11-103).
    Read by stg_relabel__dishes (the error test assert_ingredient_removal_valid is written independently), which applies only rows this
    returns null for (the stricter direction: an invalid row leaves the delivered text). Check (4), the exact item in
    that tier of the delivered grammar, is in the test; staging replaces only exact matches. Postgres 15 compatible.
    #435, the raw-text checks on the original text (code points compared exactly, no normalisation):
    (5) no split of `item` as A + R + B with `corrected_item` = A + B, R not empty, where (a) R cuts no token, (b) A + B
        joins no tokens, (c) the words of R are `remove`, alone or with one separator word directly before or after
        it, and (d) every token of R gives a word (a token: a maximal run of non-gap characters; a gap character: a
        separator character of AC-11-103 (macro list_separator_class), the space or the tab);
    (6) splits exist, but in none of them does every pair of words outside R share a list item of `corrected_item`
        exactly when it shares one of `item` (macro list_item_ids; a split whose words do not line up fails closed).
    The splits are enumerated by the cut position i: A = the first i characters of `corrected_item`, R = the next
    len(item) - len(corrected_item) characters of `item`, B = the rest of `corrected_item`. -#}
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
     when rm_rt.n_splits = 0 then '(5) corrected_item is not item with one run removed'
     when rm_rt.n_keeps = 0 then '(6) removal merges or splits list items'
 end
 from (
     select coalesce(string_to_array({{ lexicon_norm(item) }}, ' '), '{}'::text[]) as iw,
            coalesce(string_to_array({{ lexicon_norm(corrected) }}, ' '), '{}'::text[]) as cw,
            coalesce(string_to_array({{ lexicon_norm(remove) }}, ' '), '{}'::text[]) as rw,
            ({{ item }})::text as it,
            ({{ corrected }})::text as ct
 ) as w
 cross join lateral (
     select {{ list_item_ids('w.it', 'w.iw') }} as ii,
            {{ list_item_ids('w.ct', 'w.cw') }} as ic
 ) as rm_li
 cross join lateral (
     select count(*) as n_splits, count(*) filter (where rm_s.keeps) as n_keeps
     from (
         select (
             -- the words line up: item = A R B and corrected_item = A B, word for word (else fail closed)
             rm_p.wa || rm_p.wr || rm_p.wb = w.iw
             and rm_p.wa || rm_p.wb = w.cw
             and cardinality(rm_li.ii) = cardinality(w.iw)
             and cardinality(rm_li.ic) = cardinality(w.cw)
             -- every pair of words outside R: same list item in item exactly when same list item in corrected_item
             and not exists (
                 select 1
                 from generate_series(1, cardinality(rm_p.wa) + cardinality(rm_p.wb)) as rm_k1 (k)
                 cross join generate_series(1, cardinality(rm_p.wa) + cardinality(rm_p.wb)) as rm_k2 (k)
                 where rm_k1.k < rm_k2.k
                   and (rm_li.ii[case when rm_k1.k <= cardinality(rm_p.wa) then rm_k1.k
                                      else rm_k1.k + cardinality(rm_p.wr) end]
                        = rm_li.ii[case when rm_k2.k <= cardinality(rm_p.wa) then rm_k2.k
                                        else rm_k2.k + cardinality(rm_p.wr) end])
                       is distinct from (rm_li.ic[rm_k1.k] = rm_li.ic[rm_k2.k])
             )
         ) as keeps
         from generate_series(0, char_length(w.ct)) as rm_i (i)
         cross join lateral (
             select left(w.it, rm_i.i) as a,
                    substr(w.it, rm_i.i + 1, char_length(w.it) - char_length(w.ct)) as r,
                    substr(w.ct, rm_i.i + 1) as b
         ) as rm_t
         cross join lateral (
             select {{ removal_raw_words('rm_t.a') }} as wa,
                    {{ removal_raw_words('rm_t.r') }} as wr,
                    {{ removal_raw_words('rm_t.b') }} as wb
         ) as rm_p
         where char_length(w.it) > char_length(w.ct)
           -- A + R + B = item and A + B = corrected_item, code point for code point
           and rm_t.a collate "C" = left(w.ct, rm_i.i) collate "C"
           and substr(w.it, rm_i.i + 1 + char_length(w.it) - char_length(w.ct)) collate "C" = rm_t.b collate "C"
           -- (a) R cuts no token
           and (rm_t.a = '' or {{ removal_gap_char('right(rm_t.a, 1)') }} or {{ removal_gap_char('left(rm_t.r, 1)') }})
           and (rm_t.b = '' or {{ removal_gap_char('right(rm_t.r, 1)') }} or {{ removal_gap_char('left(rm_t.b, 1)') }})
           -- (b) A + B joins no tokens
           and (rm_t.a = '' or rm_t.b = ''
                or {{ removal_gap_char('right(rm_t.a, 1)') }} or {{ removal_gap_char('left(rm_t.b, 1)') }})
           -- (c) the words of R: remove, alone or with one separator word directly before or after it
           and (rm_p.wr = w.rw
                or (rm_p.wr[1] in ('and', 'or', 'with', 'plus')
                    and rm_p.wr[2:cardinality(rm_p.wr)] = w.rw)
                or (rm_p.wr[cardinality(rm_p.wr)] in ('and', 'or', 'with', 'plus')
                    and rm_p.wr[1:cardinality(rm_p.wr) - 1] = w.rw))
           -- (d) every token of R gives at least one word
           and not exists (
               select 1
               from regexp_split_to_table(rm_t.r, {{ list_separator_class() }} || '|[ \u0009]') as rm_tok (tok)
               where rm_tok.tok <> '' and {{ lexicon_norm('rm_tok.tok') }} = ''
           )
     ) as rm_s
 ) as rm_rt)
{%- endmacro %}

{#- The lexicon_norm words of a text, an empty array for a text without one. -#}
{% macro removal_raw_words(expr) -%}
coalesce(string_to_array({{ lexicon_norm(expr) }}, ' '), '{}'::text[])
{%- endmacro %}

{#- AC-11-112 Raw text (#435): `ch` (one character, or empty) is a gap character: a separator character of AC-11-103
    List items 1, the space U+0020 or the tab U+0009. Empty is not a gap character. -#}
{% macro removal_gap_char(ch) -%}
({{ ch }} ~ {{ list_separator_class() }} or {{ ch }} in (' ', E'\t'))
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
