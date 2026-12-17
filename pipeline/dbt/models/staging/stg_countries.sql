-- Country dimension: every ISO 3166 alpha-2 code used by any source.
-- Display names follow Olympic usage (e.g. "Chinese Taipei", "Hong Kong, China").
select
    iso2            as country_code,
    display_name,
    n_catalog       as n_catalog_dishes,
    n_worldcuisines as n_wc_dishes,
    n_wikidata      as n_wd_items
from {{ source('raw', 'countries') }}
