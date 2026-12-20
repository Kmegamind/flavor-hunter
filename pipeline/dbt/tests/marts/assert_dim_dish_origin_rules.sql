-- #210 (AC-11-35, AC-02-34): the rules between a dish's origin kind, its inspired-by places and its text.
-- Fails with one row per dish and broken rule. A diaspora, fusion or modern dish may name no place (a community's
-- homeland is not always one place); the rules below are the whole contract, no stricter.
with d as (
    select dish_id, country_code, origin_kind, inspired_by, origin_story, origin_blurb from {{ ref('dim_dish') }}
)
select dish_id, 'unlabelled dish has places or text' as problem
from d
where origin_kind is null
  and (cardinality(inspired_by) > 0 or origin_story is not null or origin_blurb is not null)
union all
select dish_id, 'traditional dish has inspired-by places or a blurb'
from d
where origin_kind = 'traditional' and (cardinality(inspired_by) > 0 or origin_blurb is not null)
union all
select dish_id, 'shared dish names fewer than 2 places'
from d
where origin_kind = 'shared' and cardinality(inspired_by) < 2
union all
select dish_id, 'shared dish leaves out its own place'
from d
where origin_kind = 'shared' and country_code is not null and not (country_code = any(inspired_by))
union all
select dish_id, 'dish lists its own place as an inspiration'
from d
where origin_kind <> 'shared' and country_code = any(inspired_by)
union all
select dish_id, 'inspired-by place listed twice'
from d
where cardinality(inspired_by) <> (select count(distinct c) from unnest(inspired_by) as c)
union all
select dish_id, 'blank story or blurb'
from d
where btrim(origin_story) = '' or btrim(origin_blurb) = ''
