{{ config(severity='error') }}
-- AC-11-42 (#258): `main_ingredient` is one of the 17 frozen values (incl. cheese_dairy, game, insect, varies).
select dish_id, main_ingredient
from {{ ref('stg_relabel__dishes') }}
where main_ingredient is not null
  and main_ingredient::text not in (
      'pork', 'beef', 'lamb_goat', 'poultry', 'fish', 'shellfish', 'mixed_seafood', 'game', 'insect', 'tofu_soy',
      'egg', 'vegetable', 'legume', 'grain_noodle', 'cheese_dairy', 'mixed', 'varies')
