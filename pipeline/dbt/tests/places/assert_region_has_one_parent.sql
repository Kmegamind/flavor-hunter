-- The parent region is the area prefix of the dish id (EA-JP-044/ref -> EA). Every catalog region must sit in
-- exactly one area, otherwise "borrow from the parent region" would be ambiguous.
select region, array_agg(distinct split_part(dish_id, '-', 1)) as parents
from {{ ref('stg_catalog__dishes') }}
group by region
having count(distinct split_part(dish_id, '-', 1)) > 1
