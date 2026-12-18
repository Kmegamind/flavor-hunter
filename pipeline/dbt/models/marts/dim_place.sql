-- The single places table (loaded by the app as `places`): one row per ISO alpha-2 code used anywhere.
-- display_name and flag_emoji are what every screen shows (AC-06-12); each code is one place (AC-06-13).
with catalog as (
    select country_code as iso2, region, meal_role
    from {{ ref('stg_catalog__dishes') }}
    where country_code is not null
),
region_rank as (
    -- the cuisine region most of the place's catalog dishes belong to; ties broken alphabetically
    select iso2, region,
           row_number() over (partition by iso2 order by count(*) desc, region) as rn
    from catalog
    group by iso2, region
),
counts as (
    select iso2, count(*) as n_catalog_dishes, count(*) filter (where meal_role = 'main') as n_catalog_mains
    from catalog
    group by iso2
)
select
    p.iso2,
    p.staged_display_name as display_name,
    case when p.override_display_name is not null then 'place_overrides' else 'iso_3166' end
        as display_name_source,
    -- regional indicator symbols: 'A' (65) -> U+1F1E6 (127462), so code point = ascii + 127397;
    -- null when the overrides file sets flag = none
    case when not p.no_flag then
        chr(ascii(substr(p.iso2, 1, 1)) + 127397) || chr(ascii(substr(p.iso2, 2, 1)) + 127397)
    end as flag_emoji,
    r.region as cuisine_region,
    p.alt_names,
    coalesce(c.n_catalog_dishes, 0) as n_catalog_dishes,
    coalesce(c.n_catalog_mains, 0)  as n_catalog_mains,
    p.n_wc_dishes,
    p.n_wd_items
from {{ ref('stg_places') }} p
left join region_rank r on r.iso2 = p.iso2 and r.rn = 1
left join counts c on c.iso2 = p.iso2
