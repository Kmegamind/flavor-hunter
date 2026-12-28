{{ config(severity='warn') }}
-- #355 (AC-11-60, coordinator 2026-12-28): a relabel correction merges a dish id away (`merged_into`) and staging
-- drops that id's popularity row (stg_popularity__retired). Warn only: list each surviving id (`merged_into`) that
-- has no popularity row of its own, so the next popularity delivery can give it one (until then it shows the
-- no-data default). Only surviving ids in dim_dish, and only when popularity is loaded at all, so fixture builds
-- without popularity stay quiet. Its name must not start with assert_relabel_correction (those are error severity).
select k.dish_id as retired_id, k.merged_into as surviving_id
from {{ source('raw_seed', 'relabel_corrections') }} as k
join {{ ref('dim_dish') }} as d on d.dish_id = k.merged_into
where k.merged_into is not null
  and exists (select 1 from {{ ref('stg_popularity__dishes') }})
  and not exists (select 1 from {{ ref('stg_popularity__dishes') }} as p where p.dish_id = k.merged_into)
