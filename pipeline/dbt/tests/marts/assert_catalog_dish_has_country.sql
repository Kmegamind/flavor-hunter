{{ config(severity='error') }}
-- AC-11-56 (#264), CLAUDE.md spec rule 4: no `source = catalog` dish in the published catalog has a null (or blank)
-- country_code unless its country_source is `shared` (the research side file's shared dishes). Select only.
select dish_id, country_code, country_source
from {{ ref('dim_dish') }}
where source = 'catalog'
  and nullif(trim(country_code), '') is null
  and country_source is distinct from 'shared'
