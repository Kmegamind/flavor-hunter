-- Cold-start taste prior per cuisine region x meal group x flavour dimension (AC-11-19).
-- mean and SD over the region's dishes in the group; a region with fewer than 10 dishes borrows its parent
-- region's values (area prefix of the dish id), and if the parent also has fewer than 10, the values over all
-- catalog dishes in the group. Counts are reported for both the region and the level actually used.
{%- set min_dishes = 10 -%}
{%- set dims = ['sweet', 'salty', 'sour_citrus', 'sour_ferment', 'umami', 'richness', 'chili_heat',
                'warm_earthy_spice', 'herbaceous_green', 'allium_pungent', 'hardness', 'elasticity',
                'fracturability', 'adhesiveness_viscosity', 'serving_temp', 'funky_ferment', 'bitter'] %}
with long as (
    -- one row per dish and dimension, mains and snacks/small plates only
    select d.region, split_part(d.dish_id, '-', 1) as parent_region,
           case when d.meal_role = 'main' then 'main' else 'snack_small_plate' end as meal_group,
           v.dimension, v.value
    from {{ ref('stg_catalog__dishes') }} d
    cross join lateral (values
        {%- for dim in dims %}
        ('{{ dim }}', d.{{ dim }}){{ ',' if not loop.last }}
        {%- endfor %}
    ) as v(dimension, value)
    where d.meal_role in ('main', 'snack', 'small plate') and v.value is not null
),
regions as (
    -- every catalog region, also those with no dish in a group (they borrow)
    select distinct region, split_part(dish_id, '-', 1) as parent_region
    from {{ ref('stg_catalog__dishes') }}
),
grid as (
    select r.region, r.parent_region, g.meal_group, dm.dimension
    from regions r
    cross join (values ('main'), ('snack_small_plate')) as g(meal_group)
    cross join (select distinct dimension from long) as dm
),
by_region as (
    select region, meal_group, dimension, count(*) as n, avg(value) as mean, stddev_samp(value) as sd
    from long group by 1, 2, 3
),
by_parent as (
    select parent_region, meal_group, dimension, count(*) as n, avg(value) as mean, stddev_samp(value) as sd
    from long group by 1, 2, 3
),
by_global as (
    select meal_group, dimension, count(*) as n, avg(value) as mean, stddev_samp(value) as sd
    from long group by 1, 2
),
picked as (
    select
        g.region, g.parent_region, g.meal_group, g.dimension,
        coalesce(r.n, 0) as n_region_dishes,
        case when coalesce(r.n, 0) >= {{ min_dishes }} then 'region'
             when coalesce(p.n, 0) >= {{ min_dishes }} then 'parent'
             else 'global' end as prior_level,
        r.n as r_n, r.mean as r_mean, r.sd as r_sd,
        p.n as p_n, p.mean as p_mean, p.sd as p_sd,
        gl.n as g_n, gl.mean as g_mean, gl.sd as g_sd
    from grid g
    left join by_region r using (region, meal_group, dimension)
    left join by_parent p using (parent_region, meal_group, dimension)
    left join by_global gl using (meal_group, dimension)
)
select
    region,
    parent_region,
    meal_group,
    dimension,
    n_region_dishes,
    prior_level,
    case prior_level when 'region' then r_n when 'parent' then p_n else coalesce(g_n, 0) end as n_prior_dishes,
    round((case prior_level when 'region' then r_mean when 'parent' then p_mean else g_mean end)::numeric, 4)::float8
        as prior_mean,
    round((case prior_level when 'region' then r_sd when 'parent' then p_sd else g_sd end)::numeric, 4)::float8
        as prior_sd
from picked
