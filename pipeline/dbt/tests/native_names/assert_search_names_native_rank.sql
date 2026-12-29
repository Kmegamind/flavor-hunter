-- AC-11-63 (#365): native_rank is set exactly on kind native rows, (dish_id, native_rank) is unique, and the ranks of
-- a dish's native rows are 1..n (so every dish with a native row has a rank-1 row). One row per problem.
select dish_id, name, 'native_rank set iff kind native broken' as problem
from {{ ref('dish_search_names') }}
where (kind = 'native') <> (native_rank is not null)

union all
select dish_id, null, 'native ranks are not 1..n'
from {{ ref('dish_search_names') }}
where kind = 'native'
group by dish_id
having count(distinct native_rank) <> count(*) or min(native_rank) <> 1 or max(native_rank) <> count(*)
