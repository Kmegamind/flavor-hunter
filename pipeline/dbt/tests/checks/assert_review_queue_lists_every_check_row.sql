-- #23: review_queue holds exactly one row per row of each intermediate check, and every external item in it is a
-- counted match (exact, alias, fuzzy_high) of that dish. Fails with the check whose counts differ, or the
-- uncounted queue item.
with expected as (
    select 'country_conflict' as check_name, count(*) as n from {{ ref('int_country_conflicts') }}
    union all
    select 'course_conflict', count(*) from {{ ref('int_course_conflicts') }}
    union all
    select 'near_duplicate', count(*) from {{ ref('int_near_duplicates') }}
),

queued as (
    select check_name, count(*) as n from {{ ref('review_queue') }} group by check_name
)

select e.check_name, e.n as expected, coalesce(q.n, 0) as queued, cast(null as text) as queue_key
from expected as e
left join queued as q using (check_name)
where e.n <> coalesce(q.n, 0)

union all
select q.check_name, null, null, q.queue_key
from {{ ref('review_queue') }} as q
left join {{ ref('int_dish_external_matches') }} as m
    on m.dish_id = q.dish_id and m.source = q.source and m.external_id = q.external_id
where q.external_id is not null and not coalesce(m.is_counted, false)
