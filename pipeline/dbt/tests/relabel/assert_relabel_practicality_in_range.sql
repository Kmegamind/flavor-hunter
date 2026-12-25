{{ config(severity='error') }}
-- AC-11-42 (#258): make_time_min is a positive multiple of 5; home_make_difficulty is 0-3; eat_out_us is 1-5.
select dish_id, make_time_min::text as make_time_min, home_make_difficulty::text as home_make_difficulty,
       eat_out_us::text as eat_out_us
from {{ ref('stg_relabel__dishes') }}
where (make_time_min is not null and (make_time_min::numeric <= 0 or mod(make_time_min::numeric, 5) <> 0))
   or (home_make_difficulty is not null and home_make_difficulty::numeric not in (0, 1, 2, 3))
   or (eat_out_us is not null and eat_out_us::numeric not in (1, 2, 3, 4, 5))
