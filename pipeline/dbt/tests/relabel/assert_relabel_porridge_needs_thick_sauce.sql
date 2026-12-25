{{ config(severity='error') }}
-- AC-11-42 (#258): carrier `porridge` needs sauce_thickness >= 0.5 (frozen field table).
select dish_id, sauce_thickness
from {{ ref('stg_relabel__dishes') }}
where carrier::text = 'porridge' and sauce_thickness::numeric < 0.5
