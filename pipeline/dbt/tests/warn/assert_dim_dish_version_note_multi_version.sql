{{ config(severity='warn') }}
-- AC-11-59: over the rows of concepts with more than one `source = catalog` row, version_note may not be null
-- (blank counts as null). relabel_pending rows never count, neither as a version nor as a failing row (AC-11-49).
-- Warn only: a missing note is not a safety problem, so this never blocks the build or publish.
-- One row per failing dish.
with multi_version as (
    select concept_id
    from {{ ref('dim_dish') }}
    where source = 'catalog'
    group by concept_id
    having count(*) > 1
)

select d.concept_id, d.dish_id
from {{ ref('dim_dish') }} as d
inner join multi_version as m on m.concept_id = d.concept_id
where d.source = 'catalog'
  and nullif(btrim(d.version_note), '') is null
