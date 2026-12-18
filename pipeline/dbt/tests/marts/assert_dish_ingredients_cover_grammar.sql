-- dish_ingredients holds every flavour-grammar item: the grammar has only the tiers base, body and accent (each an
-- array), and each dish and tier has as many rows as grammar items. A tier the mart does not know would otherwise
-- be dropped silently, and with it an ingredient the dietary and skip-term checks need.
with grammar as (
    select d.dish_id, p.key as tier,
           case when jsonb_typeof(p.value) = 'array' then jsonb_array_length(p.value) else -1 end as n_items
    from {{ ref('stg_catalog__dishes') }} as d
    cross join lateral jsonb_each(
        case when jsonb_typeof(d.flavour_grammar) = 'object' then d.flavour_grammar else '{}'::jsonb end) as p
),

mart as (
    select dish_id, tier, count(*) as n_rows from {{ ref('dish_ingredients') }} group by dish_id, tier
)

select coalesce(g.dish_id, m.dish_id) as dish_id, coalesce(g.tier, m.tier) as tier, g.n_items, m.n_rows
from grammar as g
full outer join mart as m on m.dish_id = g.dish_id and m.tier = g.tier
where g.tier not in ('base', 'body', 'accent')
   or coalesce(g.n_items, 0) <> coalesce(m.n_rows, 0)
