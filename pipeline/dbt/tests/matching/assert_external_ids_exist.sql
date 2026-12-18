-- Every candidate points at a real staged external dish: a Wikidata QID or a WorldCuisines row_idx.
select m.match_key
from {{ ref('int_dish_external_matches') }} as m
left join {{ ref('stg_wd__items') }} as wd
    on m.source = 'wikidata' and wd.qid = m.external_id
left join {{ ref('stg_wc__dishes') }} as wc
    on m.source = 'worldcuisines' and wc.row_idx::text = m.external_id
where wd.qid is null and wc.row_idx is null
