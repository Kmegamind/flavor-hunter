-- AC-11-16: every practicality value carries its source and version, and nothing is filled without a label.
-- Fails for a row whose value is NULL but whose source is not `unlabelled` (or that has a version), or whose
-- value is set while the source is `unlabelled` or the version is missing.
with fields as (
    select dish_id, 'make_time_min' as field, make_time_min::text as value,
           make_time_min_source as source, make_time_min_version as version
    from {{ ref('int_dish_derived_attributes') }}
    union all
    select dish_id, 'home_make_difficulty', home_make_difficulty::text,
           home_make_difficulty_source, home_make_difficulty_version
    from {{ ref('int_dish_derived_attributes') }}
    union all
    select dish_id, 'eat_out_us', eat_out_us::text, eat_out_us_source, eat_out_us_version
    from {{ ref('int_dish_derived_attributes') }}
)
select *
from fields
where (value is null and (source is distinct from 'unlabelled' or version is not null))
   or (value is not null and (source = 'unlabelled' or version is null))
