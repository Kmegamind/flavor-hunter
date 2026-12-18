{{ config(severity='error') }}
-- AC-11-09 [safety]: an `unknown` or `omit_on_request` status for one of the 9 allergens (US big 9: gluten,
-- dairy, peanut, tree nut, sesame, fish, shellfish, egg, soy) carries `hidden_ingredient_risks` text saying what
-- the risk is. Shellfish, egg and soy count once labelled: until labelling starts they are `unknown` for every
-- dish (decision 2026-12-17), so a row still unlabelled there (labelled_status `unknown`) is skipped; it is
-- hidden from users with that rule anyway. Vegetarian, vegan, pork-free and halal are not allergens.
select dish_id, rule, status, labelled_status, hidden_ingredient_risks
from {{ ref('dish_dietary') }}
where rule in ('gluten_free', 'dairy_free', 'peanut_free', 'tree_nut_free', 'sesame_free', 'fish_free',
               'shellfish_free', 'egg_free', 'soy_free')
  and status::text in ('unknown', 'omit_on_request')
  and coalesce(trim(hidden_ingredient_risks), '') = ''
  and not (rule in ('shellfish_free', 'egg_free', 'soy_free') and labelled_status::text = 'unknown')
