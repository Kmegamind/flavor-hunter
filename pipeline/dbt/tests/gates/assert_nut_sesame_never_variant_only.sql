{{ config(severity='error') }}
-- AC-11-09 [safety]: peanut, tree nut and sesame are never `variant_only` (no "version without" is trusted for
-- these allergens: the dish either contains them, may contain them, or does not).
select dish_id, rule, status
from {{ ref('dish_dietary') }}
where rule in ('peanut_free', 'tree_nut_free', 'sesame_free')
  and status::text = 'variant_only'
