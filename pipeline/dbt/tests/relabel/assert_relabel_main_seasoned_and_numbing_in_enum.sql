{{ config(severity='error') }}
-- AC-11-42 (#258): `main_seasoned` is `carried` or `plain`; `numbing` is 0, 1 or 2.
select dish_id, main_seasoned::text as main_seasoned, numbing::text as numbing
from {{ ref('stg_relabel__dishes') }}
where (main_seasoned is not null and main_seasoned::text not in ('carried', 'plain'))
   or (numbing is not null and numbing::numeric not in (0, 1, 2))
