{{ config(severity='error') }}
{%- set gap_char -%}('^(?:' || {{ list_separator_class() }} || '|[ ' || chr(9) || '])$'){%- endset -%}
{%- set gap_any -%}('(?:' || {{ list_separator_class() }} || '|[ ' || chr(9) || '])'){%- endset %}
-- AC-11-112 (#428) [safety]: every row of the seed relabel_ingredient_removals
-- (data/seed/dietary/relabel_ingredient_removals.csv) only leaves words out of one delivered grammar item. One row per
-- problem, on lexicon_norm words (AC-11-51):
--   (1) `remove` is blank or does not occur in `item`;
--   (2) the words of `corrected_item` are not the words of `item` with one contiguous run left out that holds exactly
--       one occurrence of `remove` and otherwise only the separator words and, or, with, plus (AC-11-103);
--   (3) `remove` still occurs in `corrected_item`;
--   (4) the dish id is a row of the current relabel (stg_relabel__dishes, after AC-11-60) and no item of `tier` in its
--       delivered grammar (delivered_flavour_grammar, before the removals) has an `ingredient` exactly equal to `item`.
--   (5) (#435) `corrected_item` is not `item` with one run R removed (A + R + B = item, A + B = corrected_item code
--       point by code point) where R cuts no token, A + B joins no tokens, the words of R are `remove` with at most
--       one separator word directly before or after, and every token of R gives a word; a gap character is a
--       separator character of AC-11-103 (macro list_separator_class), the space or the tab;
--   (6) (#435) such splits exist but none keeps the list items (macro list_item_ids, AC-11-103): two words of `item`
--       outside R lie in one list item of `corrected_item` exactly when they lie in one list item of `item`.
-- Written independently of macro ingredient_removal_problem (which decides which rows staging applies), so a fault in
-- one is caught by the other. Check (2) here aligns the run in one fixed place (after the longest common prefix of
-- the two word lists), which is never looser than a search over every place. A row for a dish id the relabel does not
-- have is not checked for (4): assert_warn_ingredient_removal_skipped lists it. Select only; Postgres 15 compatible.
with removals as (
    select
        dish_id,
        tier,
        item,
        remove,
        corrected_item,
        coalesce(string_to_array(nullif({{ lexicon_norm('item') }}, ''), ' '), '{}'::text[]) as iw,
        coalesce(string_to_array(nullif({{ lexicon_norm('corrected_item') }}, ''), ' '), '{}'::text[]) as cw,
        coalesce(string_to_array(nullif({{ lexicon_norm('remove') }}, ''), ' '), '{}'::text[]) as rw
    from {{ ref('relabel_ingredient_removals') }}
),

-- p: the length of the longest common prefix of the item and corrected words; cut: how many words were left out
aligned as (
    select
        x.*,
        cardinality(x.iw) - cardinality(x.cw) as cut,
        (select min(g) - 1
         from generate_series(1, cardinality(x.cw) + 1) as g
         where g > cardinality(x.cw) or x.iw[g] is distinct from x.cw[g]) as p
    from removals as x
),

shaped as (
    select
        a.*,
        a.cut >= 1
        and a.iw[a.p + a.cut + 1:cardinality(a.iw)] = a.cw[a.p + 1:cardinality(a.cw)] as rest_equal,
        case when a.cut >= 1 then a.iw[a.p + 1:a.p + a.cut] else '{}'::text[] end as run
    from aligned as a
),

counted as (
    select
        s.*,
        -- whole-word occurrences of `remove` in the item, in the corrected item and in the left-out run
        (select count(*) from generate_series(1, cardinality(s.iw) - cardinality(s.rw) + 1) as g
         where cardinality(s.rw) > 0 and s.iw[g:g + cardinality(s.rw) - 1] = s.rw) as in_item,
        (select count(*) from generate_series(1, cardinality(s.cw) - cardinality(s.rw) + 1) as g
         where cardinality(s.rw) > 0 and s.cw[g:g + cardinality(s.rw) - 1] = s.rw) as in_corrected,
        (select min(g) from generate_series(1, cardinality(s.run) - cardinality(s.rw) + 1) as g
         where cardinality(s.rw) > 0 and s.run[g:g + cardinality(s.rw) - 1] = s.rw) as run_at,
        (select count(*) from generate_series(1, cardinality(s.run) - cardinality(s.rw) + 1) as g
         where cardinality(s.rw) > 0 and s.run[g:g + cardinality(s.rw) - 1] = s.rw) as in_run
    from shaped as s
),

problems as (
    select dish_id, tier, item, '(1) remove blank or not in item' as problem
    from counted where in_item = 0

    union all

    select dish_id, tier, item, '(3) remove still in corrected_item' as problem
    from counted where in_corrected > 0

    union all

    select c.dish_id, c.tier, c.item,
           '(2) corrected_item is not item with one run of remove and separator words left out' as problem
    from counted as c
    where not c.rest_equal
       or c.in_run <> 1
       or exists (
           select 1
           from unnest(c.run[1:c.run_at - 1] || c.run[c.run_at + cardinality(c.rw):cardinality(c.run)]) as w (word)
           where w.word not in ('and', 'or', 'with', 'plus')
       )

    union all

    select x.dish_id, x.tier, x.item, '(4) item not in that tier of the delivered grammar' as problem
    from {{ ref('relabel_ingredient_removals') }} as x
    join {{ ref('stg_relabel__dishes') }} as r on r.dish_id = x.dish_id
    where not exists (
        select 1
        from jsonb_array_elements(
            case when jsonb_typeof(r.delivered_flavour_grammar -> x.tier) = 'array'
                 then r.delivered_flavour_grammar -> x.tier else '[]'::jsonb end
        ) as e (value)
        where e.value ->> 'ingredient' = x.item
    )
),

-- (5) and (6), #435: the raw text, code point by code point, no normalisation. rid tells duplicate rows apart.
raw_rows as (
    select
        row_number() over () as rid,
        dish_id,
        tier,
        item,
        corrected_item,
        char_length(item) - char_length(corrected_item) as k,
        coalesce(string_to_array(nullif({{ lexicon_norm('remove') }}, ''), ' '), '{}'::text[]) as rw
    from {{ ref('relabel_ingredient_removals') }}
),

-- every split: A = the first i characters, R = the next k, B = the rest, with A + B exactly corrected_item
splits as (
    select
        x.*,
        left(x.item, s.i) as a,
        substr(x.item, s.i + 1, x.k) as r,
        substr(x.item, s.i + x.k + 1) as b
    from raw_rows as x
    cross join lateral generate_series(0, char_length(x.corrected_item)) as s (i)
    where x.k > 0
      and convert_to(left(x.item, s.i) || substr(x.item, s.i + x.k + 1), 'UTF8') = convert_to(x.corrected_item, 'UTF8')
),

checked as (
    select
        sp.*,
        -- (a) R cuts no token
        (sp.a = '' or right(sp.a, 1) ~ {{ gap_char }} or left(sp.r, 1) ~ {{ gap_char }})
        and (sp.b = '' or right(sp.r, 1) ~ {{ gap_char }} or left(sp.b, 1) ~ {{ gap_char }}) as cuts_no_token,
        -- (b) A + B joins no tokens
        (sp.a = '' or sp.b = '' or right(sp.a, 1) ~ {{ gap_char }} or left(sp.b, 1) ~ {{ gap_char }})
            as joins_no_token,
        coalesce(string_to_array(nullif({{ lexicon_norm('sp.r') }}, ''), ' '), '{}'::text[]) as wr
    from splits as sp
),

valid_splits as (
    select c.*
    from checked as c
    where c.cuts_no_token
      and c.joins_no_token
      and cardinality(c.rw) > 0
      -- (c) the words of R: `remove`, optionally with one separator word directly before or after
      and (c.wr = c.rw
           or exists (
               select 1
               from unnest(array['and', 'or', 'with', 'plus']) as j (w)
               where c.wr = array[j.w] || c.rw or c.wr = c.rw || array[j.w]
           ))
      -- (d) every token of R gives at least one word
      and not exists (
          select 1
          from regexp_split_to_table(regexp_replace(c.r, {{ gap_any }}, ' ', 'g'), ' ') as t (tok)
          where t.tok <> '' and {{ lexicon_norm('t.tok') }} = ''
      )
),

-- (6): a valid split keeps the list items; any word mismatch fails closed (the split does not keep them)
kept_splits as (
    select v.rid
    from valid_splits as v
    cross join lateral (
        select
            coalesce(string_to_array(nullif({{ lexicon_norm('v.a') }}, ''), ' '), '{}'::text[]) as wa,
            coalesce(string_to_array(nullif({{ lexicon_norm('v.b') }}, ''), ' '), '{}'::text[]) as wb,
            coalesce(string_to_array(nullif({{ lexicon_norm('v.item') }}, ''), ' '), '{}'::text[]) as wi,
            coalesce(string_to_array(nullif({{ lexicon_norm('v.corrected_item') }}, ''), ' '), '{}'::text[]) as wc,
            {{ list_item_ids('v.item') }} as li,
            {{ list_item_ids('v.corrected_item') }} as lc
    ) as w
    where w.wa || v.wr || w.wb = w.wi
      and w.wa || w.wb = w.wc
      and cardinality(w.li) = cardinality(w.wi)
      and cardinality(w.lc) = cardinality(w.wc)
      and not exists (
          select 1
          from generate_series(1, cardinality(w.wi)) as p
          cross join generate_series(1, cardinality(w.wi)) as q
          where p < q
            and (p <= cardinality(w.wa) or p > cardinality(w.wa) + cardinality(v.wr))
            and (q <= cardinality(w.wa) or q > cardinality(w.wa) + cardinality(v.wr))
            and (w.li[p] = w.li[q]) is distinct from (
                w.lc[case when p <= cardinality(w.wa) then p else p - cardinality(v.wr) end]
                = w.lc[case when q <= cardinality(w.wa) then q else q - cardinality(v.wr) end])
      )
),

raw_problems as (
    select x.dish_id, x.tier, x.item, '(5) corrected_item is not item with one run removed' as problem
    from raw_rows as x
    where not exists (select 1 from valid_splits as v where v.rid = x.rid)

    union all

    select x.dish_id, x.tier, x.item, '(6) removal merges or splits list items' as problem
    from raw_rows as x
    where exists (select 1 from valid_splits as v where v.rid = x.rid)
      and not exists (select 1 from kept_splits as v where v.rid = x.rid)
)

select dish_id, tier, item, problem
from problems

union all

select dish_id, tier, item, problem
from raw_problems
