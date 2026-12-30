-- AC-07-09 (Q11) [safety]: until fish and shellfish are relabelled separately, the fish rule is the legacy fish
-- status (which covered fish AND shellfish), so a fish-allergic user also does not see shellfish dishes. The status
-- is the legacy label unchanged, except that a legacy `unknown` becomes `not_compatible` (source `ingredients`) where
-- a required ingredient is fish evidence (AC-11-87, #391; never toward compatible, the newer criterion), and a legacy
-- `omit_on_request` becomes `not_compatible` the same way (AC-11-94, #399), and a legacy `unknown` of a switched
-- relabel-era dish may take a gated Claude label (source `claude_label`, #431, AC-11-107), whose fish definition keeps
-- the legacy meaning (no fish and no shellfish) and whose `compatible` needs a final shellfish `compatible`
-- (assert_claude_label_prerequisites).
select d.dish_id, d.status, l.status as legacy_fish_status, d.source
from {{ ref('int_dietary_derived') }} as d
join {{ ref('stg_catalog__dietary') }} as l using (dish_id, rule)
where d.rule = 'fish_free'
  and (l.source_column <> 'fish_status'
       or not ((d.status = l.status and d.source = 'label')
               or (l.status in ('unknown', 'omit_on_request') and d.status = 'not_compatible'
                   and d.source = 'ingredients')
               or (l.status = 'unknown' and d.status in ('compatible', 'not_compatible')
                   and d.source = 'claude_label')))
