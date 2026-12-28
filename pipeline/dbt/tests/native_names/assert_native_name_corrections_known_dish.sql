{{ config(severity='warn', meta={'dagster': {'ref': {'name': 'stg_catalog__dishes'}}}) }}
-- meta.dagster.ref: Dagster shows this multi-model test as an asset check on that model (test_dagster_defs.py).
-- AC-11-63 (#365): a native-name correction whose dish_id is not a catalog dish is skipped (it writes nothing); this
-- warn-only test lists it and never stops the build. Counted in dq_summary (native_names, corrections:skipped).
select c.dish_id, c.native_name, c.lang, c.issue
from {{ source('raw_match', 'native_name_corrections') }} as c
where not exists (select 1 from {{ ref('stg_catalog__dishes') }} as d where d.dish_id = c.dish_id)
