-- Popularity and the China home tier, pop-v1 (#259), one row per dish id as loaded by
-- `flavor-pipeline load-popularity` (raw.dish_popularity; AC-11-42). Columns as loaded, typed; nothing is
-- computed here. No generic tests: the error-severity gates are tests/popularity/ (range, enums, paired nulls,
-- one row per known dish), so a broken row is reported by name. dim_dish places the values on the catalog
-- (no data -> 0.05 / none, version rows inherit their concept, home fields for dishes of China only).
select
    dish_id,
    pop_global,
    pop_source,
    pop_home_cn,
    pop_home_cn_source,
    china_tier,
    version,
    computed_at,
    _loaded_at as loaded_at
from {{ source('raw_popularity', 'dish_popularity') }}
