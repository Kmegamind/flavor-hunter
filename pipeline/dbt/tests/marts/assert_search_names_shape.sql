-- dish_search_names (#175): every catalog dish has exactly one `english` row (its own name), every native name
-- carries a language tag (AC-08-22 keeps only names whose script matches their tag), and a row is a `variant`
-- exactly when its source is `generated`. Fails with one row per problem.
select c.dish_id, null::text as name, 'no english search name' as problem
from {{ ref('dim_dish') }} as c
where (select count(*) from {{ ref('dish_search_names') }} as s
        where s.dish_id = c.dish_id and s.kind = 'english') <> 1

union all
select dish_id, name, 'native name without a language tag'
from {{ ref('dish_search_names') }}
where kind = 'native' and lang is null

union all
select dish_id, name, 'variant iff generated broken'
from {{ ref('dish_search_names') }}
where (kind = 'variant') <> (source = 'generated')
