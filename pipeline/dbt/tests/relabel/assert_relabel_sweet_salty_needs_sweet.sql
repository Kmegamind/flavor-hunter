{{ config(severity='error') }}
-- AC-11-42 (#258, rubric v2.4): pattern sweet_salty needs sweet >= 0.25 (frozen field table).
select dish_id, sweet
from {{ ref('stg_relabel__dishes') }}
where pattern::text = 'sweet_salty' and sweet::numeric < 0.25
