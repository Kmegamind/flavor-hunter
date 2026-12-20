-- One row per catalog dish: the table the app loads as `dishes` (column contract: README.md in this folder).
-- Catalog values come from staging unchanged; derived attributes from int_dish_derived_attributes (#17);
-- native-name candidates from int_dish_native_name_candidates (#15); origin kind, inspired-by places, story and
-- blurb from int_dish_origins (#210; null kind = not yet labelled). Dietary statuses: dish_dietary.
--
-- course_group re-derives the v2.0.2 migration `derive_course_group` (never run on a live database) as a tested
-- model: sweet food is compared only with sweet food, so the sweet-vs-savoury gap does not swamp every other
-- flavour difference. `main` = every main, however sweet (owner decision 2026-12-18, #141: sweet-leaning savoury
-- mains such as char siu stay with mains; sweetness is carried by the `sweet` dimension); `sweet` = dessert, or
-- sweet >= 0.6 in any other role; `savory_other` = the rest.
{%- set sweet_threshold = 0.6 %}
with native as (
    select
        dish_id,
        jsonb_agg(
            jsonb_build_object('lang', lang, 'name', native_name, 'qid', qid)
            order by lang collate "C", native_name collate "C", qid collate "C") as native_name_candidates
    from {{ ref('int_dish_native_name_candidates') }}
    group by dish_id
)

select
    c.dish_id,
    c.concept_id,
    'catalog'::text as source,
    c.source        as catalog_source,
    c.batch,
    c.canonical_name,
    c.variant_label,
    c.name_norm,
    c.region,
    c.subregion,
    c.country_code,
    c.meal_role,
    case
        when c.meal_role = 'main' then 'main'
        when c.meal_role = 'dessert' or c.sweet >= {{ sweet_threshold }} then 'sweet'
        else 'savory_other'
    end as course_group,
    c.is_gated,
    c.is_eligible_after_consensus,
    c.rating_source,
    c.label_version,
    c.sweet,
    c.salty,
    c.sour_citrus,
    c.sour_ferment,
    c.umami,
    c.richness,
    c.chili_heat,
    c.warm_earthy_spice,
    c.herbaceous_green,
    c.allium_pungent,
    c.hardness,
    c.elasticity,
    c.fracturability,
    c.adhesiveness_viscosity,
    c.serving_temp,
    c.funky_ferment,
    c.bitter,
    c.hidden_ingredient_risks,
    c.flavour_grammar,
    a.numbing_level,
    a.numbing_is_optional,
    a.numbing_ingredients,
    a.numbing_level_source,
    a.numbing_level_version,
    a.make_time_min,
    a.make_time_min_source,
    a.make_time_min_version,
    a.home_make_difficulty,
    a.home_make_difficulty_source,
    a.home_make_difficulty_version,
    a.eat_out_us,
    a.eat_out_us_source,
    a.eat_out_us_version,
    coalesce(n.native_name_candidates, '[]'::jsonb) as native_name_candidates,
    o.origin_kind,
    coalesce(o.inspired_by, '{}'::text[]) as inspired_by,
    o.origin_story,
    o.origin_blurb
from {{ ref('stg_catalog__dishes') }} as c
left join {{ ref('int_dish_derived_attributes') }} as a on a.dish_id = c.dish_id
left join native as n on n.dish_id = c.dish_id
left join {{ ref('int_dish_origins') }} as o on o.dish_id = c.dish_id
