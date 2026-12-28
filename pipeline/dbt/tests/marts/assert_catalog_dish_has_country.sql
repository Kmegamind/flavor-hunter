{{ config(severity='error') }}
-- AC-11-56 (#264), widened by AC-11-61 (#306, coordinator default 2026-12-28), CLAUDE.md spec rule 4: no
-- `source = catalog` dish has a null (or blank) country_code unless its country_source is `shared`. This covers
-- every catalog dish: the older ones, the relabel rows switched by the spot-check gate and the side-file rows.
-- Select only.
select d.dish_id, d.country_code, d.country_source
from {{ ref('dim_dish') }} as d
where d.source = 'catalog'
  and nullif(trim(d.country_code), '') is null
  and d.country_source is distinct from 'shared'
