-- WorldCuisines aliases: one row per alias of a dish (row_idx -> stg_wc__dishes).
select
    row_idx,
    source,
    alias,
    language,
    alias_norm,
    alias_key
from {{ source('raw', 'wc_aliases') }}
