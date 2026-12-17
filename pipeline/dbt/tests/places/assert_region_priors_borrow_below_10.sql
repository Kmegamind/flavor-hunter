-- AC-11-19 on the loaded catalog: a region uses its own values only with >= 10 dishes in the meal group;
-- otherwise its parent's (when the parent has >= 10), otherwise all dishes. Counts are recomputed here,
-- independently of the model.
with d as (
    select region, split_part(dish_id, '-', 1) as parent_region,
           case when meal_role = 'main' then 'main' else 'snack_small_plate' end as meal_group
    from {{ ref('stg_catalog__dishes') }}
    where meal_role in ('main', 'snack', 'small plate')
),
n_region as (select region, meal_group, count(*) as n from d group by 1, 2),
n_parent as (select parent_region, meal_group, count(*) as n from d group by 1, 2),
n_global as (select meal_group, count(*) as n from d group by 1),
expected as (
    select p.region, p.meal_group, p.dimension,
           case when coalesce(r.n, 0) >= 10 then 'region'
                when coalesce(pa.n, 0) >= 10 then 'parent'
                else 'global' end as level,
           case when coalesce(r.n, 0) >= 10 then r.n
                when coalesce(pa.n, 0) >= 10 then pa.n
                else coalesce(g.n, 0) end as n
    from {{ ref('region_priors') }} p
    left join n_region r on r.region = p.region and r.meal_group = p.meal_group
    left join n_parent pa on pa.parent_region = p.parent_region and pa.meal_group = p.meal_group
    left join n_global g on g.meal_group = p.meal_group
)
select p.region, p.meal_group, p.dimension, p.prior_level, e.level as expected_level,
       p.n_prior_dishes, e.n as expected_n
from {{ ref('region_priors') }} p
join expected e using (region, meal_group, dimension)
where p.prior_level <> e.level or p.n_prior_dishes <> e.n
