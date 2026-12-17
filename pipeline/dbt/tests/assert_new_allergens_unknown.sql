-- Shellfish, egg and soy were added in v1 (docs/decisions.md: 13 dietary rules) and are not labelled yet,
-- so every dish must be `unknown` for them (unknown = hidden for users with that rule).
-- A row here means a value appeared without the labelling step: fail until that step exists.
-- Remove or rewrite this test when shellfish/egg/soy labelling starts.
select dish_id, rule, status
from {{ ref('stg_catalog__dietary') }}
where rule in ('shellfish_free', 'egg_free', 'soy_free')
  and status <> 'unknown'
