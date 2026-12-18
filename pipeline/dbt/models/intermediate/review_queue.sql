{{ config(schema='intermediate', materialized='view') }}
-- Everything a human should look at before the catalog changes (#23, AC-11-06): every disagreement between a
-- counted external match and our catalog, plus candidate duplicate pairs. Nothing here changes a catalog value;
-- the reviewer fixes the catalog (or not) by hand. One row per item:
--   country_conflict  from int_country_conflicts  catalog_value = our country, external_value = theirs (';'-joined)
--   course_conflict   from int_course_conflicts   catalog_value = our meal_role, external_value = their course
--   near_duplicate    from int_near_duplicates    dish_id and other_dish_id = the pair
select
    'country_conflict:' || conflict_key           as queue_key,
    'country_conflict'                            as check_name,
    dish_id,
    canonical_name,
    cast(null as text)                            as other_dish_id,
    source,
    external_id,
    external_name,
    match_tier,
    country_code                                  as catalog_value,
    array_to_string(external_country_codes, ';')  as external_value,
    'best counted match names only other countries' as detail
from {{ ref('int_country_conflicts') }}

union all
select
    'course_conflict:' || conflict_key,
    'course_conflict',
    dish_id,
    canonical_name,
    null,
    source,
    external_id,
    external_name,
    match_tier,
    meal_role,
    external_course,
    kind
from {{ ref('int_course_conflicts') }}

union all
select
    'near_duplicate:' || pair_key,
    'near_duplicate',
    dish_id_a,
    canonical_name_a,
    dish_id_b,
    null,
    null,
    null,
    null,
    null,
    null,
    reason || ' ' || evidence || ', with ' || canonical_name_b
from {{ ref('int_near_duplicates') }}
