-- AC-11-08: every flavour dimension not null. All 17 dimensions of one dish set to null.
-- fails: not_null_dim_dish_sweet
-- fails: not_null_dim_dish_salty
-- fails: not_null_dim_dish_sour_citrus
-- fails: not_null_dim_dish_sour_ferment
-- fails: not_null_dim_dish_umami
-- fails: not_null_dim_dish_richness
-- fails: not_null_dim_dish_chili_heat
-- fails: not_null_dim_dish_warm_earthy_spice
-- fails: not_null_dim_dish_herbaceous_green
-- fails: not_null_dim_dish_allium_pungent
-- fails: not_null_dim_dish_hardness
-- fails: not_null_dim_dish_elasticity
-- fails: not_null_dim_dish_fracturability
-- fails: not_null_dim_dish_adhesiveness_viscosity
-- fails: not_null_dim_dish_serving_temp
-- fails: not_null_dim_dish_funky_ferment
-- fails: not_null_dim_dish_bitter
update marts.dim_dish set sweet = null, salty = null, sour_citrus = null, sour_ferment = null, umami = null, richness = null, chili_heat = null, warm_earthy_spice = null, herbaceous_green = null, allium_pungent = null, hardness = null, elasticity = null, fracturability = null, adhesiveness_viscosity = null, serving_temp = null, funky_ferment = null, bitter = null
where dish_id = (select min(dish_id) from marts.dim_dish);
