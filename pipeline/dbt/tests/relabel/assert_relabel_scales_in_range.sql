{{ config(severity='error') }}
-- AC-11-42 (#258): sauce_amount, sauce_thickness, crisp_strength and the 16 flavour-source families are in [0, 1].
with scales as (
    select d.dish_id, v.field, v.value::numeric as value
    from {{ ref('stg_relabel__dishes') }} as d
    cross join lateral (values
        ('sauce_amount', d.sauce_amount::numeric), ('sauce_thickness', d.sauce_thickness::numeric),
        ('crisp_strength', d.crisp_strength::numeric)
    ) as v (field, value)
    union all
    select s.dish_id, v.field, v.value::numeric
    from {{ ref('stg_relabel__flavour_sources') }} as s
    cross join lateral (values
        ('citrusy', s.citrusy::numeric), ('fruity', s.fruity::numeric), ('herbal', s.herbal::numeric),
        ('roasted_smoky', s.roasted_smoky::numeric), ('spicy_warm', s.spicy_warm::numeric),
        ('nutty', s.nutty::numeric), ('mushroom', s.mushroom::numeric), ('caramel', s.caramel::numeric),
        ('cheesy', s.cheesy::numeric), ('dairy_cream', s.dairy_cream::numeric), ('coconut', s.coconut::numeric),
        ('numbing', s.numbing::numeric), ('marine', s.marine::numeric),
        ('fermented_bean', s.fermented_bean::numeric), ('pickled', s.pickled::numeric),
        ('pungent_funk', s.pungent_funk::numeric)
    ) as v (field, value)
)

select dish_id, field, value
from scales
where value is not null and (value < 0 or value > 1)
