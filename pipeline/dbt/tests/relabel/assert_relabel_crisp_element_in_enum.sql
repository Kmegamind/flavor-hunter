{{ config(severity='error') }}
-- AC-11-42 (#258): `crisp_element` is one of the 7 frozen values.
select dish_id, crisp_element
from {{ ref('stg_relabel__dishes') }}
where crisp_element is not null
  and crisp_element::text not in (
      'none', 'rice_crust', 'crisp_skin', 'fried_coating', 'pan_fried_base', 'crisp_flatbread', 'crunchy_topping')
