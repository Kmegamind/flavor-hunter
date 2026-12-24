{{ config(severity='error') }}
-- AC-11-42 (#258): pattern funky_savoury needs funky_ferment >= 0.5 (frozen field table).
select dish_id, funky_ferment
from {{ ref('stg_relabel__dishes') }}
where pattern::text = 'funky_savoury' and funky_ferment::numeric < 0.5
