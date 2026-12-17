-- AC-11-18: every ISO code used anywhere (catalog, WorldCuisines, Wikidata) is a row of dim_place.
with used as (
    select 'catalog' as source, country_code as iso2
    from {{ ref('stg_catalog__dishes') }}
    where country_code is not null
    union
    select 'worldcuisines', unnest(country_codes) from {{ ref('stg_wc__dishes') }}
    union
    select 'wikidata', unnest(country_codes) from {{ ref('stg_wd__items') }}
)
select u.source, u.iso2
from used u
left join {{ ref('dim_place') }} p on p.iso2 = u.iso2
where p.iso2 is null
