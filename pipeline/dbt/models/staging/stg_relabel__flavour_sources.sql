-- The 16 flavour-source families per relabelled dish (#258), one row per dish id: the newest rubric version
-- (AC-11-50), ranked as in stg_relabel__dishes.
with ranked as (
    select
        s.*,
        row_number() over (
            partition by s.dish_id
            order by case s.rubric_version when 'v2.4' then 2 when 'v2.3' then 1 else 0 end desc,
                     s._loaded_at desc
        ) as version_rank
    from {{ source('raw_relabel', 'relabel_flavour_sources') }} as s
)

select
    dish_id,
    citrusy,
    fruity,
    herbal,
    roasted_smoky,
    spicy_warm,
    nutty,
    mushroom,
    caramel,
    cheesy,
    dairy_cream,
    coconut,
    numbing,
    marine,
    fermented_bean,
    pickled,
    pungent_funk,
    rubric_version,
    run_id,
    _loaded_at as loaded_at
from ranked
where version_rank = 1
