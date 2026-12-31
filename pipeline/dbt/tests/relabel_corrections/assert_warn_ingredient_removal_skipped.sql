{{ config(severity='warn') }}
-- AC-11-112 (#428, open question Q1, confirmed 2026-12-30): a row of the seed relabel_ingredient_removals whose dish id
-- the current relabel does not have (stg_relabel__dishes, after AC-11-60: fixtures, an older delivery, a merged-away
-- row) is skipped (it changes nothing) and listed here; it never fails the build. The live dry run and post-check
-- require 0 rows. Select only.
select x.dish_id, x.tier, x.item
from {{ ref('relabel_ingredient_removals') }} as x
where not exists (
    select 1 from {{ ref('stg_relabel__dishes') }} as r where r.dish_id = x.dish_id
)
