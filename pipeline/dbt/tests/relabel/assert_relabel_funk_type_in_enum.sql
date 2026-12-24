{{ config(severity='error') }}
-- AC-11-42 (#258): `funk_type` is one of the 6 frozen values.
select dish_id, funk_type
from {{ ref('stg_relabel__dishes') }}
where funk_type is not null
  and funk_type::text not in (
      'none', 'fishy_fermented', 'pungent_stinky', 'cheesy_aged', 'pickled_sour', 'fermented_bean')
