{{ config(meta={'dagster': {'ref': {'name': 'country_languages'}}}) }}
-- meta.dagster.ref: Dagster shows this multi-model test as an asset check on that model (test_dagster_defs.py).
-- AC-11-62 (#365): the native-name language rule needs a country_languages row for every catalog dish's country_code
-- and every region_countries code; without one the build stops. One row per missing code.
select distinct d.country_code, 'catalog dish country without a country_languages row' as problem
from {{ ref('stg_catalog__dishes') }} as d
where nullif(trim(d.country_code), '') is not null
  and not exists (select 1 from {{ ref('country_languages') }} as s where s.country_code = d.country_code)

union all
select distinct r.country_code, 'region_countries code without a country_languages row'
from {{ ref('region_countries') }} as r
where not exists (select 1 from {{ ref('country_languages') }} as s where s.country_code = r.country_code)
