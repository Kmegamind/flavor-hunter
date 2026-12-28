-- #355 (AC-11-60): the popularity rows stg_popularity__dishes drops because a relabel correction retires their dish id
-- (`merged_into` set): one row per dropped row, with the id it merges into. `flavor-pipeline all` prints the count
-- after dbt build; the live post-check reads it here.
select
    p.dish_id,
    k.merged_into,
    p.pop_global,
    p.pop_source,
    p.version,
    p._loaded_at as loaded_at
from {{ source('raw_popularity', 'dish_popularity') }} as p
join {{ source('raw_seed', 'relabel_corrections') }} as k on k.dish_id = p.dish_id
where k.merged_into is not null
  and not exists (select 1 from {{ ref('stg_catalog__dishes') }} as c where c.dish_id = p.dish_id)
