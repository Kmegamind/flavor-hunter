-- One row per ISO 3166 alpha-2 code used by any source, with the place overrides seed joined in.
-- raw.countries holds the codes and the name the Python pipeline staged (countries.display_name, which reads the
-- same overrides file); the seed adds search aliases and says which names are overrides.
select
    c.iso2,
    c.display_name        as staged_display_name,
    o.display_name        as override_display_name,
    coalesce(string_to_array(nullif(o.alt_names, ''), ';'), '{}'::text[]) as alt_names,
    coalesce(o.flag = 'none', false) as no_flag,
    c.n_catalog           as n_catalog_dishes,
    c.n_worldcuisines     as n_wc_dishes,
    c.n_wikidata          as n_wd_items
from {{ source('raw', 'countries') }} c
left join {{ ref('place_overrides') }} o on o.iso2 = c.iso2
