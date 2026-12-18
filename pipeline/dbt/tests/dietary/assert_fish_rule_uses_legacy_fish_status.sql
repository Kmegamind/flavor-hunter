-- AC-07-09 (Q11) [safety]: until fish and shellfish are relabelled separately, the fish rule is the legacy fish
-- status (which covered fish AND shellfish), unchanged, so a fish-allergic user also does not see shellfish dishes.
select d.dish_id, d.status, l.status as legacy_fish_status, d.source
from {{ ref('int_dietary_derived') }} as d
join {{ ref('stg_catalog__dietary') }} as l using (dish_id, rule)
where d.rule = 'fish_free'
  and (d.status is distinct from l.status or d.source <> 'label' or l.source_column <> 'fish_status')
