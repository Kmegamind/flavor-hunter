{{ config(severity='error') }}
-- AC-11-42 (#258): crisp_strength is tied to the element (rubric block rule C4): crisp_element `none` exactly when
-- crisp_strength is 0.
select dish_id, crisp_element::text as crisp_element, crisp_strength
from {{ ref('stg_relabel__dishes') }}
where (crisp_element::text = 'none') <> (crisp_strength::numeric = 0)
