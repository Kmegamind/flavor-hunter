{{ config(severity='warn') }}
-- AC-11-53 (#284; added 2026-12-25, coordinator default): concepts with a catalog row whose delivered
-- is_common_version row is relabel_pending (4 live on 2026-12-25: AM-US-024, SA-IN-014, SEU-IB-001, SEU-IT-016).
-- Warn only: the app shows the concept's catalog `/ref` row (shown_common_version) until #264 reviews the pending
-- row; when #264 makes it a catalog row, the next build moves the shown version to it and the concept leaves this
-- list. A concept with only relabel_pending rows has nothing to show yet and is not listed (AC-11-49).
-- Output: one row per listed concept: concept_id, the delivered common dish_id, and the shown dish_id (null when
-- there is none; the error check assert_dim_dish_one_catalog_common_version_per_concept then fails).
select
    d.concept_id,
    d.dish_id as delivered_common_dish_id,
    (select s.dish_id from {{ ref('dim_dish') }} as s
      where s.concept_id = d.concept_id and s.shown_common_version
      order by s.dish_id limit 1) as shown_dish_id
from {{ ref('dim_dish') }} as d
where d.is_common_version
  and d.source = 'relabel_pending'
  and exists (select 1 from {{ ref('dim_dish') }} as c where c.concept_id = d.concept_id and c.source = 'catalog')
