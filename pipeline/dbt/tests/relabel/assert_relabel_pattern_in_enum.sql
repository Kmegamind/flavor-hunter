{{ config(severity='error') }}
-- AC-11-42 (#258): `pattern` is one of the 14 frozen values (rubric v2.3 + v2.4, incl. funky_savoury and
-- sour_savoury). Bitter-led dishes have no pattern of their own (they are found by bitter >= BITTER_LED_MIN).
select dish_id, pattern
from {{ ref('stg_relabel__dishes') }}
where pattern is not null
  and pattern::text not in (
      'sweet_salty', 'sweet_sour_vinegar', 'sweet_sour_fruit', 'sweet_sour_spicy', 'mala', 'sour_spicy',
      'sour_savoury', 'spicy_savoury', 'clean_savoury', 'rich_savoury', 'warm_spiced', 'herb_fresh',
      'funky_savoury', 'sweet')
