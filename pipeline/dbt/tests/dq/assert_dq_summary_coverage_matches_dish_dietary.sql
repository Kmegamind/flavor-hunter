-- [safety] AC-11-12 (#26): dq_summary reports, for every rule and every meal role, the count and share of each of
-- the 5 statuses exactly as dish_dietary holds them, and highlights the `unknown` share for mains (and nothing
-- else). Fails with one row per rule x meal role x status that is missing, extra or wrong.
with roles as (
    select meal_role, count(*) as n_total from {{ ref('dim_dish') }} group by meal_role
),

counts as (
    select dd.rule, d.meal_role, dd.status::text as status, count(*) as n
    from {{ ref('dish_dietary') }} as dd
    join {{ ref('dim_dish') }} as d using (dish_id)
    group by dd.rule, d.meal_role, dd.status
),

expected as (
    select r.rule, t.meal_role, s.status, t.n_total, coalesce(c.n, 0) as n
    from (select distinct rule from {{ ref('dish_dietary') }}) as r
    cross join roles as t
    cross join (values ('not_compatible'), ('variant_only'), ('unknown'), ('omit_on_request'), ('compatible'))
        as s (status)
    left join counts as c on c.rule = r.rule and c.meal_role = t.meal_role and c.status = s.status
),

actual as (
    select rule, meal_role, status, n, n_total, share, is_highlight
    from {{ ref('dq_summary') }}
    where section = 'dietary_coverage'
)

select
    coalesce(e.rule, a.rule)           as rule,
    coalesce(e.meal_role, a.meal_role) as meal_role,
    coalesce(e.status, a.status)       as status,
    e.n                                as expected_n,
    a.n                                as reported_n,
    e.n_total                          as expected_total,
    a.n_total                          as reported_total,
    a.share,
    a.is_highlight
from expected as e
full join actual as a on a.rule = e.rule and a.meal_role = e.meal_role and a.status = e.status
where e.rule is null
   or a.rule is null
   or a.n <> e.n
   or a.n_total <> e.n_total
   or abs(a.share - e.n::float8 / e.n_total) > 1e-12
   or a.is_highlight <> (e.status = 'unknown' and e.meal_role = 'main')
