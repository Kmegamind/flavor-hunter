{{ config(severity='error') }}
-- AC-11-42, AC-11-44 (#258): every row is fully labelled. Each field of the frozen list that the relabel delivers
-- is present (eaten_with may be an empty list), the provenance columns are kept, and every dish has exactly one
-- flavour-source row (and every flavour-source row has its dish).
select d.dish_id, 'missing field' as problem
from {{ ref('stg_relabel__dishes') }} as d
where num_nulls(
        d.sweet, d.salty, d.sour_citrus, d.sour_ferment, d.umami, d.richness, d.chili_heat, d.warm_earthy_spice,
        d.herbaceous_green, d.allium_pungent, d.hardness, d.elasticity, d.fracturability, d.adhesiveness_viscosity,
        d.serving_temp, d.funky_ferment, d.bitter,
        d.flavour_grammar, d.pattern, d.sauce_amount, d.sauce_thickness, d.carrier, d.crisp_element,
        d.crisp_strength, d.main_ingredient, d.main_seasoned, d.eat_format, d.numbing, d.funk_type, d.eaten_with,
        d.is_common_version, d.meal_eligible, d.make_time_min, d.home_make_difficulty, d.needs_advance_prep,
        d.special_equipment, d.eat_out_us,
        d.rubric_version, d.instruction_sha256, d.model_id, d.run_id, d.labelled_at, d.conf, d.human_edited) > 0
union all
select d.dish_id, 'no flavour-source row'
from {{ ref('stg_relabel__dishes') }} as d
where not exists (select 1 from {{ ref('stg_relabel__flavour_sources') }} as s where s.dish_id = d.dish_id)
union all
select s.dish_id, 'flavour-source row without a dish'
from {{ ref('stg_relabel__flavour_sources') }} as s
where not exists (select 1 from {{ ref('stg_relabel__dishes') }} as d where d.dish_id = s.dish_id)
union all
select s.dish_id, 'missing flavour source'
from {{ ref('stg_relabel__flavour_sources') }} as s
where num_nulls(s.citrusy, s.fruity, s.herbal, s.roasted_smoky, s.spicy_warm, s.nutty, s.mushroom, s.caramel,
                s.cheesy, s.dairy_cream, s.coconut, s.numbing, s.marine, s.fermented_bean, s.pickled,
                s.pungent_funk) > 0
union all
select s.dish_id, 'more than one flavour-source row'
from {{ ref('stg_relabel__flavour_sources') }} as s
group by s.dish_id
having count(*) > 1
