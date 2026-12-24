-- The relabelled catalog rows (#258), one per dish id. raw.relabel_dishes keeps every (dish_id, rubric_version)
-- ever loaded; the catalog uses the newest rubric version, whatever the load order (AC-11-50): v2.4 over v2.3.
-- A rubric version the loader would refuse ranks below both, so the gate assert_relabel_rubric_version_accepted
-- still sees it. Columns as delivered (typed), plus the loader-derived name_norm, name_key and country_code.
-- flavour_grammar is reference and display only (AC-11-43).
with ranked as (
    select
        r.*,
        row_number() over (
            partition by r.dish_id
            order by case r.rubric_version when 'v2.4' then 2 when 'v2.3' then 1 else 0 end desc,
                     r._loaded_at desc
        ) as version_rank
    from {{ source('raw_relabel', 'relabel_dishes') }} as r
)

select
    dish_id,
    concept_id,
    canonical_name,
    variant_label,
    version_note,
    is_common_version,
    meal_eligible,
    region,
    subregion,
    meal_role,
    sweet,
    salty,
    sour_citrus,
    sour_ferment,
    umami,
    richness,
    chili_heat,
    warm_earthy_spice,
    herbaceous_green,
    allium_pungent,
    hardness,
    elasticity,
    fracturability,
    adhesiveness_viscosity,
    serving_temp,
    funky_ferment,
    bitter,
    pattern,
    sauce_amount,
    sauce_thickness,
    carrier,
    crisp_element,
    crisp_strength,
    main_ingredient,
    main_seasoned,
    eat_format,
    numbing,
    funk_type,
    eaten_with,
    special_equipment,
    make_time_min,
    home_make_difficulty,
    needs_advance_prep,
    eat_out_us,
    flavour_grammar,
    rubric_version,
    instruction_sha256,
    model_id,
    run_id,
    labelled_at,
    conf,
    human_edited,
    name_norm,
    name_key,
    country_code,
    _loaded_at as loaded_at
from ranked
where version_rank = 1
