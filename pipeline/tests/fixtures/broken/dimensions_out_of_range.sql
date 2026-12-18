-- AC-11-08: every flavour dimension in [0, 1]. All 17 dimensions of one dish set to 1.5.
-- fails: in_range_dim_dish_sweet__1__0
-- fails: in_range_dim_dish_salty__1__0
-- fails: in_range_dim_dish_sour_citrus__1__0
-- fails: in_range_dim_dish_sour_ferment__1__0
-- fails: in_range_dim_dish_umami__1__0
-- fails: in_range_dim_dish_richness__1__0
-- fails: in_range_dim_dish_chili_heat__1__0
-- fails: in_range_dim_dish_warm_earthy_spice__1__0
-- fails: in_range_dim_dish_herbaceous_green__1__0
-- fails: in_range_dim_dish_allium_pungent__1__0
-- fails: in_range_dim_dish_hardness__1__0
-- fails: in_range_dim_dish_elasticity__1__0
-- fails: in_range_dim_dish_fracturability__1__0
-- fails: in_range_dim_dish_adhesiveness_viscosity__1__0
-- fails: in_range_dim_dish_serving_temp__1__0
-- fails: in_range_dim_dish_funky_ferment__1__0
-- fails: in_range_dim_dish_bitter__1__0
update marts.dim_dish set sweet = 1.5, salty = 1.5, sour_citrus = 1.5, sour_ferment = 1.5, umami = 1.5, richness = 1.5, chili_heat = 1.5, warm_earthy_spice = 1.5, herbaceous_green = 1.5, allium_pungent = 1.5, hardness = 1.5, elasticity = 1.5, fracturability = 1.5, adhesiveness_viscosity = 1.5, serving_temp = 1.5, funky_ferment = 1.5, bitter = 1.5
where dish_id = (select min(dish_id) from marts.dim_dish);
