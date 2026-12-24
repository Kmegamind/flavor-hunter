{{ config(severity='error') }}
-- AC-11-42 (#258): every one of the 17 taste dims is in [0, 1] on the 0.05 grid.
with dims as (
    select d.dish_id, v.dim, v.value::numeric as value
    from {{ ref('stg_relabel__dishes') }} as d
    cross join lateral (values
        ('sweet', d.sweet::numeric), ('salty', d.salty::numeric), ('sour_citrus', d.sour_citrus::numeric),
        ('sour_ferment', d.sour_ferment::numeric), ('umami', d.umami::numeric), ('richness', d.richness::numeric),
        ('chili_heat', d.chili_heat::numeric), ('warm_earthy_spice', d.warm_earthy_spice::numeric),
        ('herbaceous_green', d.herbaceous_green::numeric), ('allium_pungent', d.allium_pungent::numeric),
        ('hardness', d.hardness::numeric), ('elasticity', d.elasticity::numeric),
        ('fracturability', d.fracturability::numeric),
        ('adhesiveness_viscosity', d.adhesiveness_viscosity::numeric),
        ('serving_temp', d.serving_temp::numeric), ('funky_ferment', d.funky_ferment::numeric),
        ('bitter', d.bitter::numeric)
    ) as v (dim, value)
)

select dish_id, dim, value
from dims
where value is not null
  and (value < 0 or value > 1 or abs(value * 20 - round(value * 20)) > 0.000001)
