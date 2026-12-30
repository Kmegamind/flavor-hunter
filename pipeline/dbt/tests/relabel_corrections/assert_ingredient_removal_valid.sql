{{ config(severity='error') }}
-- AC-11-112 (#428) [safety]: every row of the seed relabel_ingredient_removals
-- (data/seed/dietary/relabel_ingredient_removals.csv) only leaves words out of one delivered grammar item. One row per
-- problem, on lexicon_norm words (AC-11-51):
--   (1) `remove` is blank or does not occur in `item`;
--   (2) the words of `corrected_item` are not the words of `item` with one contiguous run left out that holds exactly
--       one occurrence of `remove` and otherwise only the separator words and, or, with, plus (AC-11-103);
--   (3) `remove` still occurs in `corrected_item`;
--   (4) the dish id is a row of the current relabel (stg_relabel__dishes, after AC-11-60) and no item of `tier` in its
--       delivered grammar (delivered_flavour_grammar, before the removals) has an `ingredient` exactly equal to `item`.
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
)

select dish_id, tier, item, problem
from problems
