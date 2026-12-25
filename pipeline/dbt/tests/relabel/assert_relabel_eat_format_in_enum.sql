{{ config(severity='error') }}
-- AC-11-42 (#258): `eat_format` is one of the 14 frozen values (incl. rice_roll).
select dish_id, eat_format
from {{ ref('stg_relabel__dishes') }}
where eat_format is not null
  and eat_format::text not in (
      'rice_plate', 'rice_cooked_in', 'noodle_soup', 'noodles_tossed', 'soup_stew_bowl', 'wrap_bread',
      'dumpling_bun', 'shared_pot', 'pancake', 'rice_roll', 'skewer_handheld', 'salad', 'plate', 'porridge')
