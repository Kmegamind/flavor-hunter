{{ config(severity='error') }}
-- AC-11-56 (#264; scope: coordinator default 2026-12-26), CLAUDE.md spec rule 4: no `source = catalog` dish that was
-- relabel_pending (a row new after the relabel load, switched by the spot-check gate) or that the country-code side
-- file lists has a null (or blank) country_code, unless its country_source is `shared`. Older catalog dishes without
-- a country (7 live, the fixture's T-6/ref) are out of scope and stay a known issue. Select only.
select d.dish_id, d.country_code, d.country_source
from {{ ref('dim_dish') }} as d
where d.source = 'catalog'
  and (d.catalog_source = 'flavor_hunter_relabel'
       or d.dish_id in (select s.dish_id from {{ source('raw_country_codes', 'relabel_country_codes') }} as s))
  and nullif(trim(d.country_code), '') is null
  and d.country_source is distinct from 'shared'
