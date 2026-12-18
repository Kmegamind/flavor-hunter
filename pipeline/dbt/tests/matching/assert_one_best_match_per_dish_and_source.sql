-- Exactly one best candidate per dish and source, and per external row, wherever there is a candidate.
select 'dish' as side, source, dish_id as id, count(*) filter (where is_best_for_dish) as n_best
from {{ ref('int_dish_external_matches') }}
group by source, dish_id
having count(*) filter (where is_best_for_dish) <> 1
union all
select 'external', source, external_id, count(*) filter (where is_best_for_external)
from {{ ref('int_dish_external_matches') }}
group by source, external_id
having count(*) filter (where is_best_for_external) <> 1
