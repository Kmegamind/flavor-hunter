{{ config(severity='error') }}
-- AC-11-42 (#258): the carrier is checked against the sauce scales (rubric v2.4 block rules C1-C3):
-- broth needs sauce_amount >= 0.85; thick_sauce needs sauce_thickness >= 0.5; a dry carrier (dry_stirfry,
-- rice_cooked_dry, dry_grill_roast, fried_dry) allows sauce_amount <= 0.35 only.
-- (porridge vs sauce_thickness is its own test: assert_relabel_porridge_needs_thick_sauce.)
select dish_id, carrier::text as carrier, sauce_amount, sauce_thickness
from {{ ref('stg_relabel__dishes') }}
where (carrier::text = 'broth' and sauce_amount::numeric < 0.85)
   or (carrier::text = 'thick_sauce' and sauce_thickness::numeric < 0.5)
   or (carrier::text in ('dry_stirfry', 'rice_cooked_dry', 'dry_grill_roast', 'fried_dry')
       and sauce_amount::numeric > 0.35)
