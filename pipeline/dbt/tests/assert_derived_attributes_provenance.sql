-- AC-11-16: every practicality value carries its source and version, and nothing is filled without a label.
-- Fails for a row whose value is NULL but whose source is not `unlabelled` (or that has a version), or whose
-- value is set while the source is `unlabelled` or the version is missing.
-- #281 (AC-11-42, AC-12-17): the label is the relabel. A dish with a relabel row (the newest rubric version,
-- stg_relabel__dishes) has the delivered value, source `relabel` and version = that row's rubric_version; a dish
-- without one keeps NULL, source `unlabelled` and no version. Any other source fails.
with attrs as (
    select
        a.*,
        r.dish_id is not null as delivered,
        r.make_time_min as delivered_make_time_min,
        r.home_make_difficulty as delivered_home_make_difficulty,
        r.eat_out_us as delivered_eat_out_us,
        r.rubric_version
    from {{ ref('int_dish_derived_attributes') }} as a
    left join {{ ref('stg_relabel__dishes') }} as r on r.dish_id = a.dish_id
),

fields as (
    select dish_id, 'make_time_min' as field, make_time_min::text as value,
           make_time_min_source as source, make_time_min_version as version,
           delivered, delivered_make_time_min::text as delivered_value, rubric_version
    from attrs
    union all
    select dish_id, 'home_make_difficulty', home_make_difficulty::text,
           home_make_difficulty_source, home_make_difficulty_version,
           delivered, delivered_home_make_difficulty::text, rubric_version
    from attrs
    union all
    select dish_id, 'eat_out_us', eat_out_us::text, eat_out_us_source, eat_out_us_version,
           delivered, delivered_eat_out_us::text, rubric_version
    from attrs
)

select *
from fields
where (value is null and (source is distinct from 'unlabelled' or version is not null))
   or (value is not null and (source = 'unlabelled' or version is null))
   or source not in ('relabel', 'unlabelled')
   or (delivered and (value is distinct from delivered_value or source <> 'relabel'
                      or version is distinct from rubric_version))
   or (not delivered and (value is not null or source <> 'unlabelled' or version is not null))
