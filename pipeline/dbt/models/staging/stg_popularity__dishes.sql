-- Popularity and the China home tier, pop-v1 (#259), one row per dish id as loaded by
-- `flavor-pipeline load-popularity` (raw.dish_popularity; AC-11-42). Columns as loaded, typed; nothing is
-- computed here. No generic tests: the error-severity gates are tests/popularity/ (range, enums, paired nulls,
-- one row per known dish), so a broken row is reported by name. dim_dish places the values on the catalog
-- (no data -> 0.05 / none, version rows inherit their concept, home fields for dishes of China only).
-- #355 (AC-11-60): a row whose dish id a relabel correction retires (`merged_into` set, and the id is no longer in
-- stg_catalog__dishes) is dropped here, so a known retirement never fails the "known dish" gate;
-- stg_popularity__retired lists the dropped rows. Any other dish id the catalog lacks still reaches the gate and fails.
select
    p.dish_id,
    p.pop_global,
    p.pop_source,
    p.pop_home_cn,
    p.pop_home_cn_source,
    p.china_tier,
    p.version,
    p.computed_at,
    p._loaded_at as loaded_at
from {{ source('raw_popularity', 'dish_popularity') }} as p
where not exists (
    select 1 from {{ source('raw_seed', 'relabel_corrections') }} as k
    where k.dish_id = p.dish_id and k.merged_into is not null
      and not exists (select 1 from {{ ref('stg_catalog__dishes') }} as c where c.dish_id = p.dish_id))
