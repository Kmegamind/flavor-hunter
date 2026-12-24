{{ config(severity='error') }}
-- AC-11-42 (#258): `carrier` is one of the 10 frozen values (incl. rice_cooked_dry and porridge).
select dish_id, carrier
from {{ ref('stg_relabel__dishes') }}
where carrier is not null
  and carrier::text not in (
      'broth', 'thick_sauce', 'light_sauce', 'dry_stirfry', 'rice_cooked_dry', 'dry_grill_roast', 'fried_dry',
      'cold_dressed', 'porridge', 'plain')
